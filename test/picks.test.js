import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { extractJson, validatePlan, evaluatePlan, buildPacket, buildPrompt, sessionNote } from '../src/services/picks.js';
import { createAnthropicClient, estimateCostUsd } from '../src/providers/anthropic.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { seedUniverse } from '../src/services/universe.js';
import { createSampleProvider } from '../src/providers/sample.js';

const COSTS = { commissionFixed: '0', commissionPct: '0', commissionMin: '0', spreadBps: '0', slippageBps: '0', stampDutyPct: '1' };
const inst = { id: 'XDUB:AAA', ticker: 'AAA', name: 'Alpha plc', currency: 'EUR', stamp_duty: 1, watch: 1, grp: 'euronext-dublin' };
const inst2 = { id: 'XDUB:BBB', ticker: 'BBB', name: 'Beta plc', currency: 'EUR', stamp_duty: 1, watch: 1, grp: 'euronext-dublin' };
const packet = { stocks: [
  { ticker: 'AAA', currency: 'EUR', lastPrice: 10, priceTime: '2026-12-11T16:30:00Z', priceStatus: 'eod', priceUsable: true, indicators: { atr14: 0.3 } },
  { ticker: 'BBB', currency: 'EUR', lastPrice: 5, priceTime: '2026-12-11T16:30:00Z', priceStatus: 'eod', priceUsable: true, indicators: { atr14: 0.1 } },
] };
const research = { searchResults: [{ url: 'https://www.rte.ie/news/business/2026/1211/alpha-results/' }], citations: [] };
const goodBuy = { ticker: 'AAA', action: 'buy', conviction: 'medium', thesis: 'Results beat.', entry: { type: 'limit', low: 9.8, high: 10.1 }, stop: 9.4, targets: [{ price: 11.5, sellPct: 50 }, { price: 12, sellPct: 50 }],
  newsDrivers: [{ headline: 'Alpha results', url: 'https://rte.ie/news/business/2026/1211/alpha-results', publisher: 'RTÉ', impact: 'positive' }, { headline: 'Made up', url: 'https://fake.example/x', publisher: 'X' }] };

