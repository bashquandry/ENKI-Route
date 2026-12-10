// Unified Shared Geocoder (US Census TIGER/Line + Parallel Photon + Serialized Bounded Nominatim)
// with Hard Timeouts, In-Flight Deduplication, 2-Stage GPS Lock, and Street-Grouped / Closest-First Optimizer

import { buildFullAddressQuery, parseDisplayAddress } from './address-utils.js';

const US_STATE_ABBREV_BY_NAME = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA',
  colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA',
  hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
  kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO',
  montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH',
  oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
  'district of columbia': 'DC'
};

let jsonpCounter = 0;

// Shared single-source-of-truth caches & deduplication locks so Preview, Background-Add, and Optimize NEVER duplicate work
const inFlightByQuery = new Map();
const areaCenterCache = new Map();
let nominatimChain = Promise.resolve();

/**
 * Fetch wrapper with a strict AbortController timeout so stalled mobile packets can never hang the queue.
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = 3200) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Strip apartment/suite/unit numbers before sending to street geocoders.
 */
export function cleanAddressForGeocoder(fullQuery) {
  return String(fullQuery || '')
    .replace(/\b(?:apt|apartment|ste|suite|unit|bldg|building|fl|floor|rm|room|lot|spc|#)\s*#?\s*[\w-]+/gi, '')
    .replace(/\s+,/g, ',')
    .replace(/,\s*,/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Two-stage reliable GPS lookup:
 * 1) Tries high-accuracy satellite GPS (4.5s).
 * 2) Automatically falls back to fast cell/Wi-Fi network location (3.5s) if vehicle roof blocks satellite lock!
 */
export async function getCurrentGPSPosition(timeoutMs = 4500) {
  if (!navigator.geolocation) {
    throw new Error('Geolocation not supported by browser.');
  }

  const requestPos = (highAccuracy, waitMs, maxAge) =>
    new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        (pos) =>
          resolve({
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            accuracy: pos.coords.accuracy
          }),
        (err) => reject(err),
        { enableHighAccuracy: highAccuracy, timeout: waitMs, maximumAge: maxAge }
      );
    });

  try {
    return await requestPos(true, timeoutMs, 20000);
  } catch (err) {
    // If permission was explicitly denied (code 1), don't retry
    if (err && err.code === 1) throw err;
    // Otherwise fall back to fast coarse network/Wi-Fi positioning!
    return await requestPos(false, 3500, 60000);
  }
}

/**
 * Reverse geocode GPS coordinates to "City, ST ZIP" with strict timeouts.
 */
