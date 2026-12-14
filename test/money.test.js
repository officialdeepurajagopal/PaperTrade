import test from 'node:test';
import assert from 'node:assert/strict';
import { dec, add, sub, mul, div, round, toStr, pct, tryDec } from '../src/lib/money.js';

test('decimal parsing is exact (no floating point drift)', () => {
  assert.equal(toStr(add('0.1', '0.2')), '0.30');
  assert.equal(toStr(add(0.1, 0.2)), '0.30');
  assert.equal(toStr(mul('19.99', '3')), '59.97');
  assert.equal(toStr(sub('10', '0.01')), '9.99');
});

test('parsing handles commas, signs, and rejects junk', () => {
  assert.equal(toStr(dec('1,234.5')), '1234.50');
  assert.equal(toStr(dec('-0.75')), '-0.75');
  assert.equal(tryDec('abc'), null);
  assert.equal(tryDec(''), null);
  assert.equal(tryDec('1.2.3'), null);
  assert.equal(tryDec(NaN), null);
  assert.throws(() => dec(undefined));
});

test('rounding is half away from zero at cent precision', () => {
  assert.equal(toStr(round('2.345', 2), 2), '2.35');
  assert.equal(toStr(round('-2.345', 2), 2), '-2.35');
  assert.equal(toStr(round('2.344', 2), 2), '2.34');
});

test('division and percentages', () => {
  assert.equal(toStr(div('1', '3'), 6), '0.333333');
  assert.equal(toStr(pct('25', '200'), 2), '12.50');
  assert.equal(pct('1', '0'), null);
  assert.throws(() => div('1', '0'));
});

test('small prices with many decimals are preserved', () => {
  assert.equal(toStr(dec('0.00345')), '0.00345');
  assert.equal(toStr(mul('0.00345', '100000'), 2), '345.00');
});
