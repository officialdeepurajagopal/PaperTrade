import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyQuote, isMarketOpen, lastCompletedSession } from '../src/lib/freshness.js';

// Fixed clocks (Dublin is UTC+0 in winter).
const WED_1100 = new Date('2026-12-09T11:00:00Z'); // market open
const WED_1800 = new Date('2026-12-09T18:00:00Z'); // closed, after session
const SUN_1200 = new Date('2026-12-13T12:00:00Z'); // weekend

test('market session helpers', () => {
  assert.equal(isMarketOpen(WED_1100), true);
  assert.equal(isMarketOpen(WED_1800), false);
  assert.equal(isMarketOpen(SUN_1200), false);
  assert.equal(lastCompletedSession(WED_1100), '2026-12-08');
  assert.equal(lastCompletedSession(WED_1800), '2026-12-09');
  assert.equal(lastCompletedSession(SUN_1200), '2026-12-11');
});

test('missing price or timestamp is never usable', () => {
  assert.equal(classifyQuote(null, WED_1100).usable, false);
  assert.equal(classifyQuote({ price: null, asOf: WED_1100.toISOString() }, WED_1100).status, 'missing');
  assert.equal(classifyQuote({ price: 0, asOf: WED_1100.toISOString() }, WED_1100).status, 'missing');
  assert.equal(classifyQuote({ price: 5, asOf: null, kind: 'delayed' }, WED_1100).status, 'missing');
  assert.equal(classifyQuote({ price: 5, asOf: 'garbage', kind: 'delayed' }, WED_1100).status, 'missing');
});

test('delayed quote during session: fresh within delay + grace, stale after', () => {
  const ok = classifyQuote({ price: 5, asOf: new Date(WED_1100 - 25 * 60e3).toISOString(), kind: 'delayed', delayMinutes: 20 }, WED_1100);
  assert.equal(ok.status, 'delayed');
  assert.equal(ok.usable, true);
  assert.match(ok.label, /Delayed/);
  assert.doesNotMatch(ok.label, /live|real-time/i);
  const old = classifyQuote({ price: 5, asOf: new Date(WED_1100 - 120 * 60e3).toISOString(), kind: 'delayed', delayMinutes: 20 }, WED_1100);
  assert.equal(old.status, 'stale');
  assert.equal(old.usable, false);
});

test('delayed quote after close is fine only if from the latest session', () => {
  assert.equal(classifyQuote({ price: 5, asOf: '2026-12-09T16:29:00Z', kind: 'delayed', delayMinutes: 20 }, WED_1800).status, 'delayed');
  assert.equal(classifyQuote({ price: 5, asOf: '2026-12-08T16:29:00Z', kind: 'delayed', delayMinutes: 20 }, WED_1800).status, 'stale');
  // Weekend: Friday's last print is acceptable
  assert.equal(classifyQuote({ price: 5, asOf: '2026-12-11T16:29:00Z', kind: 'delayed', delayMinutes: 20 }, SUN_1200).usable, true);
});

test('EOD bars allow one trading day of publication lag, then go stale', () => {
  assert.equal(classifyQuote({ price: 5, asOf: '2026-12-11T16:30:00Z', kind: 'eod' }, SUN_1200).status, 'eod');
  assert.equal(classifyQuote({ price: 5, asOf: '2026-12-10T16:30:00Z', kind: 'eod' }, SUN_1200).status, 'eod');
  const s = classifyQuote({ price: 5, asOf: '2026-12-09T16:30:00Z', kind: 'eod' }, SUN_1200);
  assert.equal(s.status, 'stale');
  assert.equal(s.usable, false);
});

test('future timestamps are invalid', () => {
  assert.equal(classifyQuote({ price: 5, asOf: '2026-12-10T11:00:00Z', kind: 'delayed' }, WED_1100).status, 'invalid');
});

test('sample data is always labelled as sample', () => {
  const r = classifyQuote({ price: 5, asOf: '2026-12-11T16:30:00Z', kind: 'eod', sample: true }, SUN_1200);
  assert.match(r.message, /SAMPLE DATA/);
});
