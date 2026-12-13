// ADDRESS LOOKUP MODULE
// ---------------------------------------------------------------------------------------------
// Everything about finding where an address is lives in this one file. The rest of the app only
// uses the functions exported under "Public interface" below, and only ever gets back plain
// results — this module never touches a stop, the screen or saved data. It can be rewritten
// (other services, other rules) without changing anything else, as long as the results keep
// the same shape.
//
// Rule (agreed 2026-12-12): a lookup is a SUCCESS only when the result lets us confidently drive
// to that address: the same house number on the same street, at that house's own position.
// A street-only, town-only or range-estimate answer is a FAIL. (US Census only ever estimates
// from address ranges, so it is not used.)
//
// Order: Photon (free, fast) → Nominatim (free, 1 request/second) → Google Places API (New)
// with the driver's own key from Settings (no key ever lives in code).
//
// Never throws: any service error, timeout or block simply counts as "not found" for that service.
// ---------------------------------------------------------------------------------------------

import { parseDisplayAddress, streetGroupKey, stripUnitDesignators } from './address-utils.js';

/* =============================== Public interface ===============================
 *
 *  setGoogleMapsKey(key)                     use (or stop using) Google
 *  hasGoogleKey()                            → boolean
 *  lookupAddress(rawAddress, ctx)            → Result
 *  lookupAddresses([{ id, rawAddress }], ctx, onProgress, onResult) → Map(id → Result)
 *                                            onResult(id, Result) is called as each one finishes
 *  suggestAddresses(text, ctx)               → [Suggestion]   (Google only; [] without a key)
 *  resolveSuggestion(suggestion, { unit })   → Result
 *  newSuggestSession()                       start a new typing session (one Google billing session)
 *  testGoogleKey()                           → number of results (throws with Google's message on a bad key)
 *  googleProblem()                           → Google's last refusal message, or ''
 *  getCurrentGPSPosition(timeoutMs)          → { lat, lon, accuracy }
 *  detectArea(lat, lon)                      → "Town, ST"
 *  areaCenter(areaLabel)                     → { lat, lon } | null
 *
 *  ctx    = { areaLabel: 'Prescott Valley, AZ 86314', near: { lat, lon } | null }
 *  Result = { verified: true,  lat, lon, matchedAddress, source: 'photon'|'nominatim'|'google' }
 *         | { verified: false, reason: 'not-found' | 'no-address' }
 * ================================================================================= */

const PLACES_BASE = 'https://places.googleapis.com/v1';
const PHOTON_TIMEOUT_MS = 2500;
const NOMINATIM_TIMEOUT_MS = 3200;
const NOMINATIM_GAP_MS = 1050; // Nominatim's usage policy: at most 1 request per second
const GOOGLE_TIMEOUT_MS = 4000; // per Google request; slower = "not found" (stop becomes not verified)
const MAX_KM_FROM_AREA = 60; // a "match" farther than this from where we are is the wrong town
const MAX_SUGGESTION_KM = 60; // Google suggestions farther from the driver than this are dropped

let googleKey = '';
let lastGoogleError = ''; // see googleProblem()
let suggestSession = '';
let nominatimChain = Promise.resolve();
const areaCenterCache = new Map();

export function setGoogleMapsKey(key) {
  googleKey = String(key || '').trim();
}

export function hasGoogleKey() {
  return googleKey.length > 0;
}

/* ------------------------------- helpers ------------------------------- */

async function fetchWithTimeout(url, options = {}, timeoutMs = 3200) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function houseDigits(value) {
  const m = String(value || '').match(/\d+/);
  return m ? m[0] : '';
}

/** Street name without direction or suffix, spaces removed: "N View Crest Dr" → "viewcrest". */
function streetCore(streetText) {
  const key = streetGroupKey(`1 ${streetText || ''}`);
  return key ? key.core.replace(/\s+/g, '') : '';
}

