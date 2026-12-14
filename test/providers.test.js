import test from 'node:test';
import assert from 'node:assert/strict';
import { createEodhdProvider, parseRealtime, parseNews, parseEod } from '../src/providers/eodhd.js';
import { createMarketData } from '../src/services/marketData.js';
import { openDb } from '../src/db.js';
import { addInstrument, getInstrument, compareWithProvider } from '../src/services/universe.js';

const jsonRes = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('EODHD real-time parsing maps "NA" to null and converts unix timestamps', () => {
  const q = parseRealtime({ code: 'A5G.IR', timestamp: 1765450200, close: 6.5, previousClose: 'NA', change: 'NA', change_p: 'NA', volume: 'NA', open: 6.4, high: 6.6, low: 6.3 }, { delayMinutes: 20, source: {} });
  assert.equal(q.price, 6.5);
  assert.equal(q.prevClose, null);
  assert.equal(q.volume, null);
  assert.equal(q.kind, 'delayed');
  assert.equal(q.asOf, new Date(1765450200 * 1000).toISOString());
  const na = parseRealtime({ code: 'X.IR', timestamp: 'NA', close: 'NA' }, { delayMinutes: 20, source: {} });
  assert.equal(na.price, null);
  assert.equal(na.asOf, null);
});

test('EODHD EOD parsing drops invalid bars and sorts by date', () => {
  const rows = parseEod([{ date: '2026-12-02', close: 2 }, { date: '2026-12-01', close: 1 }, { date: '2026-12-03', close: 0 }, { date: null, close: 4 }]);
  assert.deepEqual(rows.map((r) => r.date), ['2026-12-01', '2026-12-02']);
});

test('EODHD news parsing derives publisher from the link and keeps traceable fields', () => {
  const n = parseNews([{ date: '2026-12-10T08:00:00+00:00', title: 'AIB trading update', link: 'https://www.example-news.ie/a/1', content: 'Body text', symbols: ['A5G.IR'], sentiment: { polarity: 0.4 } }, { title: 'no link' }]);
  assert.equal(n.length, 1);
  assert.equal(n[0].publisher, 'example-news.ie');
  assert.equal(n[0].publishedAt, '2026-12-10T08:00:00.000Z');
  assert.equal(n[0].via, 'EODHD news API');
});

test('EODHD provider: API key is sent but never leaks into error messages', async () => {
  const seen = [];
  const p = createEodhdProvider({ apiKey: 'SECRET123', fetchImpl: async (url) => { seen.push(url); return jsonRes({}, 429); } });
  await assert.rejects(p.getQuote('A5G.IR'), (e) => e.code === 'rate_limited' && !e.message.includes('SECRET123'));
  assert.match(seen[0], /api_token=SECRET123/);
  const net = createEodhdProvider({ apiKey: 'SECRET123', fetchImpl: async () => { throw new Error('boom https://eodhd.com?api_token=SECRET123'); } });
  await assert.rejects(net.getQuote('A5G.IR'), (e) => e.code === 'network' && !e.message.includes('SECRET123'));
});

test('EODHD provider maps 402 to a quota/plan error', async () => {
  const p = createEodhdProvider({ apiKey: 'k', fetchImpl: async () => jsonRes({}, 402) });
  await assert.rejects(p.getNews('A5G.IR'), (e) => e.code === 'quota');
});

function mdWith(provider, now) {
  const db = openDb(':memory:');
  addInstrument(db, { ticker: 'AAA', name: 'Alpha plc', providerSymbol: 'AAA.IR' });
  const inst = getInstrument(db, 'XDUB:AAA');
  let t = now;
  const md = createMarketData({ db, provider, now: () => t, dailyBudget: 3 });
  return { md, inst, setNow: (d) => { t = d; } };
}

test('outage: cached quote is served with a warning and its own (old) timestamp makes it stale', async () => {
  let fail = false;
  const provider = {
    id: 'fake', label: 'Fake', sample: false, source: { name: 'Fake' }, callCost: { quote: 1, history: 1 },
    getQuote: async () => { if (fail) throw Object.assign(new Error('Provider down'), { code: 'http' }); return { price: 5, asOf: '2026-12-09T10:50:00Z', kind: 'delayed', delayMinutes: 20 }; },
    getHistory: async () => { throw new Error('no history'); },
  };
  const { md, inst, setNow } = mdWith(provider, new Date('2026-12-09T11:00:00Z'));
  const a = await md.quote(inst);
  assert.equal(a.freshness.usable, true);
  fail = true;
  setNow(new Date('2026-12-09T14:00:00Z'));
  const b = await md.quote(inst);
  assert.ok(b.warnings.some((w) => /Provider down/.test(w)));
  assert.equal(b.freshness.status, 'stale');
  assert.equal(b.freshness.usable, false);
});

test('local daily budget stops calls and falls back to cache or a clear error', async () => {
  let calls = 0;
  const provider = { id: 'fake2', label: 'Fake', sample: false, source: {}, callCost: { quote: 2, history: 2 },
    getQuote: async () => { calls++; return { price: 1, asOf: '2026-12-09T10:59:00Z', kind: 'delayed' }; },
    getHistory: async () => { calls++; return []; } };
  const { md, inst } = mdWith(provider, new Date('2026-12-09T11:00:00Z'));
  await md.quote(inst); // spends 2 of 3
  const r = await md.history(inst).catch((e) => e);
  assert.equal(r.code, 'budget');
  assert.equal(calls, 1);
});

test('universe comparison flags missing tickers and lists other common stocks without adding them', () => {
  const insts = [{ id: 'XDUB:A5G', grp: 'euronext-dublin', ticker: 'A5G', name: 'AIB', provider_symbol: 'A5G.IR' }, { id: 'XDUB:ZZZ', grp: 'euronext-dublin', ticker: 'ZZZ', name: 'Gone', provider_symbol: 'ZZZ.IR' }];
  const rows = [{ code: 'A5G', name: 'AIB Group PLC', type: 'Common Stock', currency: 'EUR' }, { code: 'C5H', name: 'Cairn', type: 'Common Stock', currency: 'EUR' }, { code: '0P0001', name: 'Fund', type: 'FUND', currency: 'NOK' }];
  const r = compareWithProvider(insts, rows);
  assert.deepEqual(r.checked.map((c) => c.found), [true, false]);
  assert.deepEqual(r.candidates.map((c) => c.code), ['C5H']);
});
