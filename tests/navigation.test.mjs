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