/** House number + street core + unit of what the driver entered. */
export function addressIdentity(rawAddress) {
  const d = parseDisplayAddress(rawAddress, '');
  const key = streetGroupKey(rawAddress);
  return {
    house: d.houseNumber && d.houseNumber !== 'STOP' ? houseDigits(d.houseNumber) : '',
    core: key ? key.core.replace(/\s+/g, '') : '',
    unit: d.unit || ''
  };
}

/**
 * The SUCCESS test: same house number on the same street.
 * Voice entry sometimes ends with the town ("8412 North Prairie View Prescott Valley"); if the
 * address ends with the town the service gives for that house, that ending is ignored.
 */
function isSameHouse(rawAddress, house, streetText, town = '') {
  const svcHouse = houseDigits(house);
  const svcCore = streetCore(streetText);
  const same = (w) => Boolean(w.house && w.core && svcHouse === w.house && svcCore === w.core);
  if (same(addressIdentity(rawAddress))) return true;
  const t = String(town || '').trim();
  if (!t) return false;
  const [street, ...rest] = String(rawAddress || '').split(',');
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const trimmed = street.replace(new RegExp(`\\s+${escaped}\\s*$`, 'i'), '');
  return trimmed !== street && same(addressIdentity([trimmed, ...rest].join(',')));
}

function nearEnough(near, lat, lon) {
  if (!near || typeof near.lat !== 'number') return true;
  return haversineKm(near.lat, near.lon, lat, lon) <= MAX_KM_FROM_AREA;
}