export async function reverseGeocodeArea(lat, lon) {
  try {
    const res = await fetchWithTimeout(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&zoom=16`,
      { headers: { Accept: 'application/json' } },
      3200
    );
    if (res.ok) {
      const data = await res.json();
      const addr = data?.address || {};
      const city = addr.city || addr.town || addr.village || addr.suburb || addr.county || '';
      const rawState = addr.state || '';
      const st =
        addr['ISO3166-2-lvl4']?.split('-')[1] ||
        US_STATE_ABBREV_BY_NAME[rawState.toLowerCase()] ||
        rawState;
      const zip = (addr.postcode || '').split('-')[0];
      const label = [city, [st, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      if (label) return label;
    }
  } catch {
    // fallback below
  }

  const res2 = await fetchWithTimeout(
    `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=en`,
    {},
    3200
  );
  if (res2.ok) {
    const d = await res2.json();
    const city = d.city || d.locality || '';
    const stCode = (d.principalSubdivisionCode || '').replace(/^US-/, '') || d.principalSubdivision || '';
    const zip = d.postcode || '';
    const label = [city, [stCode, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    if (label) return label;
  }

  throw new Error('Could not detect city/ZIP from GPS.');
}

/**
 * Geocode a City/ZIP area string (cached in memory so we only look up the town center once).
 */
export async function geocodeAreaCenter(areaLabel) {
  const key = String(areaLabel || '').trim().toLowerCase();
  if (!key) return null;
  if (areaCenterCache.has(key)) return areaCenterCache.get(key);

  // Try Photon first (fast, no 1-req/sec throttle)
  try {
    const res = await fetchWithTimeout(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(areaLabel)}&limit=1&lang=en`,
      {},
      2800
    );
    if (res.ok) {
      const data = await res.json();
      const coords = data?.features?.[0]?.geometry?.coordinates;
      if (coords && typeof coords[1] === 'number') {
        const center = { lat: coords[1], lon: coords[0] };
        areaCenterCache.set(key, center);
        return center;
      }
    }
  } catch {
    // fallback to Nominatim
  }

  try {
    const res = await fetchWithTimeout(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(areaLabel)}&countrycodes=us&limit=1`,
      { headers: { Accept: 'application/json' } },
      3000
    );
    if (res.ok) {
      const arr = await res.json();
      if (Array.isArray(arr) && arr.length > 0) {
        const center = { lat: parseFloat(arr[0].lat), lon: parseFloat(arr[0].lon) };
        areaCenterCache.set(key, center);
        return center;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Haversine distance in kilometers.
 */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Check if a stop already has valid up-to-date coordinates for the current areaLabel.
 */
export function hasValidStopCoordinates(stop, areaLabel = '') {
  if (!stop || typeof stop.lat !== 'number' || typeof stop.lon !== 'number') return false;
  const expectedQuery = cleanAddressForGeocoder(buildFullAddressQuery(stop, areaLabel));
  if (stop.geocodedQuery && stop.geocodedQuery !== expectedQuery) return false;
  return true;
}

/**
 * Primary US Street-Range Geocoder: U.S. Census Bureau TIGER/Line via JSONP (3.4s timeout).
 */
function geocodeViaUSCensusJSONP(cleanQuery, timeoutMs = 3400) {
  return new Promise((resolve) => {
    const cbName = `__ulyssesCensusCb_${Date.now()}_${++jsonpCounter}`;
    let script = null;
    let settled = false;

    const cleanup = () => {
      try {
        delete window[cbName];
      } catch {
        window[cbName] = undefined;
      }
      if (script && script.parentNode) {
        script.parentNode.removeChild(script);
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(null);
    }, timeoutMs);

    window[cbName] = (data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      const match = data?.result?.addressMatches?.[0];
      if (match?.coordinates && typeof match.coordinates.y === 'number' && typeof match.coordinates.x === 'number') {
        resolve({ lat: match.coordinates.y, lon: match.coordinates.x, source: 'census' });
      } else {
        resolve(null);
      }
    };

    script = document.createElement('script');
    script.async = true;
    script.src = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(cleanQuery)}&benchmark=Public_AR_Current&format=jsonp&callback=${cbName}`;
    script.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve(null);
    };
    document.head.appendChild(script);
  });
}

/**
 * Serialized 1.1s-paced Nominatim fallback so Nominatim NEVER rate-limits or stalls our IP!
 */
