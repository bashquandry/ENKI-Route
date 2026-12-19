// Address text helpers: every unit word is read the same way everywhere (HUD, navigation text,
// duplicate check, street grouping). They all come from UNIT_LABELS in address-utils.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDisplayAddress, navDestination, addressesLikelySame, streetGroupKey, stripUnitDesignators, splitUnit, parseVoiceOrRawLine, stopDisplay } from '../address-utils.js';

const UNITS = ['Box 7', 'PO Box 7', 'Apt 4', 'Apartment 4', 'Ste B', 'Suite 200', 'Unit 4B', 'Bldg C', 'Building 2', 'Floor 3', 'Fl 3', 'Rm 4', 'Room 4', 'Lot 7', 'Spc 12', 'Space 12', '#5', '# 5'];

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

test('splitUnit: unit after a street ending (any value) or with a number / single letter', () => {
  const cases = {
    '8183 East Florentine Road Apartment B': ['8183 East Florentine Road', 'Apartment B'],
    '1279 Happy Drive Unit 7': ['1279 Happy Drive', 'Unit 7'],
    '1279 Happy Drive Apt Rear': ['1279 Happy Drive', 'Apt Rear'],
    '123 Main St Unit PH': ['123 Main St', 'Unit PH'],
    '8117 N Sunset Ridge Space 12': ['8117 N Sunset Ridge', 'Space 12'],
    '8331 N Sage Vista Apt B': ['8331 N Sage Vista', 'Apt B'],
    '3264 N Glassford Hill Rd, Ste B': ['3264 N Glassford Hill Rd', 'Ste B'],
    '3264 N Glassford Hill Rd, Ste B, Prescott Valley, AZ': ['3264 N Glassford Hill Rd, Prescott Valley, AZ', 'Ste B'],
    '123 Main St PO Box 45': ['123 Main St', 'PO Box 45'],
    '123 Main St Box 7': ['123 Main St', 'Box 7'],
    '123 Main St #5': ['123 Main St', '#5']
  };
  for (const [raw, [address, unit]] of Object.entries(cases)) assert.deepEqual(splitUnit(raw), { address, unit }, raw);
});

test('splitUnit: no unit when the end is a street name, direction, town, state or ZIP', () => {
  for (const raw of ['1200 Space Center Blvd', '100 Unit Rd', '100 Main St N', '1279 Happy Drive Prescott Valley',
    '500 Main St, Miami, FL 33101', '8306 N Viewcrest 86315', 'PO Box 45', '8120 E Florentine Rd']) {
    assert.deepEqual(splitUnit(raw), { address: raw, unit: '' }, raw);
  }
});

test('voice line: address, unit, car zone and note come out separately', () => {
  assert.deepEqual(parseVoiceOrRawLine('8183 East Florentine Road apartment B trunk note gate 1234'),
    { rawAddress: '8183 East Florentine Road', unit: 'apartment B', zone: 'TRUNK', note: 'gate 1234', packages: 1 });
});

test('Unit field: shown on the HUD, used for duplicates, never in navigation', () => {
  const stop = { rawAddress: '8183 E Florentine Rd', unit: 'apartment b' };
  assert.equal(stopDisplay(stop).unit, 'APT B');
  assert.equal(navDestination(stop), '8183 E Florentine Rd');
  assert.equal(addressesLikelySame('123 Main St', '123 Main St', 'Apt 1', 'Apt 2'), false);
  assert.equal(addressesLikelySame('123 Main St', '123 Main St', 'PO Box 45', 'Box 45'), true);
  assert.equal(addressesLikelySame('123 Main St Apt 1', '123 Main St', '', 'Apartment 1'), true); // older stop vs new
});

// v1.33: one BACK button; hold and slide picks BACK L / BACK R. Saved zones stay the same five.
import { CAR_ZONES, ZONE_BUTTONS, zoneButtonFor, backZoneForSlide } from '../address-utils.js';

test('car zones: saved values unchanged, buttons are FRONT · BACK · TRUNK', () => {
  assert.deepEqual(CAR_ZONES, ['FRONT', 'BACK L', 'BACK R', 'BACK', 'TRUNK']);
  assert.deepEqual(ZONE_BUTTONS, ['FRONT', 'BACK', 'TRUNK']);
  assert.equal(zoneButtonFor('BACK L'), 'BACK');
  assert.equal(zoneButtonFor('BACK R'), 'BACK');
  assert.equal(zoneButtonFor('BACK'), 'BACK');
  assert.equal(zoneButtonFor('FRONT'), 'FRONT');
  assert.equal(zoneButtonFor(''), '');
});

test('BACK slide: left = BACK L, right = BACK R, small wobble = BACK', () => {
  assert.equal(backZoneForSlide(0), 'BACK');
  assert.equal(backZoneForSlide(-20), 'BACK');
  assert.equal(backZoneForSlide(20), 'BACK');
  assert.equal(backZoneForSlide(-40), 'BACK L');
  assert.equal(backZoneForSlide(40), 'BACK R');
  assert.equal(backZoneForSlide(-500), 'BACK L');
  assert.equal(backZoneForSlide(-36, 36), 'BACK L');
});
