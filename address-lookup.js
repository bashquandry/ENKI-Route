// Address check for new stops: free US Census lookup first, then Google (Places API New)
// with the driver's own key from Settings. An exact match (same house number on the same
// street) is accepted automatically; anything else is left for the driver to pick from
// Google's suggestions. No key ever lives in this file.

import { parseDisplayAddress, streetGroupKey, stripUnitDesignators, buildFullAddressQuery } from './address-utils.js';

const PLACES_BASE = 'https://places.googleapis.com/v1';
let googleKey = '';
let censusCounter = 0;

export function setGoogleMapsKey(key) {
  googleKey = String(key || '').trim();
}

export function hasGoogleKey() {
  return googleKey.length > 0;
}

/** One token per address search: Google bills the typing + the final pick as one session. */
export function newSessionToken() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function houseDigits(value) {
  const m = String(value || '').match(/\d+/);
  return m ? m[0] : '';
}

/** House number + street (no direction/suffix) of what the driver entered. */
export function addressIdentity(rawAddress) {
  const d = parseDisplayAddress(rawAddress, '');
  const key = streetGroupKey(rawAddress);
  return {
    house: d.houseNumber && d.houseNumber !== 'STOP' ? houseDigits(d.houseNumber) : '',
    core: key ? key.core.replace(/\s+/g, '') : '',
    unit: d.unit || ''
  };
}

function sameAddress(a, b) {
  return Boolean(a.house && a.core && a.house === b.house && a.core === b.core);
}

/* ---------- Free: US Census (JSONP, no key) ---------- */

function censusLookup(query, timeoutMs = 5500) {
  return new Promise((resolve) => {
    const cbName = `__enkiCensusCheck_${Date.now()}_${++censusCounter}`;
    let script = null;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { delete window[cbName]; } catch { window[cbName] = undefined; }
      script?.parentNode?.removeChild(script);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    window[cbName] = (data) => {
      const m = data?.result?.addressMatches?.[0];
      if (!m || typeof m.coordinates?.y !== 'number') return finish(null);
      finish({ matchedAddress: m.matchedAddress || '', lat: m.coordinates.y, lon: m.coordinates.x });
    };
    script = document.createElement('script');
    script.async = true;
    script.src = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(query)}&benchmark=Public_AR_Current&format=jsonp&callback=${cbName}`;
    script.onerror = () => finish(null);
    document.head.appendChild(script);
  });
}

/* ---------- Google: Places API (New) ---------- */

async function placesFetch(url, init) {
  const res = await fetch(url, init);
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * Address suggestions for what the driver typed, nearest to `bias` first.
 * Returns [{ placeId, text, main, secondary }] (street addresses only).
 */
export async function googleSuggest(input, { bias = null, sessionToken = '' } = {}) {
  if (!hasGoogleKey()) return [];
  const text = String(input || '').trim();
  if (text.length < 4) return [];
  const body = { input: text, includedRegionCodes: ['us'], languageCode: 'en' };
  if (sessionToken) body.sessionToken = sessionToken;
  if (bias && typeof bias.lat === 'number' && typeof bias.lon === 'number') {
    body.locationBias = { circle: { center: { latitude: bias.lat, longitude: bias.lon }, radius: 50000 } };
    body.origin = { latitude: bias.lat, longitude: bias.lon };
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
      text: p.text?.text || '',
      main: p.structuredFormat?.mainText?.text || p.text?.text || '',
      secondary: p.structuredFormat?.secondaryText?.text || '',
      distanceMeters: typeof p.distanceMeters === 'number' ? p.distanceMeters : null
    }))
    // Street addresses start with a house number; businesses and areas are not stops we can verify
    .filter((p) => /^\s*[NSEW]?\d/i.test(p.main));
}

/** Exact location and the address written the way Google has it. */
export async function googlePlaceAddress(placeId, { sessionToken = '' } = {}) {
  if (!hasGoogleKey() || !placeId) return null;
  const qs = sessionToken ? `?sessionToken=${encodeURIComponent(sessionToken)}` : '';
  const data = await placesFetch(`${PLACES_BASE}/places/${encodeURIComponent(placeId)}${qs}`, {
    headers: {
      'X-Goog-Api-Key': googleKey,
      'X-Goog-FieldMask': 'formattedAddress,location,addressComponents'
    }
  });
  if (!data?.location) return null;
  const comp = (type, short = false) => {
    const c = (data.addressComponents || []).find((x) => (x.types || []).includes(type));
    return c ? (short ? c.shortText : c.longText) || '' : '';
  };
  const number = comp('street_number');
  const route = comp('route', true);
  const city = comp('locality') || comp('postal_town') || comp('sublocality') || comp('neighborhood');
  const st = comp('administrative_area_level_1', true);
  const zip = comp('postal_code');
  const streetLine = [number, route].filter(Boolean).join(' ');
  const cityLine = [city, [st, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return {
    lat: data.location.latitude,
    lon: data.location.longitude,
    formattedAddress: data.formattedAddress || '',
    streetLine,
    cityLine,
    hasHouseNumber: Boolean(number)
  };
}

/** Write a picked Google address back as a stop address, keeping the driver's unit (Apt/Ste). */
export function composeStopAddress(place, unit = '') {
  if (!place?.streetLine) return place?.formattedAddress?.replace(/,\s*USA$/, '') || '';
  return [`${place.streetLine}${unit ? ` ${unit}` : ''}`, place.cityLine].filter(Boolean).join(', ');
}

/** Quick check that a key works (used by the Test button in Settings). */
export async function testGoogleKey(bias = null) {
  const list = await googleSuggest('1600 Amphitheatre Pkwy, Mountain View, CA', { bias, sessionToken: newSessionToken() });
  return list.length;
}

/**
 * Check one address.
 * Returns one of:
 *  { status: 'exact', source: 'census'|'google', lat, lon, rawAddress }  — safe to use as is
 *  { status: 'review', suggestions: n }  — driver should pick from Google's suggestions
 *  { status: 'unchecked' }  — no free match and no Google key (or Google unreachable)
 */
export async function checkAddress(rawAddress, { areaLabel = '', bias = null } = {}) {
  const raw = String(rawAddress || '').trim();
  if (!raw) return { status: 'unchecked' };
  const want = addressIdentity(raw);
  const query = stripUnitDesignators(buildFullAddressQuery({ rawAddress: raw }, areaLabel));

  // 1. Free: Census knows this exact house number on this street
  if (want.house && want.core) {
    const census = await censusLookup(query);
    if (census && sameAddress(want, addressIdentity(census.matchedAddress))) {
      return { status: 'exact', source: 'census', lat: census.lat, lon: census.lon, rawAddress: raw };
    }
  }

  // 2. Google, with the driver's key
  if (!hasGoogleKey()) return { status: 'unchecked' };
  try {
    const sessionToken = newSessionToken();
    const suggestions = await googleSuggest(query, { bias, sessionToken });
    const match = suggestions.find((s) => sameAddress(want, addressIdentity(s.main)));
    if (match) {
      const place = await googlePlaceAddress(match.placeId, { sessionToken });
      if (place?.hasHouseNumber && sameAddress(want, addressIdentity(place.streetLine))) {
        return {
          status: 'exact',
          source: 'google',
          lat: place.lat,
          lon: place.lon,
          rawAddress: composeStopAddress(place, want.unit)
        };
      }
    }
    return { status: 'review', suggestions: suggestions.length };
  } catch {
    return { status: 'unchecked' };
  }
}