function queryNominatimRateLimited(nomUrl) {
  const run = async () => {
    try {
      const res = await fetchWithTimeout(nomUrl, { headers: { Accept: 'application/json' } }, 3200);
      await new Promise((r) => setTimeout(r, 1050));
      if (res.ok) return await res.json();
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
    return null;
  };
  const next = nominatimChain.then(run, run);
  nominatimChain = next.then(() => {}, () => {});
  return next;
}

/**
 * Internal network lookup for a single cleaned query string, deduplicated across the entire app!
 */
async function resolveQueryCoordinates(cleanQuery, biasLat, biasLon) {
  if (inFlightByQuery.has(cleanQuery)) {
    return inFlightByQuery.get(cleanQuery);
  }

  const task = (async () => {
    const isWithinLocalRadius = (lat, lon, maxKm = 42) => {
      if (typeof biasLat !== 'number' || typeof biasLon !== 'number') return true;
      return haversineKm(biasLat, biasLon, lat, lon) <= maxKm;
    };

    // 1. US Census TIGER/Line (parallel-safe, exact block interpolation)
    const censusHit = await geocodeViaUSCensusJSONP(cleanQuery, 3300);
    if (censusHit && isWithinLocalRadius(censusHit.lat, censusHit.lon, 48)) {
      return { lat: censusHit.lat, lon: censusHit.lon, geocodedQuery: cleanQuery };
    }

    // 2. Komoot Photon (parallel-safe, fast OSM index for newer subdivisions not in Census yet!)
    try {
      let photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(cleanQuery)}&limit=5&lang=en`;
      if (typeof biasLat === 'number' && typeof biasLon === 'number') {
        photonUrl += `&lat=${biasLat.toFixed(5)}&lon=${biasLon.toFixed(5)}`;
      }
      const res = await fetchWithTimeout(photonUrl, {}, 3000);
      if (res.ok) {
        const data = await res.json();
        const features = data?.features || [];
        // Prefer features that include a house number or street within 38km
        let best = null;
        let bestScore = Infinity;
        for (const f of features) {
          const [lon, lat] = f.geometry?.coordinates || [];
          if (typeof lat !== 'number' || !isWithinLocalRadius(lat, lon, 38)) continue;
          const dist = typeof biasLat === 'number' ? haversineKm(biasLat, biasLon, lat, lon) : 0;
          const penalty = f.properties?.housenumber ? 0 : 5;
          if (dist + penalty < bestScore) {
            bestScore = dist + penalty;
            best = { lat, lon };
          }
        }
        if (best) {
          return { lat: best.lat, lon: best.lon, geocodedQuery: cleanQuery };
        }
      }
    } catch {
      // continue to Nominatim fallback
    }

    // 3. Strictly-bounded Nominatim (rate-limited queue so it never stalls on 30+ stop routes)
    let nomUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(cleanQuery)}&countrycodes=us&limit=3`;
    if (typeof biasLat === 'number' && typeof biasLon === 'number') {
      const d = 0.32;
      nomUrl += `&viewbox=${(biasLon - d).toFixed(4)},${(biasLat + d).toFixed(4)},${(biasLon + d).toFixed(4)},${(biasLat - d).toFixed(4)}&bounded=1`;
    }
    const arr = await queryNominatimRateLimited(nomUrl);
    if (Array.isArray(arr) && arr.length > 0) {
      const hit = arr.find((item) => isWithinLocalRadius(parseFloat(item.lat), parseFloat(item.lon), 42));
      if (hit) {
        return { lat: parseFloat(hit.lat), lon: parseFloat(hit.lon), geocodedQuery: cleanQuery };
      }
    }

    return null;
  })();

  inFlightByQuery.set(cleanQuery, task);
  try {
    return await task;
  } finally {
    inFlightByQuery.delete(cleanQuery);
  }
}

/**
 * Geocode a single stop and store `{ lat, lon, geocodedQuery }` directly on the stop object.
 * Reuses cached coordinates instantaneously without ever wiping `geocodedQuery`!
 */
export async function geocodeStop(stop, { areaLabel = '', biasLat = null, biasLon = null, forceRefresh = false } = {}) {
  const fullQuery = buildFullAddressQuery(stop, areaLabel);
  const cleanQuery = cleanAddressForGeocoder(fullQuery);
  if (!cleanQuery) return null;

  if (
    !forceRefresh &&
    typeof stop.lat === 'number' &&
    typeof stop.lon === 'number' &&
    (!stop.geocodedQuery || stop.geocodedQuery === cleanQuery)
  ) {
    if (typeof biasLat !== 'number' || haversineKm(biasLat, biasLon, stop.lat, stop.lon) <= 45) {
      // Preserve geocodedQuery so cached stops NEVER get wiped on subsequent runs!
      stop.geocodedQuery = cleanQuery;
      return { lat: stop.lat, lon: stop.lon, geocodedQuery: cleanQuery };
    }
  }

  const resolved = await resolveQueryCoordinates(cleanQuery, biasLat, biasLon);
  if (resolved) {
    stop.lat = resolved.lat;
    stop.lon = resolved.lon;
    stop.geocodedQuery = resolved.geocodedQuery;
    return resolved;
  }

  if (forceRefresh) {
    delete stop.lat;
    delete stop.lon;
    delete stop.geocodedQuery;
  }
  return null;
}

/**
 * Parallel Batch Geocoder (5 concurrent workers, shared in-flight deduplication).
 * Used identically by Background-Add, Optimize Route, and Preview Map's manual Load Pins button!
 */
export async function geocodeStopsBatch(
  stops,
  { areaLabel = '', biasLat = null, biasLon = null, forceRefresh = false, concurrency = 5, onProgress } = {}
) {
  if (!Array.isArray(stops) || stops.length === 0) return;

  if ((biasLat === null || biasLon === null) && areaLabel) {
    const center = await geocodeAreaCenter(areaLabel);
    if (center) {
      biasLat = center.lat;
      biasLon = center.lon;
    }
  }

  let completed = 0;
  const total = stops.length;
  let cursor = 0;

  const worker = async () => {
    while (cursor < total) {
      const idx = cursor++;
      const stop = stops[idx];
      const res = await geocodeStop(stop, { areaLabel, biasLat, biasLon, forceRefresh });
      if (res && biasLat === null) {
        biasLat = res.lat;
        biasLon = res.lon;
      }
      completed++;
      onProgress?.(completed, total);
    }
  };

  const workerCount = Math.min(concurrency, total);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

/**
 * Fetch road-network duration matrix (seconds) from OSRM public table API (with 6s timeout),
 * falling back to Haversine road-factor durations if OSRM is unreachable.
 */
async function buildTravelCostMatrix(points) {
  const n = points.length;
  if (n <= 75) {
    try {
      const coordStr = points.map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
      const res = await fetchWithTimeout(
        `https://router.project-osrm.org/table/v1/driving/${coordStr}?annotations=duration`,
        {},
        6000
      );
      if (res.ok) {
        const data = await res.json();
        if (data?.code === 'Ok' && Array.isArray(data.durations) && data.durations.length === n) {
          return data.durations.map((row, i) =>
            row.map((val, j) =>
              typeof val === 'number' && val >= 0
                ? val
                : (haversineKm(points[i].lat, points[i].lon, points[j].lat, points[j].lon) * 1.35 / 40) * 3600
            )
          );
        }
      }
    } catch {
      // fallback below
    }
  }

  const matrix = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const km = haversineKm(points[i].lat, points[i].lon, points[j].lat, points[j].lon) * 1.35;
      matrix[i][j] = (km / 40) * 3600;
    }
  }
  return matrix;
}

