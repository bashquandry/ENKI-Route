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
  assert.deepEqual(r, { verified: true, lat: 34.668, lon: -112.318, matchedAddress: '8331 N Sage Vista, Prescott Valley, AZ 86315', placeId: 'p1', source: 'google' });
  L.setGoogleMapsKey('');
});

test('bad Google key / quota → not verified, never throws', async () => {
  L.setGoogleMapsKey('AIzaBAD');
  responders = { photon: () => ({ body: { features: [] } }), nominatim: () => ({ body: [] }), googleapis: () => ({ status: 403, body: { error: { message: 'API key not valid' } } }) };
  const r = await L.lookupAddress('8331 N Sage Vista', ctx);
  assert.equal(r.verified, false);
  L.setGoogleMapsKey('');
});

test('Google that never answers → stop times out as not verified (does not hang the queue)', async () => {
  L.setGoogleMapsKey('AIzaTEST');
  // A request that only ends when the app gives up on it (like a stalled phone connection)
  const hang = (u, init) => new Promise((_, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal.reason));
  });
  responders = { photon: () => ({ body: { features: [] } }), nominatim: () => ({ body: [] }), googleapis: hang };
  const problemBefore = L.googleProblem();
  const started = Date.now();
  const r = await L.lookupAddress('8331 N Sage Vista', ctx);
  assert.deepEqual(r, { verified: false, reason: 'not-found' });
  assert.ok(Date.now() - started < 9000, 'gave up within the time limit');
  assert.equal(L.googleProblem(), problemBefore, 'a timeout is not reported as Google refusing the key');
  L.setGoogleMapsKey('');
});

test('lookupAddresses returns one result per id, even when every service throws', async () => {
  responders = { photon: () => new Error('x'), nominatim: () => new Error('y') };
  const m = await L.lookupAddresses([{ id: 'a', rawAddress: '1 A St' }, { id: 'b', rawAddress: '2 B St' }, { id: 'c', rawAddress: '' }], ctx);
  assert.equal(m.size, 3);
  for (const r of m.values()) assert.equal(r.verified, false);
});

test('voice address ending with the town still verifies; a neighbor house does not', async () => {
  const feature = (num) => ({ body: { features: [photonFeature(34.66, -112.32, { housenumber: num, street: 'North Example View', city: 'Prescott Valley' })] } });
  responders = { photon: () => feature('1234'), nominatim: () => ({ body: [] }) };
  assert.equal((await L.lookupAddress('1234 North example view Prescott Valley', ctx)).verified, true);
  responders = { photon: () => feature('1236'), nominatim: () => ({ body: [] }) };
  assert.equal((await L.lookupAddress('1234 North example view Prescott Valley', ctx)).verified, false);
});

test('voice spellings match the service: "MC worter" / "view crest" / "e" for East', async () => {
  const pairs = [
    ['1111 North MC worter place', '1111', 'North McWorter Place'],
    ['2222 North view crest', '2222', 'North Viewcrest'],
    ['3333 e Sample Butte', '3333', 'East Sample Butte']
  ];
  for (const [raw, num, street] of pairs) {
    responders = { photon: () => ({ body: { features: [photonFeature(34.66, -112.32, { housenumber: num, street, city: 'Prescott Valley' })] } }), nominatim: () => ({ body: [] }) };
    assert.equal((await L.lookupAddress(raw, ctx)).verified, true, raw);
  }
});

test('addresses with any unit word verify when the service returns that house', async () => {
  responders = {
    photon: () => ({ body: { features: [photonFeature(34.66, -112.32, { housenumber: '123', street: 'Main Street', city: 'Prescott Valley' })] } }),
    nominatim: () => ({ body: [] })
  };
  for (const unit of ['Apt 4', 'Spc 4', 'Space 4', 'Rm 4', 'Room 4', 'Building 2', 'Floor 3', 'Lot 7', '#5']) {
    const r = await L.lookupAddress(`123 Main St ${unit}`, ctx);
    assert.equal(r.verified, true, unit);
    assert.match(r.matchedAddress, /^123 Main Street \S+.*, Prescott Valley/, `${unit}: unit kept on the verified address`);
  }
});