test('extractJson reads a fenced block, the last one wins, and falls back to braces', () => {
  assert.deepEqual(extractJson('Here:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n```\nfix:\n```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(extractJson('text {"b":2} end'), { b: 2 });
  assert.throws(() => extractJson('no json here'), /Could not read/);
});

test('valid buy plan: sized, costed, and only verified links kept', () => {
  const r = validatePlan({ plan: { picks: [goodBuy] }, packet, research, instruments: [inst, inst2], costs: COSTS, tradeSizeEur: 1000 });
  const a = r.picks.find((p) => p.ticker === 'AAA');
  assert.equal(a.action, 'buy');
  assert.equal(a.plan.sizing.qty, 99); // floor(1000 / 10.1)
  assert.equal(a.plan.entry.high, 10.1);
  assert.equal(a.newsDrivers.length, 1);
  assert.equal(r.removedLinks, 1);
  assert.ok(Number(a.plan.riskEur) < 0);
  assert.ok(Number(a.plan.targets[0].plEur) > 0);
  // BBB was not covered by the model: still listed, as watch
  const b = r.picks.find((p) => p.ticker === 'BBB');
  assert.equal(b.action, 'watch');
  assert.match(b.checks[0], /Not covered/);
  assert.equal(r.buyCount, 1);
});

test('buy plans that do not fit the price data are downgraded to watch', () => {
  const cases = [
    [{ entry: { low: 11, high: 11.2 } }, /more than 4% away/],
    [{ stop: 10 }, /not below the entry low/],
    [{ stop: 7 }, /more than 15% below/],
    [{ targets: [{ price: 10, sellPct: 100 }] }, /not above the entry high/],
    [{ entry: null }, /Entry range is missing/],
    [{ targets: [] }, /No profit-taking target/],
    [{ targets: [{ price: 10.6, sellPct: 100 }] }, /below the 1 minimum/],
  ];
  for (const [patch, re] of cases) {
    const r = validatePlan({ plan: { picks: [{ ...goodBuy, ...patch }] }, packet, research, instruments: [inst, inst2], costs: COSTS });
    const a = r.picks.find((p) => p.ticker === 'AAA');
    assert.equal(a.action, 'watch', JSON.stringify(patch));
    assert.equal(a.downgraded, true);
    assert.ok(a.checks.some((c) => re.test(c)), `${re} in ${a.checks}`);
  }
});

test('stale price blocks a buy; unknown tickers are ignored; sell % rescaled', () => {
  const stale = { stocks: [{ ...packet.stocks[0], priceUsable: false, priceStatus: 'stale' }] };
  const r = validatePlan({ plan: { picks: [goodBuy, { ticker: 'ZZZ', action: 'buy' }] }, packet: stale, research, instruments: [inst], costs: COSTS });
  assert.equal(r.picks.length, 1);
  assert.equal(r.picks[0].action, 'watch');
  assert.ok(r.picks[0].checks.some((c) => /not current/.test(c)));
  const r2 = validatePlan({ plan: { picks: [{ ...goodBuy, targets: [{ price: 11.5, sellPct: 30 }, { price: 12, sellPct: 30 }] }] }, packet, research, instruments: [inst, inst2], costs: COSTS });
  assert.deepEqual(r2.picks[0].plan.targets.map((t) => t.sellPct), [50, 50]);
});

test('evaluatePlan scores outcomes from later daily bars (stop assumed first on ambiguous days)', () => {
  const plan = { entry: { type: 'limit', low: 9.8, high: 10.1 }, stop: 9.4, targets: [{ price: 11.5 }] };
  assert.equal(evaluatePlan(plan, [{ date: '2026-12-11', low: 9, high: 12, close: 10 }], '2026-12-11').status, 'pending');
  assert.equal(evaluatePlan(plan, [{ date: '2026-12-14', low: 10.3, high: 10.8, close: 10.5 }], '2026-12-11').status, 'not-entered');
  assert.equal(evaluatePlan(plan, [{ date: '2026-12-14', low: 9.9, high: 10.4, close: 10 }, { date: '2026-12-15', low: 10, high: 11.6, close: 11.4 }], '2026-12-11').status, 'target1');
  assert.equal(evaluatePlan(plan, [{ date: '2026-12-14', low: 9.9, high: 10.4, close: 10 }, { date: '2026-12-15', low: 9.3, high: 11.6, close: 10 }], '2026-12-11').status, 'stopped');
  assert.equal(evaluatePlan(plan, [{ date: '2026-12-14', low: 9.9, high: 10.4, close: 10 }, { date: '2026-12-15', low: 9.9, high: 10.5, close: 10.2 }], '2026-12-11').status, 'open');
});

test('Claude client: continues after pause_turn, sums usage, collects sources, never leaks the key', async () => {
  const calls = [];
  const replies = [
    { stop_reason: 'pause_turn', usage: { input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: 2 } },
      content: [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'AIB news' } }, { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: 'https://a.ie/1', title: 'A', page_age: 'Dec 12, 2026' }] }] },
    { stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 500, server_tool_use: { web_search_requests: 1 } },
      content: [{ type: 'text', text: '```json\n{"picks":[]}\n```', citations: [{ type: 'web_search_result_location', url: 'https://b.ie/2', title: 'B', cited_text: 'x' }] }] },
  ];
  const fetchImpl = async (url, opts) => { calls.push(JSON.parse(opts.body)); assert.equal(opts.headers['x-api-key'], 'sk-test'); const body = replies.shift(); return { ok: true, status: 200, json: async () => body }; };
  const c = createAnthropicClient({ apiKey: 'sk-test', fetchImpl, maxSearches: 5 });
  const r = await c.research({ system: 's', prompt: 'p' });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].messages.length, 2); // paused assistant turn sent back
  assert.equal(calls[0].tools[0].type, 'web_search_20250305');
  assert.equal(calls[0].tools[0].max_uses, 5);
  assert.deepEqual(r.usage, { input_tokens: 3000, output_tokens: 600, web_search_requests: 3 });
  assert.equal(r.searchResults[0].url, 'https://a.ie/1');
  assert.equal(r.citations[0].url, 'https://b.ie/2');
  assert.deepEqual(r.queries, ['AIB news']);
  assert.deepEqual(extractJson(r.finalText), { picks: [] });
  assert.equal(estimateCostUsd('claude-sonnet-5-5', r.usage), 0.042); // 0.006 + 0.006 + 0.03

  const bad = createAnthropicClient({ apiKey: 'sk-test', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key sk-test' } }) }) });
  await assert.rejects(bad.research({ system: 's', prompt: 'p' }), (e) => e.code === 'unauthorized' && !e.message.includes('sk-test'));
});