/**
 * Solve TSP (fixed start node 0 -> visit nodes 1..N-1) using Nearest-Neighbor + 2-Opt.
 * When `lockClosestFirst` is true, node 1 (the closest stop/street to your origin!) stays locked in
 * position #1 so global 2-Opt never buries an address 1 minute away from you into the middle of the list!
 */
function solveTSP(costMatrix, { roundTrip = false, lockClosestFirst = true } = {}) {
  const n = costMatrix.length;
  if (n <= 2) {
    return Array.from({ length: n - 1 }, (_, i) => i + 1);
  }

  const visited = new Array(n).fill(false);
  visited[0] = true;
  const tour = [0];

  for (let step = 1; step < n; step++) {
    const curr = tour[tour.length - 1];
    let bestNext = -1;
    let bestCost = Infinity;
    for (let cand = 1; cand < n; cand++) {
      if (!visited[cand] && costMatrix[curr][cand] < bestCost) {
        bestCost = costMatrix[curr][cand];
        bestNext = cand;
      }
    }
    visited[bestNext] = true;
    tour.push(bestNext);
  }

  const pathCost = (arr) => {
    let total = 0;
    for (let k = 0; k < arr.length - 1; k++) {
      total += costMatrix[arr[k]][arr[k + 1]];
    }
    if (roundTrip && arr.length > 1) {
      total += costMatrix[arr[arr.length - 1]][0];
    }
    return total;
  };

  // If lockClosestFirst is ON, tour[1] (the closest stop to node 0!) stays locked at index 1, and 2-Opt optimizes [2..n-1]
  const startSwapIdx = lockClosestFirst ? 2 : 1;
  if (startSwapIdx >= n - 1) {
    return tour.slice(1);
  }

  let improved = true;
  let iterations = 0;
  let bestCost = pathCost(tour);

  while (improved && iterations < 300) {
    improved = false;
    iterations++;
    for (let i = startSwapIdx; i < n - 1; i++) {
      for (let k = i + 1; k < n; k++) {
        const candidate = [
          ...tour.slice(0, i),
          ...tour.slice(i, k + 1).reverse(),
          ...tour.slice(k + 1)
        ];
        const candCost = pathCost(candidate);
        if (candCost + 0.01 < bestCost) {
          tour.splice(0, tour.length, ...candidate);
          bestCost = candCost;
          improved = true;
        }
      }
    }
  }

  return tour.slice(1);
}

