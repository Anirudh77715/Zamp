// Unit tests for the deterministic helpers: money, dates and normalization.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMoneyCents,
  parseDate,
  normalizeVendorName,
  normalizeInvoiceNumber,
  normalizePo,
  normalizeAddress,
  levenshtein,
  fmtMoney,
} from '../src/util.js';

test('money is parsed to integer cents, never guessed', () => {
  assert.equal(parseMoneyCents('$3,393.70'), 339370);
  assert.equal(parseMoneyCents('USD 1,392.40'), 139240);
  assert.equal(parseMoneyCents('(12.50)'), -1250);
  assert.equal(parseMoneyCents('0.00'), 0);
  // Malformed values return null rather than a best guess.
  assert.equal(parseMoneyCents('1,23'), null);
  assert.equal(parseMoneyCents('abc'), null);
  assert.equal(parseMoneyCents(''), null);
  assert.equal(parseMoneyCents(null), null);
});

test('money formatting', () => {
  assert.equal(fmtMoney(339370), '$3,393.70');
  assert.equal(fmtMoney(-1250), '-$12.50');
  assert.equal(fmtMoney(null), '—');
});

test('dates: supported formats parse, impossible dates are rejected', () => {
  assert.deepEqual(parseDate('11/21/2026'), { iso: '2026-11-21', format: 'MM/DD/YYYY (US)' });
  assert.equal(parseDate('2026-11-21').iso, '2026-11-21');
  assert.equal(parseDate('Nov 21, 2026').iso, '2026-11-21');
  assert.equal(parseDate('02/30/2026'), null);
  assert.equal(parseDate('13/01/2026'), null);
  assert.equal(parseDate('next Tuesday'), null);
});

test('vendor names normalize across punctuation, "&" and corporate suffixes', () => {
  const a = normalizeVendorName('Bayou Crossdock & Cartage LLC');
  const b = normalizeVendorName('BAYOU CROSSDOCK AND CARTAGE, L.L.C.');
  assert.equal(a, 'bayou crossdock and cartage');
  assert.equal(a, b);
  assert.notEqual(normalizeVendorName('Harborview Drayage Inc.'), normalizeVendorName('Harbor View Logistics'));
});

test('invoice and PO numbers compare on letters and digits only', () => {
  assert.equal(normalizeInvoiceNumber('plt-58213'), 'PLT58213');
  assert.equal(normalizeInvoiceNumber('PLT 58213'), normalizeInvoiceNumber('PLT-58213'));
  assert.equal(normalizePo('PO-2026-04817'), 'PO202604817');
  assert.equal(normalizeInvoiceNumber(''), '');
});

test('addresses normalize common abbreviations', () => {
  assert.equal(normalizeAddress('P.O. Box 4417, Amarillo, TX 79105'), normalizeAddress('PO Box 4417 Amarillo TX 79105'));
  assert.equal(normalizeAddress('310 Levee Industrial Drive'), normalizeAddress('310 Levee Industrial Dr.'));
});

test('levenshtein distance', () => {
  assert.equal(levenshtein('PO202604851', 'PO202604851'), 0);
  assert.equal(levenshtein('PO20260485', 'PO202604851'), 1);
  assert.equal(levenshtein('kitten', 'sitting'), 3);
});
