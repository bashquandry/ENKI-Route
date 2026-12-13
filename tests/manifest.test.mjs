// Manifest import (paste, .txt or .csv): addresses only, one row per package.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseManifest } from '../address-utils.js';

test('plain text: one address per line, written normally; units split out; no car zones', () => {
  const { items, skipped } = parseManifest('8183 E Florentine Rd Apt B\n1. 7191 E Rogue Ln\n- 100 Front St\n\n3264 N Glassford Hill Rd, Ste B, Prescott Valley, AZ');
  assert.deepEqual(items.map((i) => [i.rawAddress, i.unit, i.zone]), [
    ['8183 E Florentine Rd', 'Apt B', ''],
    ['7191 E Rogue Ln', '', ''],
    ['100 Front St', '', ''], // "Front" is a street name here, not a car zone
    ['3264 N Glassford Hill Rd, Prescott Valley, AZ', 'Ste B', '']
  ]);
  assert.deepEqual(skipped, []);
});

test('CSV with header address,unit,city,state,zip: only address required; city/state/zip ignored', () => {
  const csv = 'address,unit,city,state,zip\n8183 E Florentine Rd,Apt B,Prescott Valley,AZ,86314\n7191 E Rogue Ln,,Prescott Valley,AZ,86314\n"3264 N Glassford Hill Rd, Ste C",,,,\n';
  const { items } = parseManifest(csv);
  assert.deepEqual(items.map((i) => [i.rawAddress, i.unit]), [
    ['8183 E Florentine Rd', 'Apt B'],
    ['7191 E Rogue Ln', ''],
    ['3264 N Glassford Hill Rd', 'Ste C'] // no unit column value: the unit split runs on the address
  ]);
});

test('CSV columns can be in any order; only an address column is needed', () => {
  assert.deepEqual(parseManifest('Zip,Address\n86314,8183 E Florentine Rd').items.map((i) => i.rawAddress), ['8183 E Florentine Rd']);
  assert.deepEqual(parseManifest('address\n8183 E Florentine Rd\n7191 E Rogue Ln').items.length, 2);
});

test('repeated rows stay separate (each row is a package); lines without a house number are skipped', () => {
  const { items, skipped } = parseManifest('8183 E Florentine Rd\n8183 E Florentine Rd\nPO Box 45\nCall customer first');
  assert.equal(items.length, 2);
  assert.deepEqual(skipped, ['PO Box 45', 'Call customer first']);
});

test('a skipped CSV row is shown by its address, not its empty columns', () => {
  assert.deepEqual(parseManifest('address,unit,city\nCall first,,\n8183 E Florentine Rd,,').skipped, ['Call first']);
});

test('Windows line endings and a byte-order mark are handled', () => {
  assert.equal(parseManifest('﻿address,unit\r\n8183 E Florentine Rd,Apt B\r\n').items[0].unit, 'Apt B');
});
