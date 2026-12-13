// Route optimization module contract: stops + settings in, same stops back in driving order.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.fetch = async () => { throw new Error('offline'); }; // OSRM unreachable → straight-line fallback
const { optimizeRemainingStops } = await import('../optimizer.js');

const base = { lat: 34.6, lon: -112.32 };
function makeStops() {
  const stops = [];
  for (let h = 100; h <= 900; h += 100) {
    stops.push({ id: `M${h}`, rawAddress: `${h} N Main St`, lat: base.lat + (h / 100) * 0.0007, lon: base.lon, addrCheck: 'ok' });
  }
  stops.push({ id: 'U1', rawAddress: '55 Unknown Way', addrCheck: 'review' });
  stops.push({ id: 'D1', rawAddress: '1 Done Ct', done: true, lat: 34.7, lon: -112.3, addrCheck: 'ok' });
  return stops;
}
const locationOf = (s) => (s.addrCheck === 'ok' && typeof s.lat === 'number' ? { lat: s.lat, lon: s.lon } : null);

test('returns every stop exactly once, delivered first', async () => {
  const stops = makeStops().reverse();
  const r = await optimizeRemainingStops(stops, { locationOf, startFrom: 'first' });
  assert.equal(r.reorderedStops.length, stops.length);
  assert.deepEqual(new Set(r.reorderedStops), new Set(stops));
  assert.equal(r.reorderedStops[0].id, 'D1');
});

test('same street is driven in house-number order', async () => {
  const shuffled = makeStops().sort((a, b) => a.id.localeCompare(b.id) * (a.id.length % 2 ? 1 : -1));
  const r = await optimizeRemainingStops(shuffled, { locationOf, startCoords: { lat: base.lat - 0.01, lon: base.lon }, startFrom: 'gps' });
  const main = r.reorderedStops.filter((s) => s.id.startsWith('M')).map((s) => parseInt(s.id.slice(1), 10));
  const asc = main.slice().sort((a, b) => a - b);
  assert.ok(JSON.stringify(main) === JSON.stringify(asc) || JSON.stringify(main) === JSON.stringify(asc.reverse()), main.join(','));
});

test('a stop without a location keeps its place in the list', async () => {
  const stops = makeStops();
  const pendingBefore = stops.filter((s) => !s.done).map((s) => s.id);
  const r = await optimizeRemainingStops(stops, { locationOf, startFrom: 'first' });
  const pendingAfter = r.reorderedStops.filter((s) => !s.done).map((s) => s.id);
  assert.equal(pendingAfter.indexOf('U1'), pendingBefore.indexOf('U1'));
  assert.equal(r.unlocatedCount, 1);
});

test('never changes the stop objects themselves', async () => {
  const stops = makeStops();
  const before = JSON.stringify(stops);
  await optimizeRemainingStops(stops, { locationOf, startFrom: 'first' });
  assert.equal(JSON.stringify(stops), before);
});

test('a throwing locationOf does not break optimization', async () => {
  const stops = makeStops();
  const r = await optimizeRemainingStops(stops, { locationOf: () => { throw new Error('boom'); }, startFrom: 'first' });
  assert.equal(r.reorderedStops.length, stops.length);
  assert.equal(r.locatedCount, 0);
});