test('Route City ZIP and county are never sent to lookups', async () => {
  assert.equal(L.areaHint('Yavapai County, AZ 86341'), 'AZ');
  assert.equal(L.areaHint('Prescott Valley, AZ 86314'), 'Prescott Valley, AZ');
  let sent = '';
  responders = { photon: (u) => { sent = new URL(u).searchParams.get('q'); return { body: { features: [] } }; }, nominatim: () => ({ body: [] }) };
  await L.lookupAddress('5555 N Example Rd', { areaLabel: 'Yavapai County, AZ 86341', near });
  assert.equal(sent, '5555 N Example Rd, AZ');
});

test('Google suggestions far from the driver are dropped (request shape as in v1.24)', async () => {
  L.setGoogleMapsKey('AIzaTEST');
  let body = null;
  const sug = (id, main, meters) => ({ placePrediction: { placeId: id, distanceMeters: meters, structuredFormat: { mainText: { text: main }, secondaryText: { text: 'AZ, USA' } } } });
  responders = { 'places:autocomplete': (u, init) => { body = JSON.parse(init.body); return { body: { suggestions: [sug('near', '7191 E Example Ln', 3000), sug('far', '7191 East Street', 250000)] } }; } };
  const list = await L.suggestAddresses('7191 East Example Lane', { areaLabel: 'Yavapai County, AZ 86341', near });
  assert.deepEqual(list.map((s) => s.placeId), ['near']);
  assert.ok(body.locationBias?.circle && !body.locationRestriction);
  L.setGoogleMapsKey('');
});

test('Settings Test counts any Google answer (the test address can come back as a place name)', async () => {
  L.setGoogleMapsKey('AIzaTEST');
  responders = { 'places:autocomplete': () => ({ body: { suggestions: [{ placePrediction: { placeId: 'g', structuredFormat: { mainText: { text: 'Googleplex' } } } }] } }) };
  assert.equal(await L.testGoogleKey(), 1);
  L.setGoogleMapsKey('');
});

test('Route City center that cannot be found is asked once per batch, not once per stop', async () => {
  let areaAsks = 0;
  responders = {
    photon: () => ({ body: { features: [] } }),
    nominatim: (u) => { if (u.includes('limit=1')) areaAsks++; return { body: [] }; } // limit=1 = the area-center request
  };
  const items = [1, 2, 3, 4].map((i) => ({ id: `s${i}`, rawAddress: `${i}00 N Elm St` }));
  await L.lookupAddresses(items, { areaLabel: 'Sampleville, AZ', near: null });
  assert.equal(areaAsks, 1);
});

test('GPS town lookup waits in the same 1-per-second Nominatim line as address lookups', async () => {
  const times = [];
  responders = { nominatim: (u) => { times.push(Date.now()); return { body: u.includes('reverse') ? { address: { town: 'Prescott Valley', 'ISO3166-2-lvl4': 'US-AZ' } } : [] }; } };
  const [area] = await Promise.all([L.detectArea(34.6, -112.3), L.areaCenter('Sampletown Two, AZ')]);
  assert.equal(area, 'Prescott Valley, AZ');
  assert.ok(times.length >= 2 && times[1] - times[0] >= 1000, `requests spaced ${times[1] - times[0]} ms apart`);
});

test('lookup range setting (miles): a match 30 miles away is kept at 40 miles, dropped at 20', async () => {
  // ~48 km (30 miles) north of `near`
  const far = { lat: near.lat + 0.4317, lon: near.lon };
  responders = { photon: () => ({ body: { features: [photonFeature(far.lat, far.lon, { housenumber: '4242', street: 'Range Test Road' })] } }), nominatim: () => ({ body: [] }) };
  L.setLookupRangeMiles(40);
  assert.equal((await L.lookupAddress('4242 Range Test Rd', ctx)).verified, true);
  L.setLookupRangeMiles(20);
  assert.equal((await L.lookupAddress('4242 Range Test Rd', ctx)).verified, false);
  L.setLookupRangeMiles(40);
});
