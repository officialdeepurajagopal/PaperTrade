import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMarketData } from './services/marketData.js';
import { buildScenario, buildDashboardRow, publicInstrument } from './services/analysis.js';
import { createPaper, PaperError } from './services/paper.js';
import { listInstruments, getInstrument, addInstrument, compareWithProvider, GROUPS } from './services/universe.js';
import { calculate, CalcError } from './lib/costs.js';
import { isMarketOpen, lastCompletedSession } from './lib/freshness.js';
import { createPicksRunner } from './services/picksRunner.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function createApp({ db, provider, fx = null, now = () => new Date(), dailyBudget = Infinity, newsEnabled = true, liveQuotes = true, ai = null, picksTradeSizeEur = 1000 }) {
  const md = createMarketData({ db, provider, fx, now, dailyBudget, liveQuotes });
  const paper = createPaper({ db, getInstrument: (id) => getInstrument(db, id) });
  const picks = createPicksRunner({ db, md, ai, listInstruments: () => listInstruments(db), getCosts: () => paper.settings().costs, now, defaultTradeSizeEur: picksTradeSizeEur });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    next();
  });
  app.use(express.static(path.join(here, '..', 'public')));

  const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => {
    const user = e instanceof CalcError || e instanceof PaperError;
    if (!user) console.error(e);
    res.status(user ? 400 : e.code === 'not_configured' ? 503 : 500).json({ error: user || e.code ? e.message : 'Internal error', code: e.code || null });
  });
  const inst404 = (id, res) => { const i = getInstrument(db, id); if (!i) res.status(404).json({ error: `Unknown instrument ${id}` }); return i; };

  async function stockBundle(inst, { withNews = true, qty = null } = {}) {
    let histRes = null; let histError = null;
    try { histRes = await md.history(inst); } catch (e) { histError = e.message; }
    const quoteInfo = await md.quote(inst, { hist: histRes });
    if (histError) quoteInfo.warnings.push(`History unavailable: ${histError}`);
    if (histRes?.warning) quoteInfo.warnings.push(histRes.warning);
    let newsRes = null; let newsError = null;
    if (withNews && newsEnabled) { try { newsRes = await md.news(inst); } catch (e) { newsError = e.message; } }
    else if (!newsEnabled) newsError = 'News disabled (NEWS_ENABLED=false) to save API calls.';
    const fxRate = await md.fxToEur(inst.currency);
    const costs = paper.settings().costs;
    const scenario = buildScenario({ instrument: inst, bars: histRes?.data, quoteInfo, costs, fx: fxRate, qty, now: now() });
    return buildDashboardRow({ instrument: inst, quoteInfo, histRes, newsRes, newsError, scenario, provider, now: now() });
  }

  app.get('/api/meta', (req, res) => {
    res.json({
      provider: { id: provider.id, label: provider.label, sample: !!provider.sample, priceKind: provider.priceKind, delayMinutes: provider.delayMinutes, source: provider.source },
      market: { name: 'Euronext Dublin', mic: 'XDUB', open: isMarketOpen(now()), lastCompletedSession: lastCompletedSession(now()), hours: 'Mon–Fri 08:00–16:30 Irish time (holidays not modelled)' },
      apiUsage: { today: md.usage(), dailyBudget: Number.isFinite(dailyBudget) ? dailyBudget : null },
      newsEnabled, liveQuotes, groups: GROUPS, serverTime: now().toISOString(),
      disclaimer: 'Research and simulation tool only. Not financial advice. No real orders are ever placed. Scenarios are hypothetical and may not be achievable.',
    });
  });

  app.get('/api/universe', (req, res) => res.json(listInstruments(db).map(publicInstrument)));

  app.post('/api/universe', wrap((req, res) => {
    try { const id = addInstrument(db, req.body || {}); res.status(201).json(publicInstrument(getInstrument(db, id))); }
    catch (e) { res.status(400).json({ error: e.message.includes('UNIQUE') ? 'That instrument already exists' : e.message }); }
  }));

  app.patch('/api/universe/:id', wrap((req, res) => {
    const i = inst404(req.params.id, res); if (!i) return;
    const { watch, stampDuty, isin, irUrl } = req.body || {};
    if (watch !== undefined) db.prepare('UPDATE instruments SET watch = ? WHERE id = ?').run(watch ? 1 : 0, i.id);
    if (stampDuty !== undefined) db.prepare('UPDATE instruments SET stamp_duty = ? WHERE id = ?').run(stampDuty ? 1 : 0, i.id);
    if (isin !== undefined) db.prepare('UPDATE instruments SET isin = ? WHERE id = ?').run(isin || null, i.id);
    if (irUrl !== undefined) db.prepare('UPDATE instruments SET ir_url = ? WHERE id = ?').run(/^https?:\/\//.test(irUrl) ? irUrl : null, i.id);
    res.json(publicInstrument(getInstrument(db, i.id)));
  }));

  app.post('/api/universe/check', wrap(async (req, res) => {
    const r = await md.exchangeSymbols();
    const result = compareWithProvider(listInstruments(db), r.data);
    for (const c of result.checked) {
      db.prepare('UPDATE instruments SET verification = ? WHERE id = ?').run(c.found ? `Found in ${provider.label} IR list (${r.fetchedAt.slice(0, 10)})` : `NOT found in ${provider.label} IR list (${r.fetchedAt.slice(0, 10)})`, c.id);
      if (c.found && c.providerIsin) db.prepare('UPDATE instruments SET isin = COALESCE(isin, ?) WHERE id = ?').run(c.providerIsin, c.id);
    }
    res.json({ ...result, fetchedAt: r.fetchedAt, warning: r.warning });
  }));

  app.get('/api/dashboard', wrap(async (req, res) => {
    const insts = listInstruments(db).filter((i) => i.watch);
    const rows = [];
    for (const inst of insts) rows.push(await stockBundle(inst, { withNews: req.query.news !== '0' }));
    rows.sort((a, b) => b.attention - a.attention || a.instrument.ticker.localeCompare(b.instrument.ticker));
    res.json({ generatedAt: now().toISOString(), rows, apiUsage: { today: md.usage(), dailyBudget: Number.isFinite(dailyBudget) ? dailyBudget : null } });
  }));

  app.get('/api/stocks/:id', wrap(async (req, res) => {
    const inst = inst404(req.params.id, res); if (!inst) return;
    const row = await stockBundle(inst, { qty: req.query.qty || null });
    let history = [];
    try { history = (await md.history(inst)).data.slice(-130).map((b) => ({ date: b.date, close: b.close })); } catch { /* reported in warnings */ }
    res.json({ ...row, history });
  }));

  app.post('/api/calc', wrap(async (req, res) => {
    const b = req.body || {};
    const inst = b.instrumentId ? getInstrument(db, b.instrumentId) : null;
    const currency = inst?.currency || b.currency || 'EUR';
    let current = null; let priceMeta = null;
    if (inst) {
      const qi = await md.quote(inst);
      priceMeta = { status: qi.freshness.status, label: qi.freshness.label, asOf: qi.quote?.asOf ?? null, message: qi.freshness.message, sample: !!qi.quote?.sample };
      if (qi.freshness.usable) current = String(qi.quote.price);
    }
    const fxRate = currency !== 'EUR' ? await md.fxToEur(currency) : null;
    const out = calculate({
      qty: b.qty, entryPrice: b.entryPrice, currentPrice: current, exitPrice: b.exitPrice || null, stopPrice: b.stopPrice || null,
      currency, fx: fxRate, costs: paper.settings().costs, stampDuty: inst ? !!inst.stamp_duty : b.stampDuty !== false, priceMeta,
    });
    if (priceMeta && !current) out.current.reason = `Latest price not usable: ${priceMeta.message}`;
    res.json(out);
  }));

  // ---- Paper trading ----
  async function priceMap() {
    const m = new Map();
    const ids = [...new Set(db.prepare("SELECT instrument_id FROM positions WHERE status = 'open'").all().map((r) => r.instrument_id))];
    for (const id of ids) {
      const inst = getInstrument(db, id); if (!inst) continue;
      const qi = await md.quote(inst);
      m.set(id, { price: qi.quote?.price ?? null, asOf: qi.quote?.asOf ?? null, freshness: qi.freshness, fx: await md.fxToEur(inst.currency) });
    }
    return m;
  }
  const fxFor = async (instrumentId) => { const i = getInstrument(db, instrumentId); return i ? md.fxToEur(i.currency) : null; };

  app.get('/api/paper', wrap(async (req, res) => res.json(paper.summary(await priceMap()))));
  app.get('/api/paper/activity', wrap((req, res) => res.json(paper.activity())));
  app.put('/api/paper/settings', wrap((req, res) => res.json(paper.updateSettings(req.body || {}))));
  app.post('/api/paper/positions', wrap(async (req, res) => {
    const b = req.body || {};
    res.status(201).json(paper.open({ ...b, fx: await fxFor(b.instrumentId) }));
  }));
  app.patch('/api/paper/positions/:id', wrap((req, res) => res.json(paper.edit(req.params.id, req.body || {}))));
  app.post('/api/paper/positions/:id/close', wrap((req, res) => res.json(paper.close(req.params.id, req.body || {}))));
  app.delete('/api/paper/positions/:id', wrap((req, res) => res.json(paper.remove(req.params.id))));

  // ---- AI next-session trade ideas ----
  app.get('/api/picks', wrap((req, res) => {
    res.json({
      enabled: !!ai, model: ai?.model ?? null, maxSearches: ai?.maxSearches ?? null, defaultTradeSizeEur: picksTradeSizeEur,
      running: picks.isRunning(), latest: picks.latest(), lastAttempt: picks.lastAttempt(),
      market: { open: isMarketOpen(now()), lastCompletedSession: lastCompletedSession(now()) },
    });
  }));
  app.post('/api/picks/refresh', wrap((req, res) => res.status(202).json(picks.start({ tradeSizeEur: req.body?.tradeSizeEur }))));
  app.get('/api/picks/runs/:id', wrap((req, res) => { const r = picks.get(req.params.id); if (!r) return res.status(404).json({ error: 'Run not found' }); res.json(r); }));
  app.get('/api/picks/history', wrap(async (req, res) => res.json(await picks.history())));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  return app;
}
