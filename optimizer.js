// Unified Shared Geocoder (US Census TIGER/Line + Parallel Photon + Serialized Bounded Nominatim)
// with Hard Timeouts, In-Flight Deduplication, 2-Stage GPS Lock, and Street-Grouped / Closest-First Optimizer

import { buildFullAddressQuery, parseDisplayAddress, stripUnitDesignators, streetGroupKey } from './address-utils.js';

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
  return stripUnitDesignators(fullQuery);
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

/* ==========================================
   ROUTE PLANNING
   Stops on the same street are grouped into "runs" (split wherever neighbouring stops are far
   apart, so a long road becomes several runs). Each run is driven end to end, and the solver
   knows both ends: it decides which end to enter, and measures travel from the end you leave.
   ========================================== */

const RUN_GAP_KM = 0.4; // start a new run when consecutive stops on a street are further apart than this
const DEFAULT_SPEED_KMH = 40;
const ROAD_FACTOR = 1.35;
const MIN_SECONDS_BETWEEN_SAME_STREET_STOPS = 35;
const SEARCH_TIME_BUDGET_MS = 2500;

function fallbackSeconds(a, b) {
  return ((haversineKm(a.lat, a.lon, b.lat, b.lon) * ROAD_FACTOR) / DEFAULT_SPEED_KMH) * 3600;
}

/** Order points along the direction they mostly spread in (works for straight and gently curving streets). */
function sortAlongStreet(entries) {
  if (entries.length <= 1) return entries;
  const lat0 = entries.reduce((s, e) => s + e.stop.lat, 0) / entries.length;
  const lon0 = entries.reduce((s, e) => s + e.stop.lon, 0) / entries.length;
  const kx = Math.cos((lat0 * Math.PI) / 180) * 111320;
  const ky = 110540;
  const pts = entries.map((e) => ({ e, x: (e.stop.lon - lon0) * kx, y: (e.stop.lat - lat0) * ky }));
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) {
    sxx += p.x * p.x;
    syy += p.y * p.y;
    sxy += p.x * p.y;
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return pts
    .map((p) => ({ ...p, t: p.x * c + p.y * s }))
    .sort((a, b) => (Math.abs(a.t - b.t) > 1 ? a.t - b.t : a.e.houseNum - b.e.houseNum))
    .map((p) => p.e);
}

/**
 * Build street runs. With groupStreets off, every stop is its own run.
 * Each run: { stops: [...in driving order], first, last }.
 */
export function buildStreetRuns(locatedStops, { groupStreets = true } = {}) {
  if (!groupStreets) {
    return locatedStops.map((stop) => ({ stops: [stop], first: stop, last: stop }));
  }

  const byKey = new Map();
  const loose = [];
  for (const stop of locatedStops) {
    const key = streetGroupKey(stop.rawAddress);
    const houseNum = parseDisplayAddress(stop.rawAddress, '').numericHouseVal;
    if (!key) {
      loose.push(stop);
      continue;
    }
    if (!byKey.has(key.core)) byKey.set(key.core, []);
    byKey.get(key.core).push({ stop, houseNum, suffix: key.suffix });
  }

  const runs = [];
  for (const entries of byKey.values()) {
    // "Florentine" (no suffix said) joins "Florentine Rd"; "Florentine Rd" and "Florentine Ct" stay apart.
    const suffixes = [...new Set(entries.map((e) => e.suffix).filter(Boolean))];
    const bySuffix = new Map();
    for (const e of entries) {
      const sfx = e.suffix || (suffixes.length === 1 ? suffixes[0] : '');
      if (!bySuffix.has(sfx)) bySuffix.set(sfx, []);
      bySuffix.get(sfx).push(e);
    }

    for (const streetEntries of bySuffix.values()) {
      const ordered = sortAlongStreet(streetEntries);
      let current = [];
      for (const e of ordered) {
        const prev = current[current.length - 1];
        if (prev && haversineKm(prev.lat, prev.lon, e.stop.lat, e.stop.lon) > RUN_GAP_KM) {
          runs.push(current);
          current = [];
        }
        current.push(e.stop);
      }
      if (current.length) runs.push(current);
    }
  }
  for (const stop of loose) runs.push([stop]);

  return runs.map((stops) => ({ stops, first: stops[0], last: stops[stops.length - 1] }));
}

/** Seconds spent driving within a run (first to last stop). */
function runInternalSeconds(run) {
  let total = 0;
  for (let i = 1; i < run.stops.length; i++) {
    total += Math.max(MIN_SECONDS_BETWEEN_SAME_STREET_STOPS, fallbackSeconds(run.stops[i - 1], run.stops[i]));
  }
  return total;
}

/**
 * Order runs and choose which end of each to enter.
 * matrix: travel seconds between points [origin, run0.first, run0.last, run1.first, run1.last, ...].
 * Starts from nearest-neighbour, then improves with segment reversal (2-opt) and, when
 * `tighten` is on, by moving single runs or short chains of 1–3 runs to better positions.
 * Returns [{ run: index, reversed: bool }] in driving order.
 */
