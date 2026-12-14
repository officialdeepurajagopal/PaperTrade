import test from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { buildScenario, indicators, dataQuality } from '../src/services/analysis.js';
import { classifyQuote } from '../src/lib/freshness.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { seedUniverse } from '../src/services/universe.js';
import { createSampleProvider } from '../src/providers/sample.js';
import { createNoneProvider } from '../src/services/marketData.js';

const NOW = new Date('2026-12-11T18:00:00Z'); // Friday after close
const inst = { id: 'XDUB:T', ticker: 'T', currency: 'EUR', stamp_duty: 1 };
const COSTS = { commissionFixed: '0', commissionPct: '0', commissionMin: '0', spreadBps: '0', slippageBps: '0', stampDutyPct: '1' };

function bars(n, { endDate = '2026-12-11', start = 10, step = 0.02 } = {}) {
  const out = []; const d = new Date(`${endDate}T12:00:00Z`);
  const dates = [];
  while (dates.length < n) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) dates.unshift(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1); }
  dates.forEach((date, k) => { const c = start + k * step; out.push({ date, open: c, high: c + 0.1, low: c - 0.1, close: +c.toFixed(4), volume: 100000 }); });
  return out;
}
const qi = (price, asOf, kind = 'eod') => { const quote = { price, asOf, kind }; return { quote, freshness: classifyQuote(quote, NOW) }; };

test('no setup when history is too short', () => {
  const b = bars(30);
  const r = buildScenario({ instrument: inst, bars: b, quoteInfo: qi(b.at(-1).close, '2026-12-11T16:30:00Z'), costs: COSTS, now: NOW });
  assert.equal(r.setup, null);
  assert.equal(r.label, 'No setup');
  assert.ok(r.reasons.some((x) => /Not enough price history/.test(x)));
});

test('no setup when the price is stale', () => {
  const b = bars(120, { endDate: '2026-12-01' });
  const r = buildScenario({ instrument: inst, bars: b, quoteInfo: qi(b.at(-1).close, '2026-12-01T16:30:00Z'), costs: COSTS, now: NOW });
  assert.equal(r.setup, null);
  assert.ok(r.reasons.some((x) => /not usable/.test(x)));
  assert.ok(r.reasons.some((x) => /too old/.test(x)));
});

test('no setup when the price is missing', () => {
  const r = buildScenario({ instrument: inst, bars: bars(120), quoteInfo: qi(null, null), costs: COSTS, now: NOW });
  assert.equal(r.setup, null);
});

test('steady uptrend near its high yields a breakout-watch scenario with consistent levels', () => {
  const b = bars(120);
  const r = buildScenario({ instrument: inst, bars: b, quoteInfo: qi(b.at(-1).close, '2026-12-11T16:30:00Z'), costs: COSTS, now: NOW });
  assert.ok(r.setup, JSON.stringify(r.reasons));
  const s = r.setup;
  assert.ok(s.stop < s.entry && s.entry < s.target);
  assert.ok(Math.abs((s.target - s.entry) - 2 * (s.entry - s.stop)) < 1e-3);
  assert.equal(r.hypothetical, true);
  assert.ok(s.reasoning.length === 3);
  assert.ok(Number(s.illustration.riskEur) < 0 && Number(s.illustration.rewardEur) > 0);
  assert.equal(r.dataAsOf.history, '2026-12-11');
  assert.match(r.disclaimer, /not a prediction/);
});

test('indicators require minimum history', () => {
  assert.equal(indicators(bars(59)), null);
  const ind = indicators(bars(80));
  assert.ok(ind.sma20 > ind.sma50);
});

test('data quality is penalised for sample and stale data', () => {
  const fr = classifyQuote({ price: 1, asOf: '2026-12-01T16:30:00Z', kind: 'eod' }, NOW);
  const q = dataQuality({ fr, bars: [], newsRes: null, newsError: 'x', news: [], provider: { id: 'sample', sample: true }, q: null, now: NOW });
  assert.equal(q.score, 0);
  assert.equal(q.level, 'Low');
  assert.match(q.note, /says nothing about whether the price will rise/);
});

async function withServer(provider, fn) {
  const db = openDb(':memory:');
  seedUniverse(db, fileURLToPath(new URL('../config/universe.json', import.meta.url)));
  const app = createApp({ db, provider, now: () => NOW });
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  try { await fn(base); } finally { srv.close(); }
}

test('API with sample provider: dashboard labels data as sample EOD, never live', async () => {
  await withServer(createSampleProvider({ now: () => NOW }), async (base) => {
    const d = await (await fetch(`${base}/api/dashboard?news=0`)).json();
    assert.equal(d.rows.length, 12);
    for (const r of d.rows) {
      assert.equal(r.quote.sample, true);
      assert.equal(r.freshness.status, 'eod');
      assert.doesNotMatch(r.freshness.label, /live|real-time/i);
      assert.ok(r.why.length >= 1);
      assert.ok(r.scenario.setup === null ? r.scenario.reasons.length > 0 : r.scenario.hypothetical);
    }
  });
});

test('API with no provider: prices shown as missing, not invented; paper trading still works', async () => {
  await withServer(createNoneProvider(), async (base) => {
    const d = await (await fetch(`${base}/api/dashboard`)).json();
    for (const r of d.rows) {
      assert.equal(r.freshness.status, 'missing');
      assert.equal(r.freshness.usable, false);
      assert.equal(r.scenario.setup, null);
    }
    const calc = await (await fetch(`${base}/api/calc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instrumentId: 'XDUB:A5G', qty: 10, entryPrice: '6.5' }) })).json();
    assert.equal(calc.current.available, false);
    const open = await fetch(`${base}/api/paper/positions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instrumentId: 'XDUB:A5G', qty: 10, entryPrice: '6.5' }) });
    assert.equal(open.status, 201);
    const s = await (await fetch(`${base}/api/paper`)).json();
    assert.equal(s.unvaluedPositions, 1);
    assert.equal(s.open[0].valuation, null);
    const bad = await fetch(`${base}/api/paper/positions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instrumentId: 'XDUB:A5G', qty: -1, entryPrice: '6.5' }) });
    assert.equal(bad.status, 400);
  });
});

test('universe keeps Irish-listed and other-exchange groups separate', async () => {
  await withServer(createNoneProvider(), async (base) => {
    const add = await fetch(`${base}/api/universe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group: 'irish-other-exchange', ticker: 'XYZ', name: 'Irish Co on LSE', exchange: 'London Stock Exchange', mic: 'XLON', currency: 'GBX' }) });
    const created = await add.json();
    assert.equal(created.group, 'irish-other-exchange');
    assert.equal(created.exchange, 'London Stock Exchange');
    assert.equal(created.id, 'XLON:XYZ');
    const uni = await (await fetch(`${base}/api/universe`)).json();
    assert.ok(uni.filter((u) => u.group === 'euronext-dublin').every((u) => u.mic === 'XDUB'));
  });
});