function joinAddress(streetLine, unit, city, st, zip) {
  return [`${streetLine}${unit ? ` ${unit}` : ''}`, city, [st, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

/**
 * The Route City box, cut down to what helps a lookup: the town and state only.
 * Its ZIP is dropped (GPS once filled in "Yavapai County, AZ 86341" — a Sedona PO Box ZIP — for
 * Prescott Valley, and nothing matched), and so is a county name. "Yavapai County, AZ 86341" → "AZ".
 */
export function areaHint(areaLabel = '') {
  const parts = String(areaLabel || '')
    .split(',')
    .map((p) => p.replace(/\b\d{5}(?:-\d{4})?\b/g, '').trim())
    .filter((p) => p && !/\bcounty\b/i.test(p));
  return parts.join(', ');
}

function lookupText(rawAddress, areaLabel) {
  const street = stripUnitDesignators(String(rawAddress || '').trim());
  const area = areaHint(areaLabel);
  const hasTown = String(rawAddress || '').includes(',');
  return hasTown || !area ? street : `${street}, ${area}`;
}

/* ------------------------------- providers ------------------------------- */

async function viaPhoton(raw, want, text, near) {
  try {
    let url = `https://photon.komoot.io/api/?q=${encodeURIComponent(text)}&limit=5&lang=en`;
    if (near) url += `&lat=${near.lat.toFixed(5)}&lon=${near.lon.toFixed(5)}`;
    const res = await fetchWithTimeout(url, {}, PHOTON_TIMEOUT_MS);
    if (!res.ok) return null;
    const data = await res.json();
    for (const f of data?.features || []) {
      const [lon, lat] = f.geometry?.coordinates || [];
      const p = f.properties || {};
      if (typeof lat !== 'number' || !nearEnough(near, lat, lon)) continue;
      if (isSameHouse(raw, p.housenumber, p.street, p.city || p.town || p.village || p.district)) {
        return {
          verified: true,
          lat,
          lon,
          matchedAddress: joinAddress(`${p.housenumber} ${p.street}`, want.unit, p.city || p.town || p.village || '', p.state || '', p.postcode || ''),
          source: 'photon'
        };
      }
    }
  } catch {
    // down, blocked or slow: not found here
  }
  return null;
}

function nominatimQueued(url) {
  const run = async () => {
    try {
      const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, NOMINATIM_TIMEOUT_MS);
      await new Promise((r) => setTimeout(r, NOMINATIM_GAP_MS));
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

async function viaNominatim(raw, want, text, near) {
  let url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=us&limit=3&q=${encodeURIComponent(text)}`;
  if (near) {
    const d = 0.4;
    url += `&viewbox=${(near.lon - d).toFixed(4)},${(near.lat + d).toFixed(4)},${(near.lon + d).toFixed(4)},${(near.lat - d).toFixed(4)}&bounded=1`;
  }
  const arr = await nominatimQueued(url);
  if (!Array.isArray(arr)) return null;
  for (const item of arr) {
    const lat = parseFloat(item.lat);
    const lon = parseFloat(item.lon);
    const a = item.address || {};
    if (!Number.isFinite(lat) || !nearEnough(near, lat, lon)) continue;
    if (isSameHouse(raw, a.house_number, a.road, a.city || a.town || a.village || a.hamlet)) {
      const st = (a['ISO3166-2-lvl4'] || '').split('-')[1] || a.state || '';
      return {
        verified: true,
        lat,
        lon,
        matchedAddress: joinAddress(`${a.house_number} ${a.road}`, want.unit, a.city || a.town || a.village || '', st, (a.postcode || '').split('-')[0]),
        source: 'nominatim'
      };
    }
  }
  return null;
}

/**
 * Every Google request goes through here, with a time limit, so a stalled request on weak
 * signal can't hold up the address checks queued behind it. A timeout throws (callers treat
 * it as "not found"); it is not a refusal, so it doesn't change googleProblem().
 */
async function placesFetch(url, init) {
  let res;
  try {
    res = await fetchWithTimeout(url, init, GOOGLE_TIMEOUT_MS);
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      const timeout = new Error('Google took too long to answer');
      timeout.timeout = true;
      throw timeout;
    }
    throw err;
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const err = new Error(data?.error?.message || `HTTP ${res.status}`);
    err.status = res.status;
    lastGoogleError = err.message;
    throw err;
  }
  lastGoogleError = '';
  return data;
}

async function googleAutocomplete(text, near, sessionToken, { addressesOnly = true } = {}) {
  const body = { input: text, includedRegionCodes: ['us'], languageCode: 'en' };
  if (sessionToken) body.sessionToken = sessionToken;
  if (near) {
    // Same request shape that worked in v1.24 (bias, not a hard restriction). Far-away
    // results ("7191 East Street, Tuba City") are dropped below using Google's own distance.
    body.locationBias = { circle: { center: { latitude: near.lat, longitude: near.lon }, radius: 50000 } };
    body.origin = { latitude: near.lat, longitude: near.lon };
  }
  const data = await placesFetch(`${PLACES_BASE}/places:autocomplete`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': googleKey,
      'X-Goog-FieldMask': [
        'suggestions.placePrediction.placeId',
        'suggestions.placePrediction.text.text',
        'suggestions.placePrediction.structuredFormat.mainText.text',
        'suggestions.placePrediction.structuredFormat.secondaryText.text',
        'suggestions.placePrediction.distanceMeters'
      ].join(',')
    },
    body: JSON.stringify(body)
  });
  return (data?.suggestions || [])
    .map((s) => s.placePrediction)
    .filter((p) => p && p.placeId)
    .map((p) => ({
      placeId: p.placeId,
      main: p.structuredFormat?.mainText?.text || p.text?.text || '',
      secondary: (p.structuredFormat?.secondaryText?.text || '').replace(/,\s*USA$/, ''),
      km: typeof p.distanceMeters === 'number' ? p.distanceMeters / 1000 : null
    }))
    .filter((p) => !addressesOnly || /^\s*[NSEW]?\d/i.test(p.main)) // street addresses only
    .filter((p) => !near || p.km === null || p.km <= MAX_SUGGESTION_KM); // near the driver only
}

async function googleDetails(placeId, sessionToken) {
  const qs = sessionToken ? `?sessionToken=${encodeURIComponent(sessionToken)}` : '';
  const data = await placesFetch(`${PLACES_BASE}/places/${encodeURIComponent(placeId)}${qs}`, {
    headers: { 'X-Goog-Api-Key': googleKey, 'X-Goog-FieldMask': 'formattedAddress,location,addressComponents' }
  });
  if (!data?.location) return null;
  const comp = (type, short = false) => {
    const c = (data.addressComponents || []).find((x) => (x.types || []).includes(type));
    return c ? (short ? c.shortText : c.longText) || '' : '';
  };
  return {
    lat: data.location.latitude,
    lon: data.location.longitude,
    number: comp('street_number'),
    route: comp('route', true),
    city: comp('locality') || comp('postal_town') || comp('sublocality') || comp('neighborhood'),
    st: comp('administrative_area_level_1', true),
    zip: comp('postal_code')
  };
}

function googleResult(place, unit) {
  return {
    verified: true,
    lat: place.lat,
    lon: place.lon,
    matchedAddress: joinAddress(`${place.number} ${place.route}`, unit, place.city, place.st, place.zip),
    source: 'google'
  };
}

async function viaGoogle(raw, want, text, near) {
  if (!hasGoogleKey()) return null;
  try {
    const session = newToken();
    const list = await googleAutocomplete(text, near, session);
    const match = list.find((s) => isSameHouse(raw, houseDigits(s.main), s.main.replace(/^\s*\S+\s*/, ''), s.secondary.split(',')[0]));
    if (!match) return null;
    const place = await googleDetails(match.placeId, session);
    if (place && isSameHouse(raw, place.number, place.route, place.city) && nearEnough(near, place.lat, place.lon)) {
      return googleResult(place, want.unit);
    }
  } catch {
    // bad key, quota, network: not found here
  }
  return null;
}

function newToken() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/* ------------------------------- public: lookups ------------------------------- */

export async function lookupAddress(rawAddress, { areaLabel = '', near = null } = {}) {
  const want = addressIdentity(rawAddress);
  if (!want.house || !want.core) return { verified: false, reason: 'no-address' };
  const text = lookupText(rawAddress, areaLabel);
  const center = near || (await areaCenter(areaLabel));
  return (
    (await viaPhoton(rawAddress, want, text, center)) ||
    (await viaNominatim(rawAddress, want, text, center)) ||
    (await viaGoogle(rawAddress, want, text, center)) || { verified: false, reason: 'not-found' }
  );
}

export async function lookupAddresses(items, ctx = {}, onProgress, onResult) {
  const results = new Map();
  const list = (items || []).filter((it) => it && it.id);
  const near = ctx.near || (await areaCenter(ctx.areaLabel));
  let cursor = 0;
  let done = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const item = list[cursor++];
      let result;
      try {
        result = await lookupAddress(item.rawAddress, { areaLabel: ctx.areaLabel, near });
      } catch {
        result = { verified: false, reason: 'not-found' };
      }
      results.set(item.id, result);
      try { onResult?.(item.id, result); } catch { /* ignore UI errors */ }
      done++;
      try { onProgress?.(done, list.length); } catch { /* ignore UI errors */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, list.length) }, () => worker()));
  return results;
}

/* ------------------------------- public: suggestions (Google) ------------------------------- */

export function newSuggestSession() {
  suggestSession = newToken();
}

export async function suggestAddresses(text, { areaLabel = '', near = null } = {}) {
  if (!hasGoogleKey()) return [];
  const value = String(text || '').trim();
  if (value.length < 5) return [];
  if (!suggestSession) newSuggestSession();
  const center = near || (await areaCenter(areaLabel));
  return (await googleAutocomplete(lookupText(value, areaLabel), center, suggestSession)).slice(0, 5);
}

export async function resolveSuggestion(suggestion, { unit = '' } = {}) {
  if (!hasGoogleKey() || !suggestion?.placeId) return { verified: false, reason: 'not-found' };
  try {
    const place = await googleDetails(suggestion.placeId, suggestSession);
    newSuggestSession(); // the pick ends this billing session
    if (!place) return { verified: false, reason: 'not-found' };
    if (!place.number) return { verified: false, reason: 'not-found' }; // a street, not a house
    return googleResult(place, unit);
  } catch {
    return { verified: false, reason: 'not-found' };
  }
}

export async function testGoogleKey() {
  // No area limit here: the test address is in California.
  // Any answer counts: Google may return this address as the place "Googleplex".
  const list = await googleAutocomplete('1600 Amphitheatre Pkwy, Mountain View, CA', null, newToken(), { addressesOnly: false });
  return list.length;
}

/** Google's last refusal message (bad key, site not allowed, quota), or '' if the last call worked. */
export function googleProblem() {
  return lastGoogleError;
}

/* ------------------------------- public: position & area ------------------------------- */

const US_STATE_ABBREV_BY_NAME = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT',
  delaware: 'DE', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
  kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI',
  minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH',
  'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH',
  oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD',
  tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV',
  wisconsin: 'WI', wyoming: 'WY', 'district of columbia': 'DC'
};

/** GPS: high accuracy first, then fast network location if the roof blocks satellites. */
export async function getCurrentGPSPosition(timeoutMs = 4500) {
  if (!navigator.geolocation) throw new Error('Geolocation not supported by browser.');
  const requestPos = (highAccuracy, waitMs, maxAge) =>
    new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy }),
        (err) => reject(err),
        { enableHighAccuracy: highAccuracy, timeout: waitMs, maximumAge: maxAge }
      );
    });
  try {
    return await requestPos(true, timeoutMs, 20000);
  } catch (err) {
    if (err && err.code === 1) throw err;
    return await requestPos(false, 3500, 60000);
  }
}

/**
 * "Town, ST" for a GPS position. No ZIP and no county: the reverse lookup's ZIP can be wrong
 * (it once gave a Sedona PO Box ZIP in Prescott Valley) and a county name doesn't help lookups.
 * Outside town limits, the nearest town name is used.
 */
export async function detectArea(lat, lon) {
  const fromNominatim = async (zoom) => {
    const res = await fetchWithTimeout(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&zoom=${zoom}`,
      { headers: { Accept: 'application/json' } },
      3200
    );
    if (!res.ok) return null;
    const addr = (await res.json())?.address || {};
    const town = addr.city || addr.town || addr.village || addr.hamlet || '';
    const rawState = addr.state || '';
    const st = addr['ISO3166-2-lvl4']?.split('-')[1] || US_STATE_ABBREV_BY_NAME[rawState.toLowerCase()] || rawState;
    return { town, st };
  };
  try {
    let r = await fromNominatim(16);
    if (r && !r.town) r = (await fromNominatim(10)) || r;
    if (r && (r.town || r.st)) return [r.town, r.st].filter(Boolean).join(', ');
  } catch {
    // try the next service
  }
  try {
    const res2 = await fetchWithTimeout(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=en`,
      {},
      3200
    );
    if (res2.ok) {
      const d = await res2.json();
      const town = [d.city, d.locality].find((c) => c && !/\bcounty\b/i.test(c)) || '';
      const st = (d.principalSubdivisionCode || '').replace(/^US-/, '') || d.principalSubdivision || '';
      const label = [town, st].filter(Boolean).join(', ');
      if (label) return label;
    }
  } catch {
    // fall through
  }
  throw new Error('Could not detect the town from GPS.');
}

/**
 * Center of the Route City area, used to keep lookups near where we are. Cached; a failed
 * lookup is remembered for a few minutes too, so a batch of stops doesn't ask again for every
 * stop (each ask waits in Nominatim's 1-per-second line).
 */
const AREA_CENTER_RETRY_MS = 5 * 60 * 1000;
export async function areaCenter(areaLabel) {
  const hint = areaHint(areaLabel);
  if (!hint.includes(',')) return null; // no town in it (just a state): its center is no help
  const key = hint.toLowerCase();
  const cached = areaCenterCache.get(key);
  if (cached && (cached.center || Date.now() < cached.retryAt)) return cached.center;
  const result = await nominatimQueued(
    `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(hint)}&countrycodes=us&limit=1`
  );
  const center = Array.isArray(result) && result[0] ? { lat: parseFloat(result[0].lat), lon: parseFloat(result[0].lon) } : null;
  const found = center && Number.isFinite(center.lat) ? center : null;
  areaCenterCache.set(key, { center: found, retryAt: Date.now() + AREA_CENTER_RETRY_MS });
  return found;
}
