// Navigation links (Maps / Waze / Batch) must stay exactly like this. Any change here is a
// change to how drivers get to houses — test on a phone before updating these expectations.
import test from 'node:test';
import assert from 'node:assert/strict';
import { navDestination, buildSingleStopMapsUrl, buildBatchMapsUrl } from '../address-utils.js';

const area = 'Prescott Valley, AZ 86314';

test('Maps/Waze get house number + street + town, state (no ZIP, no unit)', () => {
  const cases = {
    '8117 N Sunset Ridge': '8117 N Sunset Ridge, Prescott Valley, AZ',
    '8117 North Sunset Ridge, Prescott Valley, AZ 86315': '8117 North Sunset Ridge, Prescott Valley, AZ',
    '2900 W Spirit Ln, Prescott, AZ 86305': '2900 W Spirit Ln, Prescott, AZ',
    '500 Iron Springs Rd Prescott AZ 86305': '500 Iron Springs Rd, Prescott, AZ',
    '3264 N Glassford Hill Rd, Ste B': '3264 N Glassford Hill Rd, Prescott Valley, AZ',
    '123 Main St Apt 4': '123 Main St, Prescott Valley, AZ',
    '8306 N Viewcrest 86315': '8306 N Viewcrest, Prescott Valley, AZ',
    '7282 E Shortcut Pass AZ 86314': '7282 E Shortcut Pass, Prescott Valley, AZ'
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(navDestination({ rawAddress: raw }, area), want, raw);
});

test('Without a Route City the address is sent as typed (street only if no town)', () => {
  assert.equal(navDestination({ rawAddress: '2900 W Spirit Ln' }), '2900 W Spirit Ln');
  assert.equal(navDestination({ rawAddress: '2900 W Spirit Ln, Prescott, AZ' }), '2900 W Spirit Ln, Prescott, AZ');
});

test('Google Maps link', () => {
  assert.equal(
    buildSingleStopMapsUrl({ rawAddress: '8117 N Sunset Ridge', lat: 34.6, lon: -112.3 }, area, { navApp: 'google' }),
    'https://www.google.com/maps/search/?api=1&query=8117%20N%20Sunset%20Ridge%2C%20Prescott%20Valley%2C%20AZ'
  );
});

test('Waze link: address only, never coordinates', () => {
  const url = buildSingleStopMapsUrl({ rawAddress: '8117 N Sunset Ridge', lat: 34.6, lon: -112.3 }, area, { navApp: 'waze' });
  assert.equal(url, 'https://waze.com/ul?q=8117%20N%20Sunset%20Ridge%2C%20Prescott%20Valley%2C%20AZ&navigate=yes');
  assert.ok(!url.includes('ll='));
});

test('Auto-start Google navigation link', () => {
  assert.equal(
    buildSingleStopMapsUrl({ rawAddress: '8117 N Sunset Ridge' }, area, { useDirectIntent: true }),
    'google.navigation:q=8117%20N%20Sunset%20Ridge%2C%20Prescott%20Valley%2C%20AZ&mode=d'
  );
});

test('Batch link', () => {
  assert.equal(
    buildBatchMapsUrl([{ rawAddress: '8117 N Sunset Ridge' }, { rawAddress: '7191 E Rogue Ln Apt 2' }], area, { lat: 34.6, lon: -112.3 }),
    'https://www.google.com/maps/dir/?api=1&origin=34.600000%2C-112.300000&destination=7191%20E%20Rogue%20Ln%2C%20Prescott%20Valley%2C%20AZ&travelmode=driving&waypoints=8117%20N%20Sunset%20Ridge%2C%20Prescott%20Valley%2C%20AZ'
  );
});

const PID = 'ChIJ1234567890abcdefXYZ';

test('Google Maps link adds the Place ID when the stop has one', () => {
  assert.equal(
    buildSingleStopMapsUrl({ rawAddress: '2900 W Spirit Ln', placeId: PID }, 'Prescott, AZ', { navApp: 'google' }),
    `https://www.google.com/maps/search/?api=1&query=2900%20W%20Spirit%20Ln%2C%20Prescott%2C%20AZ&query_place_id=${PID}`
  );
});

test('Waze never gets a Place ID', () => {
  const stop = { rawAddress: '2900 W Spirit Ln', placeId: PID };
  assert.ok(!buildSingleStopMapsUrl(stop, 'Prescott, AZ', { navApp: 'waze' }).includes(PID));
  assert.ok(!buildSingleStopMapsUrl(stop, 'Prescott, AZ', { navApp: 'waze', useDirectIntent: true }).includes(PID));
});

test('Auto-start with a Place ID: Directions link that starts navigation', () => {
  assert.equal(
    buildSingleStopMapsUrl({ rawAddress: '2905 W Spirit Ln, Prescott, AZ 86305', placeId: PID }, '', { useDirectIntent: true }),
    `https://www.google.com/maps/dir/?api=1&destination=2905%20W%20Spirit%20Ln%2C%20Prescott%2C%20AZ&destination_place_id=${PID}&travelmode=driving&dir_action=navigate`
  );
});

test('A malformed Place ID is ignored', () => {
  assert.ok(!buildSingleStopMapsUrl({ rawAddress: '2900 W Spirit Ln', placeId: 'x&y=1' }, '', { navApp: 'google' }).includes('place_id'));
});

test('Batch link: destination and waypoint Place IDs', () => {
  const gps = { lat: 34.6, lon: -112.3 };
  const a = { rawAddress: '8117 N Sunset Ridge', placeId: `${PID}A` };
  const b = { rawAddress: '7191 E Rogue Ln', placeId: `${PID}B` };
  const c = { rawAddress: '123 Main St' };
  const all = buildBatchMapsUrl([a, b], area, gps);
  assert.ok(all.includes(`&destination_place_id=${PID}B`));
  assert.ok(all.includes(`&waypoint_place_ids=${PID}A`));
  const mixed = buildBatchMapsUrl([c, a, b], area, gps);
  assert.ok(mixed.includes(`&destination_place_id=${PID}B`));
  assert.ok(!mixed.includes('waypoint_place_ids'), 'only when every waypoint has one');
});