export function planRunOrder(matrix, runCount, {
  roundTrip = false,
  lockFirst = false,
  forcedFirstRun = null,
  tighten = true,
  timeBudgetMs = SEARCH_TIME_BUDGET_MS
} = {}) {
  if (runCount === 0) return [];
  const entryOf = (it) => 1 + it.run * 2 + (it.reversed ? 1 : 0);
  const exitOf = (it) => 1 + it.run * 2 + (it.reversed ? 0 : 1);
  const routeCost = (seq) => {
    let total = 0;
    let at = 0;
    for (const it of seq) {
      total += matrix[at][entryOf(it)];
      at = exitOf(it);
    }
    if (roundTrip) total += matrix[at][0];
    return total;
  };

  // 1. Nearest-neighbour construction
  const used = new Array(runCount).fill(false);
  const seq = [];
  let at = 0;
  if (forcedFirstRun !== null && forcedFirstRun >= 0 && forcedFirstRun < runCount) {
    const reversed = matrix[0][1 + forcedFirstRun * 2 + 1] < matrix[0][1 + forcedFirstRun * 2];
    seq.push({ run: forcedFirstRun, reversed });
    used[forcedFirstRun] = true;
    at = exitOf(seq[0]);
  }
  while (seq.length < runCount) {
    let best = null;
    let bestCost = Infinity;
    for (let r = 0; r < runCount; r++) {
      if (used[r]) continue;
      for (const reversed of [false, true]) {
        const c = matrix[at][1 + r * 2 + (reversed ? 1 : 0)];
        if (c < bestCost) {
          bestCost = c;
          best = { run: r, reversed };
        }
      }
    }
    used[best.run] = true;
    seq.push(best);
    at = exitOf(best);
  }

  const fixed = lockFirst || forcedFirstRun !== null ? 1 : 0;
  if (seq.length - fixed < 1) return seq;

  // 2. Local search
  const flip = (it) => ({ run: it.run, reversed: !it.reversed });
  const deadline = Date.now() + timeBudgetMs;
  let tour = seq;
  let bestCost = routeCost(tour);
  const EPS = 0.5; // seconds
  let improved = true;

  while (improved && Date.now() < deadline) {
    improved = false;

    // 2-opt: reverse a stretch of the route (each run in it is then driven the other way)
    for (let i = fixed; i < tour.length && Date.now() < deadline; i++) {
      for (let k = i; k < tour.length; k++) {
        const cand = [...tour.slice(0, i), ...tour.slice(i, k + 1).reverse().map(flip), ...tour.slice(k + 1)];
        const c = routeCost(cand);
        if (c + EPS < bestCost) {
          tour = cand;
          bestCost = c;
          improved = true;
        }
      }
    }

    if (!tighten) continue;

    // Tighten Route: move 1–3 consecutive runs to the best other position, either direction
    for (let len = 1; len <= 3; len++) {
      for (let i = fixed; i + len <= tour.length && Date.now() < deadline; i++) {
        const segment = tour.slice(i, i + len);
        const rest = [...tour.slice(0, i), ...tour.slice(i + len)];
        const options = [segment, segment.slice().reverse().map(flip)];
        let bestHere = null;
        for (let j = fixed; j <= rest.length; j++) {
          for (const seg of options) {
            if (j === i && seg === segment) continue;
            const cand = [...rest.slice(0, j), ...seg, ...rest.slice(j)];
            const c = routeCost(cand);
            if (c + EPS < bestCost) {
              bestCost = c;
              bestHere = cand;
            }
          }
        }
        if (bestHere) {
          tour = bestHere;
          improved = true;
        }
      }
    }
  }

  return tour;
}

/**
 * Optimize remaining undelivered stops using configurable options:
 * - groupStreets: drive stops on the same stretch of street together (default: true)
 * - lockClosestFirst: keep the first stop picked from your position fixed (default: true)
 * - tighten: Tighten Route pass — move stops/short chains to better spots (default: true)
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
    tighten = true,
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

  // Only geocode stops that don't already have valid coordinates (reuses background-geocoded coordinates)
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
  const runs = buildStreetRuns(located, { groupStreets });

  let origin;
  let forcedFirstRun = null;
  if (useGpsAnchor) {
    origin = { lat: startCoords.lat, lon: startCoords.lon };
  } else {
    // Start from the first stop in the current list
    const firstStop = located[0];
    origin = { lat: firstStop.lat, lon: firstStop.lon };
    forcedFirstRun = runs.findIndex((r) => r.stops.includes(firstStop));
  }

  // Ask for road times only between distinct points (a one-stop run's two ends are the same
  // point), which keeps more routes under the road-time service's size limit; then expand to
  // the [origin, run0.first, run0.last, ...] layout the planner uses.
  const uniquePoints = [origin];
  const indexOfStop = new Map();
  const pointIndex = (stop) => {
    if (!indexOfStop.has(stop)) {
      indexOfStop.set(stop, uniquePoints.length);
      uniquePoints.push(stop);
    }
    return indexOfStop.get(stop);
  };
  const layout = [0];
  for (const run of runs) layout.push(pointIndex(run.first), pointIndex(run.last));
  const uniqueMatrix = await buildTravelCostMatrix(uniquePoints);
  const matrix = layout.map((i) => layout.map((j) => uniqueMatrix[i][j]));

  if (tighten) onStatus?.('Tightening route...');
  const order = planRunOrder(matrix, runs.length, {
    roundTrip,
    lockFirst: useGpsAnchor && lockClosestFirst,
    forcedFirstRun,
    tighten
  });

  const orderedLocated = [];
  let totalSeconds = 0;
  let at = 0;
  for (const { run, reversed } of order) {
    const r = runs[run];
    totalSeconds += matrix[at][1 + run * 2 + (reversed ? 1 : 0)];
    totalSeconds += runInternalSeconds(r);
    at = 1 + run * 2 + (reversed ? 0 : 1);
    orderedLocated.push(...(reversed ? r.stops.slice().reverse() : r.stops));
  }

  return {
    reorderedStops: [...doneStops, ...orderedLocated, ...unlocated],
    locatedCount: located.length,
    unlocatedCount: unlocated.length,
    estimatedDriveMinutes: Math.max(1, Math.round(totalSeconds / 60))
  };
}
