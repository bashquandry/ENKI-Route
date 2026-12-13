// Address lookup module contract: address in → { verified, lat, lon, matchedAddress, source } or
// { verified: false }. Success only when the same house number on the same street comes back.
import test from 'node:test';
import assert from 'node:assert/strict';

let responders = {};
globalThis.fetch = async (url, init = {}) => {
  for (const [key, fn] of Object.entries(responders)) {
    if (String(url).includes(key)) {
      const out = await fn(String(url), init);
      if (out instanceof Error) throw out;
      return { ok: out.status ? out.status < 400 : true, status: out.status || 200, json: async () => out.body };
    }
  }
  throw new Error('offline');
};
const L = await import('../address-lookup.js');
const near = { lat: 34.66, lon: -112.32 };
const ctx = { areaLabel: 'Prescott Valley, AZ 86315', near };
const photonFeature = (lat, lon, p) => ({ geometry: { coordinates: [lon, lat] }, properties: p });

test('Photon exact house → verified', async () => {
  responders = { photon: () => ({ body: { features: [photonFeature(34.671, -112.31, { housenumber: '8306', street: 'North Viewcrest', city: 'Prescott Valley', state: 'Arizona', postcode: '86315' })] } }) };
  const r = await L.lookupAddress('8306 North View Crest', ctx);
  assert.equal(r.verified, true);
  assert.equal(r.source, 'photon');
  assert.equal(r.lat, 34.671);
  assert.match(r.matchedAddress, /^8306 North Viewcrest, Prescott Valley/);
});

test('street only / other house number / far away → not verified (falls through)', async () => {
  responders = {
    photon: () => ({ body: { features: [
      photonFeature(34.67, -112.31, { osm_key: 'highway', name: 'East Rogue Lane' }),
      photonFeature(34.67, -112.31, { housenumber: '7193', street: 'East Rogue Lane' }),
      photonFeature(40.0, -100.0, { housenumber: '7191', street: 'East Rogue Lane' })
    ] } }),
    nominatim: () => ({ body: [{ lat: '34.67', lon: '-112.31', address: { road: 'East Rogue Lane' } }] })
  };
  const r = await L.lookupAddress('7191 E Rogue Ln', ctx);
  assert.equal(r.verified, false);
});

test('Photon down → Nominatim exact house → verified', async () => {
  responders = {
    photon: () => new Error('blocked'),
    nominatim: () => ({ body: [{ lat: '34.66', lon: '-112.33', address: { house_number: '7191', road: 'East Rogue Lane', town: 'Prescott Valley', postcode: '86315', 'ISO3166-2-lvl4': 'US-AZ' } }] })
  };
  const r = await L.lookupAddress('7191 E Rogue Ln', ctx);
  assert.equal(r.verified, true);
  assert.equal(r.source, 'nominatim');
});

test('no Google key → free services only, not verified, nothing thrown', async () => {
  L.setGoogleMapsKey('');
  responders = { photon: () => ({ body: { features: [] } }), nominatim: () => ({ body: [] }), googleapis: () => { throw new Error('must not call Google'); } };
  const r = await L.lookupAddress('8331 N Sage Vista', ctx);
  assert.deepEqual(r, { verified: false, reason: 'not-found' });
});

test('Google fallback: exact house → verified with Google address; key sent in header', async () => {
  L.setGoogleMapsKey('AIzaTEST');
  let sentKey = '';
  responders = {
    photon: () => ({ body: { features: [] } }),
    nominatim: () => ({ body: [] }),
    'places:autocomplete': (u, init) => {
      sentKey = init.headers['X-Goog-Api-Key'];
      return { body: { suggestions: [{ placePrediction: { placeId: 'p1', structuredFormat: { mainText: { text: '8331 N Sage Vista' }, secondaryText: { text: 'Prescott Valley, AZ, USA' } } } }] } };
    },
    'places/p1': () => ({ body: { location: { latitude: 34.668, longitude: -112.318 }, addressComponents: [
      { longText: '8331', shortText: '8331', types: ['street_number'] },
      { longText: 'North Sage Vista', shortText: 'N Sage Vista', types: ['route'] },
      { longText: 'Prescott Valley', shortText: 'Prescott Valley', types: ['locality'] },
      { longText: 'Arizona', shortText: 'AZ', types: ['administrative_area_level_1'] },
      { longText: '86315', shortText: '86315', types: ['postal_code'] }
    ] } })
  };
  const r = await L.lookupAddress('8331 North Sage Vista', ctx);
  assert.equal(sentKey, 'AIzaTEST');
  assert.deepEqual(r, { verified: true, lat: 34.668, lon: -112.318, matchedAddress: '8331 N Sage Vista, Prescott Valley, AZ 86315', source: 'google' });
  L.setGoogleMapsKey('');
});

test('bad Google key / quota → not verified, never throws', async () => {
  L.setGoogleMapsKey('AIzaBAD');
  responders = { photon: () => ({ body: { features: [] } }), nominatim: () => ({ body: [] }), googleapis: () => ({ status: 403, body: { error: { message: 'API key not valid' } } }) };
  const r = await L.lookupAddress('8331 N Sage Vista', ctx);
  assert.equal(r.verified, false);
  L.setGoogleMapsKey('');
});

test('lookupAddresses returns one result per id, even when every service throws', async () => {
  responders = { photon: () => new Error('x'), nominatim: () => new Error('y') };
  const m = await L.lookupAddresses([{ id: 'a', rawAddress: '1 A St' }, { id: 'b', rawAddress: '2 B St' }, { id: 'c', rawAddress: '' }], ctx);
  assert.equal(m.size, 3);
  for (const r of m.values()) assert.equal(r.verified, false);
});