/**
 * Cluster stops on the same street (within 2.2 km of each other), sorted sequentially by house number.
 */
function buildStreetClusters(locatedStops, areaLabel) {
  const clusters = [];

  for (const stop of locatedStops) {
    const disp = parseDisplayAddress(stop.rawAddress, areaLabel);
    const streetKey = disp.normalizedStreet;

    let matchedCluster = null;
    if (streetKey && streetKey.length >= 3) {
      for (const c of clusters) {
        if (
          c.streetKey === streetKey &&
          haversineKm(c.lat, c.lon, stop.lat, stop.lon) <= 2.2
        ) {
          matchedCluster = c;
          break;
        }
      }
    }

    if (matchedCluster) {
      matchedCluster.stops.push({ stop, houseNum: disp.numericHouseVal });
      const count = matchedCluster.stops.length;
      matchedCluster.lat = matchedCluster.stops.reduce((s, x) => s + x.stop.lat, 0) / count;
      matchedCluster.lon = matchedCluster.stops.reduce((s, x) => s + x.stop.lon, 0) / count;
    } else {
      clusters.push({
        streetKey,
        lat: stop.lat,
        lon: stop.lon,
        stops: [{ stop, houseNum: disp.numericHouseVal }]
      });
    }
  }

  for (const c of clusters) {
    if (c.stops.length > 1) {
      c.stops.sort((a, b) => a.houseNum - b.houseNum);
    }
  }

  return clusters;
}

/**
 * Representative coordinate of a street cluster closest to a reference point (e.g. driver's current GPS),
 * so long streets right next to you are measured by their closest entry house rather than their midpoint!
 */
function getClusterAnchorPoint(cluster, refCoords) {
  if (!refCoords || cluster.stops.length <= 1) {
    return { lat: cluster.lat, lon: cluster.lon };
  }
  let closest = cluster.stops[0].stop;
  let minKm = Infinity;
  for (const entry of cluster.stops) {
    const d = haversineKm(refCoords.lat, refCoords.lon, entry.stop.lat, entry.stop.lon);
    if (d < minKm) {
      minKm = d;
      closest = entry.stop;
    }
  }
  return { lat: closest.lat, lon: closest.lon };
}

/**
 * Optimize remaining undelivered stops using configurable options:
 * - groupStreets: keep stops on the same street block consecutive (default: true)
 * - lockClosestFirst: always start at the closest stop to your origin before optimizing outward (default: true)
 * - startFrom: 'gps' | 'first' (default: 'gps')
 * - roundTrip: finish at last stop vs loop back to start (default: false)
 */
