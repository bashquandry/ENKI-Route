// Small helpers shared by the other modules (address text, address lookup, route optimization).
// Plain functions and data only: no screen, no saved data, no stops.

/** Straight-line distance in kilometres between two lat/lon points. */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * How much ground a run covered (v1.33, Shift Log). `points` = delivered stops with a map pin, in
 * delivery order: [{ lat, lon }]. Returns { areaSqMi, stopMiles, count }:
 * areaSqMi  = area inside the outline around all the pins (convex hull), null with fewer than 3 pins;
 * stopMiles = straight-line miles from pin to pin in delivery order (road miles are more), null with fewer than 2.
 */
export function routeCoverage(points) {
  const pts = (points || []).filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon));
  const count = pts.length;
  let stopMiles = null;
  if (count >= 2) {
    stopMiles = 0;
    for (let i = 1; i < count; i++) {
      stopMiles += haversineKm(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon) / 1.609344;
    }
  }
  let areaSqMi = null;
  if (count >= 3) {
    // Flat map around the run's middle latitude (fine for a few miles across), in miles
    const R = 3958.8;
    const toRad = (d) => (d * Math.PI) / 180;
    const lat0 = toRad(pts.reduce((sum, p) => sum + p.lat, 0) / count);
    const xy = pts
      .map((p) => [R * toRad(p.lon) * Math.cos(lat0), R * toRad(p.lat)])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (list) => {
      const h = [];
      for (const p of list) {
        while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
        h.push(p);
      }
      h.pop();
      return h;
    };
    const hull = [...half(xy), ...half([...xy].reverse())];
    let twice = 0;
    for (let i = 0; i < hull.length; i++) {
      const [x1, y1] = hull[i];
      const [x2, y2] = hull[(i + 1) % hull.length];
      twice += x1 * y2 - x2 * y1;
    }
    areaSqMi = Math.abs(twice) / 2;
  }
  return { areaSqMi, stopMiles, count };
}

/** fetch() with a time limit, so a stalled mobile connection can never hang what waits on it. */
export async function fetchWithTimeout(url, options = {}, timeoutMs = 3200) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** US state (and DC) names → two-letter codes. */
export const US_STATE_ABBREV_BY_NAME = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT',
  delaware: 'DE', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
  kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI',
  minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH',
  'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH',
  oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD',
  tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV',
  wisconsin: 'WI', wyoming: 'WY', 'district of columbia': 'DC'
};

/** The two-letter codes themselves ("AZ", "DC", …). */
export const US_STATE_CODES = new Set(Object.values(US_STATE_ABBREV_BY_NAME));
