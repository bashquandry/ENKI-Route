// Address text helpers: every unit word is read the same way everywhere (HUD, navigation text,
// duplicate check, street grouping). They all come from UNIT_LABELS in address-utils.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDisplayAddress, navDestination, addressesLikelySame, streetGroupKey, stripUnitDesignators } from '../address-utils.js';

const UNITS = ['Apt 4', 'Apartment 4', 'Ste B', 'Suite 200', 'Unit 4B', 'Bldg C', 'Building 2', 'Floor 3', 'Fl 3', 'Rm 4', 'Room 4', 'Lot 7', 'Spc 12', 'Space 12', '#5', '# 5'];

test('every unit word: street stays "MAIN ST", unit shown separately, navigation drops it', () => {
  for (const unit of UNITS) {
    const raw = `123 Main St ${unit}`;
    const d = parseDisplayAddress(raw);
    assert.equal(d.houseNumber, '123', raw);
    assert.equal(d.streetName, 'MAIN ST', raw);
    assert.ok(d.unit, `${raw}: unit shown`);
    assert.equal(navDestination({ rawAddress: raw }), '123 Main St', raw);
    assert.deepEqual(streetGroupKey(raw), { core: 'main', suffix: 'st', dirs: '' }, raw);
  }
});

test('unit after a comma is read the same way', () => {
  for (const unit of UNITS) {
    const d = parseDisplayAddress(`123 Main St, ${unit}, Prescott Valley, AZ`);
    assert.equal(d.streetName, 'MAIN ST', unit);
    assert.ok(d.unit, unit);
    assert.equal(d.cityLine, 'Prescott Valley, AZ', unit);
  }
});

test('same unit with a different label is the same stop; a different unit is not', () => {
  assert.equal(addressesLikelySame('123 Main St Spc 12', '123 Main St Space 12'), true);
  assert.equal(addressesLikelySame('123 Main St Rm 4', '123 Main St Room #4'), true);
  assert.equal(addressesLikelySame('123 Main St Ste B', '123 Main St #B'), true);
  assert.equal(addressesLikelySame('123 Main St Spc 12', '123 Main St Spc 14'), false);
});

test('street names that use unit words stay street names (navigation keeps them)', () => {
  const cases = {
    '1200 Space Center Blvd': 'SPACE CENTER BLVD',
    '100 Unit Rd': 'UNIT RD',
    '200 Lot Ln': 'LOT LN',
    '100 Room Rd': 'ROOM RD',
    '12 Apartment Way': 'APARTMENT WAY'
  };
  for (const [raw, street] of Object.entries(cases)) {
    assert.equal(parseDisplayAddress(raw).streetName, street, raw);
    assert.equal(navDestination({ rawAddress: raw }), raw, raw);
    assert.equal(stripUnitDesignators(raw), raw, raw);
  }
});

test('"FL" before a ZIP, or as the state, is Florida, not a floor', () => {
  for (const raw of ['500 Main St, Miami, FL 33101', '500 Main St, Miami, FL']) {
    const d = parseDisplayAddress(raw);
    assert.equal(d.unit, '', raw);
    assert.match(d.cityLine, /^Miami, FL/, raw);
  }
});

test('a ZIP (or "ST ZIP") at the end is not part of the street', () => {
  assert.equal(parseDisplayAddress('8306 N Viewcrest 86315').streetName, 'N VIEWCREST');
  assert.equal(parseDisplayAddress('7282 E Shortcut Pass AZ 86314').streetName, 'E SHORTCUT PASS');
  assert.equal(parseDisplayAddress('7282 E Shortcut Pass AZ 86314').cityLine, 'AZ 86314');
});
