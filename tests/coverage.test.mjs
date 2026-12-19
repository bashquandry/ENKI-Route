// v1.33 Shift Log: area covered (outline around the pins) and straight-line miles stop to stop.
import test from 'node:test';
import assert from 'node:assert/strict';
import { routeCoverage } from '../common.js';

const DEG_PER_MILE_LAT = 180 / (Math.PI * 3958.8);
const LAT0 = 34.6; // Prescott Valley
const DEG_PER_MILE_LON = DEG_PER_MILE_LAT / Math.cos((LAT0 * Math.PI) / 180);
const at = (eastMi, northMi) => ({ lat: LAT0 + northMi * DEG_PER_MILE_LAT, lon: -112.3 + eastMi * DEG_PER_MILE_LON });

test('1 mile square = 1 sq mi; points inside the outline do not add area', () => {
  const r = routeCoverage([at(0, 0), at(1, 0), at(0.5, 0.5), at(1, 1), at(0, 1), at(0.2, 0.7)]);
  assert.ok(Math.abs(r.areaSqMi - 1) < 0.01, String(r.areaSqMi));
  assert.equal(r.count, 6);
});

test('stop to stop follows delivery order', () => {
  const r = routeCoverage([at(0, 0), at(1, 0), at(1, 1)]);
  assert.ok(Math.abs(r.stopMiles - 2) < 0.01, String(r.stopMiles));
  assert.ok(Math.abs(r.areaSqMi - 0.5) < 0.01, String(r.areaSqMi));
});

test('too few pins: no area under 3, no miles under 2; stops in a line have no area', () => {
  assert.deepEqual(routeCoverage([]), { areaSqMi: null, stopMiles: null, count: 0 });
  const two = routeCoverage([at(0, 0), at(0, 3)]);
  assert.equal(two.areaSqMi, null);
  assert.ok(Math.abs(two.stopMiles - 3) < 0.01);
  assert.equal(routeCoverage([at(0, 0), at(1, 0), at(2, 0)]).areaSqMi, 0);
  assert.equal(routeCoverage([{ lat: 'x' }, at(0, 0), null]).count, 1);
});