test('prompt and packet carry only app prices; session note before the open', () => {
  const now = new Date('2026-12-14T07:00:00Z'); // Monday before the open
  const pk = buildPacket({ rows: [{ inst, bars: [], quoteInfo: { quote: { price: 10, asOf: '2026-12-11T16:30:00Z' }, freshness: { status: 'eod', usable: true } } }], now });
  assert.equal(pk.lastCompletedSession, '2026-12-11');
  assert.match(buildPrompt(pk), /most recent completed Euronext Dublin session is 2026-12-11/);
  assert.match(sessionNote(now), /Before the open/);
  assert.equal(sessionNote(new Date('2026-12-14T19:00:00Z')), null);
});

test('API: refresh runs in the background with sample prices and a fake Claude, then serves validated ideas', async () => {
  const NOW = new Date('2026-12-14T19:00:00Z');
  const db = openDb(':memory:');
  seedUniverse(db, fileURLToPath(new URL('../config/universe.json', import.meta.url)));
  let seenPrompt = '';
  const ai = { model: 'fake-model', maxSearches: 3, research: async ({ prompt }) => {
    seenPrompt = prompt;
    const stocks = JSON.parse(prompt.slice(prompt.indexOf('['), prompt.lastIndexOf(']') + 1));
    const s = stocks[0]; const p = s.lastPrice;
    const plan = { marketContext: { summary: 'Quiet day.', sources: [{ title: 'ISEQ', url: 'https://www.irishtimes.com/business/iseq', publisher: 'Irish Times' }] },
      picks: [{ ticker: s.ticker, action: 'buy', conviction: 'low', thesis: 't', entry: { type: 'limit', low: +(p * 0.99).toFixed(3), high: p }, stop: +(p * 0.95).toFixed(3), targets: [{ price: +(p * 1.12).toFixed(3), sellPct: 100 }], newsDrivers: [], exitRules: ['Time stop 5 sessions'], risks: [] }], noBuyReason: null };
    return { finalText: '```json\n' + JSON.stringify(plan) + '\n```', fullText: '', searchResults: [{ url: 'https://irishtimes.com/business/iseq/' }], searchErrors: [], citations: [], queries: ['ISEQ news'], usage: { input_tokens: 10, output_tokens: 10, web_search_requests: 1 }, stopReason: 'end_turn', costUsd: 0.01 };
  } };
  const app = createApp({ db, provider: createSampleProvider({ now: () => NOW }), now: () => NOW, ai });
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const st = await (await fetch(`${base}/api/picks`)).json();
    assert.equal(st.enabled, true);
    assert.equal(st.latest, null);
    const start = await fetch(`${base}/api/picks/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tradeSizeEur: 2000 }) });
    assert.equal(start.status, 202);
    const { id } = await start.json();
    let run;
    for (let i = 0; i < 50; i++) { run = await (await fetch(`${base}/api/picks/runs/${id}`)).json(); if (run.status !== 'running') break; await new Promise((r) => setTimeout(r, 50)); }
    assert.equal(run.status, 'done', run.error);
    assert.equal(run.result.buyCount, 1);
    assert.equal(run.result.picks.length, 12);
    assert.equal(run.result.marketContext.sources.length, 1);
    assert.equal(run.tradeSizeEur, '2000');
    assert.match(seenPrompt, /lastPrice/);
    const hist = await (await fetch(`${base}/api/picks/history`)).json();
    assert.equal(hist[0].buys[0].outcome.status, 'pending');
  } finally { srv.close(); }
});

test('API: refresh without an API key returns a clear 503', async () => {
  const db = openDb(':memory:');
  const app = createApp({ db, provider: createSampleProvider() });
  const srv = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/picks/refresh`, { method: 'POST' });
    assert.equal(r.status, 503);
    assert.match((await r.json()).error, /ANTHROPIC_API_KEY/);
  } finally { srv.close(); }
});