export async function optimizeRemainingStops(
  stops,
  {
    areaLabel = '',
    startCoords = null,
    groupStreets = true,
    lockClosestFirst = true,
    startFrom = 'gps',
    roundTrip = false,
    onStatus
  } = {}
) {
  const doneStops = stops.filter((s) => s.done);
  const pendingStops = stops.filter((s) => !s.done);

  if (pendingStops.length <= 1) {
    return {
      reorderedStops: stops,
      locatedCount: pendingStops.length,
      unlocatedCount: 0,
      estimatedDriveMinutes: 0
    };
  }

  // Only geocode stops that don't already have valid coordinates (reuses background-geocoded coordinates instantly!)
  const missingGeocode = pendingStops.filter((s) => !hasValidStopCoordinates(s, areaLabel));
  if (missingGeocode.length > 0) {
    onStatus?.(`Locating ${missingGeocode.length} stop${missingGeocode.length > 1 ? 's' : ''}...`);
    await geocodeStopsBatch(missingGeocode, {
      areaLabel,
      biasLat: startCoords?.lat ?? null,
      biasLon: startCoords?.lon ?? null,
      onProgress: (done, total) => onStatus?.(`Locating stops (${done}/${total})...`)
    });
  }

  const located = pendingStops.filter((s) => typeof s.lat === 'number' && typeof s.lon === 'number');
  const unlocated = pendingStops.filter((s) => typeof s.lat !== 'number' || typeof s.lon !== 'number');

  if (located.length <= 1) {
    return {
      reorderedStops: [...doneStops, ...located, ...unlocated],
      locatedCount: located.length,
      unlocatedCount: unlocated.length,
      estimatedDriveMinutes: 0
    };
  }

  onStatus?.('Computing optimal route...');

  const useGpsAnchor = startFrom === 'gps' && startCoords && typeof startCoords.lat === 'number';
  let orderedLocated = [];
  let totalSeconds = 0;

  if (groupStreets) {
    const clusters = buildStreetClusters(located, areaLabel);
    let orderedClusters = [];
    let prevCoord = null;

    if (useGpsAnchor) {
      const originPt = { lat: startCoords.lat, lon: startCoords.lon };
      const clusterPts = clusters.map((c) => getClusterAnchorPoint(c, originPt));
      const points = [originPt, ...clusterPts];
      const matrix = await buildTravelCostMatrix(points);
      const orderIndices = solveTSP(matrix, { roundTrip, lockClosestFirst });
      orderedClusters = orderIndices.map((idx) => clusters[idx - 1]);
      let pIdx = 0;
      for (const idx of orderIndices) {
        totalSeconds += matrix[pIdx][idx];
        pIdx = idx;
      }
      prevCoord = originPt;
    } else {
      const originPt = { lat: clusters[0].lat, lon: clusters[0].lon };
      const clusterPts = clusters.map((c) => getClusterAnchorPoint(c, originPt));
      const matrix = await buildTravelCostMatrix(clusterPts);
      // When anchored at cluster[0], cluster[0] IS node 0 (fixed first), so unlock 2-Opt on remaining clusters
      const restIndices = solveTSP(matrix, { roundTrip, lockClosestFirst: false });
      orderedClusters = [clusters[0], ...restIndices.map((idx) => clusters[idx])];
      let pIdx = 0;
      for (const idx of restIndices) {
        totalSeconds += matrix[pIdx][idx];
        pIdx = idx;
      }
      prevCoord = originPt;
    }

    for (const c of orderedClusters) {
      let items = c.stops.map((x) => x.stop);
      if (items.length > 1 && prevCoord) {
        const firstStop = items[0];
        const lastStop = items[items.length - 1];
        const distToFirst = haversineKm(prevCoord.lat, prevCoord.lon, firstStop.lat, firstStop.lon);
        const distToLast = haversineKm(prevCoord.lat, prevCoord.lon, lastStop.lat, lastStop.lon);
        if (distToLast + 0.02 < distToFirst) {
          items = [...items].reverse();
        }
        totalSeconds += (items.length - 1) * 35;
      }
      orderedLocated.push(...items);
      const tail = items[items.length - 1];
      prevCoord = { lat: tail.lat, lon: tail.lon };
    }
  } else {
    if (useGpsAnchor) {
      const points = [{ lat: startCoords.lat, lon: startCoords.lon }, ...located];
      const matrix = await buildTravelCostMatrix(points);
      const orderIndices = solveTSP(matrix, { roundTrip, lockClosestFirst });
      orderedLocated = orderIndices.map((idx) => located[idx - 1]);
      let prev = 0;
      for (const idx of orderIndices) {
        totalSeconds += matrix[prev][idx];
        prev = idx;
      }
    } else {
      const points = [...located];
      const matrix = await buildTravelCostMatrix(points);
      const restIndices = solveTSP(matrix, { roundTrip, lockClosestFirst: false });
      orderedLocated = [located[0], ...restIndices.map((idx) => located[idx])];
      let prev = 0;
      for (const idx of restIndices) {
        totalSeconds += matrix[prev][idx];
        prev = idx;
      }
    }
  }

  return {
    reorderedStops: [...doneStops, ...orderedLocated, ...unlocated],
    locatedCount: located.length,
    unlocatedCount: unlocated.length,
    estimatedDriveMinutes: Math.max(1, Math.round(totalSeconds / 60))
  };
}
