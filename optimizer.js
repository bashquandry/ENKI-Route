// ROUTE OPTIMIZATION MODULE
// ---------------------------------------------------------------------------------------------
// Takes the stops and the route settings, gives the stops back in driving order. It never looks
// up addresses: the app tells it where each stop is through `locationOf(stop)`; a stop without
// a location keeps its place in the list. Road times come from OSRM, falling back to straight-line
// distance offline.
//
// Public interface:
//   optimizeRemainingStops(stops, settings) → { reorderedStops, locatedCount, unlocatedCount, estimatedDriveMinutes }
//   haversineKm(lat1, lon1, lat2, lon2)
// ---------------------------------------------------------------------------------------------

import { parseDisplayAddress, streetGroupKey } from './address-utils.js';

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

/** True when a stop's pin is only "somewhere on the street", not the house itself. */
function isStreetOnlyPin(stop) {
  return stop.geoPrecision === 'street';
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
 * Where to plan a stop from. A street-only pin is moved to where its house number falls
 * between the nearest exactly-pinned neighbours on the same run (or onto the nearest one).
 */
function planningPoints(runStops, houseNums, isApproximate) {
  const precise = [];
  runStops.forEach((stop, i) => {
    if (!isApproximate(stop)) precise.push(i);
  });
  return runStops.map((stop, i) => {
    if (!isApproximate(stop) || precise.length === 0) return { lat: stop.lat, lon: stop.lon };
    let before = -1;
    let after = -1;
    for (const p of precise) {
      if (p < i) before = p;
      else if (after === -1) after = p;
    }
    if (before === -1) return { lat: runStops[after].lat, lon: runStops[after].lon };
    if (after === -1) return { lat: runStops[before].lat, lon: runStops[before].lon };
    const h0 = houseNums[before];
    const h1 = houseNums[after];
    const f = h1 !== h0 ? Math.min(1, Math.max(0, (houseNums[i] - h0) / (h1 - h0))) : 0.5;
    const A = runStops[before];
    const B = runStops[after];
    return { lat: A.lat + (B.lat - A.lat) * f, lon: A.lon + (B.lon - A.lon) * f };
  });
}

/** Split an ordered street into runs wherever two exactly-pinned neighbours are far apart. */
function splitIntoRuns(ordered, runs, isApproximate) {
  let current = [];
  let lastPrecise = null;
  for (const e of ordered) {
    if (!isApproximate(e.stop)) {
      if (lastPrecise && haversineKm(lastPrecise.lat, lastPrecise.lon, e.stop.lat, e.stop.lon) > RUN_GAP_KM) {
        runs.push(current);
        current = [];
      }
      lastPrecise = e.stop;
    }
    current.push(e);
  }
  if (current.length) runs.push(current);
}

function makeRun(entries, isApproximate = isStreetOnlyPin) {
  const stops = entries.map((e) => e.stop);
  const points = planningPoints(stops, entries.map((e) => e.houseNum), isApproximate);
  return { stops, points, first: stops[0], last: stops[stops.length - 1] };
}

/**
 * Build street runs. With groupStreets off, every stop is its own run.
 * Each run: { stops: [...in driving order], points: [planning {lat, lon} per stop], first, last }.
 *
 * On one street (and one direction half, e.g. "N" or "S"), stops are ordered by house number,
 * which is reliable even when a geocoder only found the street. Pins are used to split the
 * street where it has a real gap, and to order stops that have no house number.
 */
export function buildStreetRuns(locatedStops, { groupStreets = true } = {}) {
  if (!groupStreets) {
    return locatedStops.map((stop) => makeRun([{ stop, houseNum: 0 }]));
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
    byKey.get(key.core).push({ stop, houseNum, suffix: key.suffix, dirs: key.dirs || '' });
  }

  const groupBy = (entries, field) => {
    // A stop that left out the suffix/direction joins the only one given on that street.
    const given = [...new Set(entries.map((e) => e[field]).filter(Boolean))];
    const out = new Map();
    for (const e of entries) {
      const k = e[field] || (given.length === 1 ? given[0] : '');
      if (!out.has(k)) out.set(k, []);
      out.get(k).push(e);
    }
    return [...out.values()];
  };

  // Stops saved before pins were graded have no geoPrecision. If different houses on one
  // street share the exact same pin, the geocoder only found the street: treat them that way.
  const stacked = new Set();
  for (const entries of byKey.values()) {
    const housesAt = new Map();
    for (const e of entries) {
      const k = `${e.stop.lat.toFixed(5)},${e.stop.lon.toFixed(5)}`;
      if (!housesAt.has(k)) housesAt.set(k, []);
      housesAt.get(k).push(e);
    }
    for (const group of housesAt.values()) {
      if (new Set(group.map((e) => e.houseNum)).size > 1) group.forEach((e) => stacked.add(e.stop));
    }
  }
  const isApproximate = (stop) => isStreetOnlyPin(stop) || stacked.has(stop);

  const runs = [];
  for (const entries of byKey.values()) {
    // "Florentine" (no suffix said) joins "Florentine Rd"; "Florentine Rd" and "Florentine Ct" stay apart.
    for (const streetEntries of groupBy(entries, 'suffix')) {
      for (const halfEntries of groupBy(streetEntries, 'dirs')) {
        const numbered = halfEntries.filter((e) => e.houseNum > 0);
        const unnumbered = halfEntries.filter((e) => !(e.houseNum > 0));
        if (numbered.length) {
          splitIntoRuns(numbered.slice().sort((a, b) => a.houseNum - b.houseNum), runs, isApproximate);
        }
        if (unnumbered.length) {
          splitIntoRuns(sortAlongStreet(unnumbered), runs, isApproximate);
        }
      }
    }
  }
  for (const stop of loose) runs.push([{ stop, houseNum: 0 }]);

  return runs.map((entries) => makeRun(entries, isApproximate));
}

/** Seconds spent driving within a run (first to last stop). */
function runInternalSeconds(run) {
  let total = 0;
  for (let i = 1; i < run.points.length; i++) {
    total += Math.max(MIN_SECONDS_BETWEEN_SAME_STREET_STOPS, fallbackSeconds(run.points[i - 1], run.points[i]));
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
 * Order the stops that haven't been delivered.
 *
 * settings:
 * - locationOf(stop) → { lat, lon } | null: where a stop is (default: its lat/lon fields).
 *   Stops without a location are not moved: they keep their place in the list.
 * - startCoords: where the driver is ({ lat, lon }), used when startFrom is 'gps'
 * - groupStreets: drive stops on the same stretch of street together (default: true)
 * - lockClosestFirst: keep the first stop picked from your position fixed (default: true)
 * - tighten: Tighten Route pass — move stops/short chains to better spots (default: true)
 * - startFrom: 'gps' | 'first' (default: 'gps')
 * - roundTrip: finish at last stop vs loop back to start (default: false)
 */
export async function optimizeRemainingStops(
  stops,
  {
    locationOf = (s) => (typeof s.lat === 'number' && typeof s.lon === 'number' ? { lat: s.lat, lon: s.lon } : null),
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

  // Work on stand-ins so this module never changes the app's stop objects.
  const standIns = [];
  const isLocated = pendingStops.map((stop) => {
    let loc = null;
    try {
      loc = locationOf(stop);
    } catch {
      loc = null;
    }
    if (!loc || typeof loc.lat !== 'number' || typeof loc.lon !== 'number') return false;
    standIns.push({ ref: stop, rawAddress: stop.rawAddress, lat: loc.lat, lon: loc.lon, geoPrecision: 'house' });
    return true;
  });
  const unlocatedCount = pendingStops.length - standIns.length;

  // Put the ordered located stops into the slots located stops had; unlocated stops stay put.
  const assemble = (orderedLocated) => {
    const queue = orderedLocated.slice();
    const merged = pendingStops.map((stop, i) => (isLocated[i] ? queue.shift() : stop));
    return [...doneStops, ...merged];
  };

  if (standIns.length <= 1) {
    return {
      reorderedStops: stops,
      locatedCount: standIns.length,
      unlocatedCount,
      estimatedDriveMinutes: 0
    };
  }

  onStatus?.('Computing optimal route...');

  const useGpsAnchor = startFrom === 'gps' && startCoords && typeof startCoords.lat === 'number';
  const runs = buildStreetRuns(standIns, { groupStreets });

  let origin;
  let forcedFirstRun = null;
  if (useGpsAnchor) {
    origin = { lat: startCoords.lat, lon: startCoords.lon };
  } else {
    // Start from the first located stop in the current list
    const firstStop = standIns[0];
    origin = { lat: firstStop.lat, lon: firstStop.lon };
    forcedFirstRun = runs.findIndex((r) => r.stops.includes(firstStop));
  }

  // Ask for road times only between distinct points (a one-stop run's two ends are the same
  // point), which keeps more routes under the road-time service's size limit; then expand to
  // the [origin, run0.first, run0.last, ...] layout the planner uses.
  const uniquePoints = [origin];
  const indexOfPoint = new Map();
  const pointIndex = (pt) => {
    const key = `${pt.lat.toFixed(6)},${pt.lon.toFixed(6)}`;
    if (!indexOfPoint.has(key)) {
      indexOfPoint.set(key, uniquePoints.length);
      uniquePoints.push(pt);
    }
    return indexOfPoint.get(key);
  };
  const layout = [0];
  for (const run of runs) layout.push(pointIndex(run.points[0]), pointIndex(run.points[run.points.length - 1]));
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
    reorderedStops: assemble(orderedLocated.map((s) => s.ref)),
    locatedCount: standIns.length,
    unlocatedCount,
    estimatedDriveMinutes: Math.max(1, Math.round(totalSeconds / 60))
  };
}
