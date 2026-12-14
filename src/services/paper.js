// Paper-trading bookkeeping. Hypothetical only: nothing here talks to a broker.
// Cash is always derived, never stored incrementally:
//   cash = starting cash − Σ entry cost (all positions) + Σ exit proceeds (closed positions)
// so edits and deletions can never leave the balance inconsistent.
import { tx, getSetting, setSetting } from '../db.js';
import { estimateBuy, estimateSell, normaliseCosts, DEFAULT_COSTS, CalcError, parseQty, parsePrice } from '../lib/costs.js';
import { dec, add, sub, mul, div, round, toStr, pct } from '../lib/money.js';

const money = (x) => toStr(round(x, 2), 2);
const nowIso = () => new Date().toISOString();

export class PaperError extends Error {}

export function createPaper({ db, getInstrument, clock = nowIso }) {
  const settings = () => ({
    startingCash: getSetting(db, 'paper.startingCash', '10000'),
    costs: normaliseCosts(getSetting(db, 'paper.costs', DEFAULT_COSTS)),
    allowNegativeCash: getSetting(db, 'paper.allowNegativeCash', false),
  });

  const log = (action, positionId, detail) =>
    db.prepare('INSERT INTO activity (at, action, position_id, detail) VALUES (?, ?, ?, ?)').run(clock(), action, positionId ?? null, JSON.stringify(detail));

  function cash() {
    const s = settings();
    const all = db.prepare('SELECT entry_cost_eur, exit_proceeds_eur, status FROM positions').all();
    let c = dec(s.startingCash);
    for (const p of all) {
      c = sub(c, p.entry_cost_eur);
      if (p.status === 'closed') c = add(c, p.exit_proceeds_eur);
    }
    return c;
  }

  function validDate(s, label) {
    const d = new Date(s);
    if (!s || Number.isNaN(d.getTime())) throw new PaperError(`${label} must be a valid date/time`);
    return d.toISOString();
  }

  function requireInstrument(id) {
    const inst = getInstrument(id);
    if (!inst) throw new PaperError(`Unknown instrument "${id}"`);
    return inst;
  }

  function updateSettings({ startingCash, costs, allowNegativeCash }) {
    const before = settings();
    tx(db, () => {
      if (startingCash !== undefined) {
        const v = dec(startingCash);
        if (v < 0n) throw new PaperError('Starting cash cannot be negative');
        setSetting(db, 'paper.startingCash', money(v));
      }
      if (costs !== undefined) setSetting(db, 'paper.costs', normaliseCosts({ ...before.costs, ...costs }));
      if (allowNegativeCash !== undefined) setSetting(db, 'paper.allowNegativeCash', !!allowNegativeCash);
      log('settings', null, { before, after: settings() });
    });
    return settings();
  }

  function open({ instrumentId, qty, entryPrice, entryAt, notes = '', fx = null }) {
    const inst = requireInstrument(instrumentId);
    const s = settings();
    const at = validDate(entryAt || clock(), 'Entry date');
    const est = estimateBuy({ qty, price: entryPrice, currency: inst.currency, fx, costs: s.costs, stampDuty: !!inst.stamp_duty });
    return tx(db, () => {
      if (!s.allowNegativeCash && dec(est.totalCostEur) > cash()) {
        throw new PaperError(`Not enough simulated cash: need €${est.totalCostEur}, available €${money(cash())}`);
      }
      const t = clock();
      const r = db.prepare(`INSERT INTO positions (instrument_id, qty, entry_price, entry_at, entry_cost_eur, entry_detail, notes, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`).run(inst.id, est.qty, est.quotedPrice, at, est.totalCostEur, JSON.stringify({ ...est, costs: s.costs }), String(notes).slice(0, 2000), t, t);
      const id = Number(r.lastInsertRowid);
      log('open', id, { instrument: inst.ticker, qty: est.qty, price: est.quotedPrice, totalCostEur: est.totalCostEur });
      return get(id);
    });
  }

  function get(id) {
    const p = db.prepare('SELECT * FROM positions WHERE id = ?').get(Number(id));
    if (!p) throw new PaperError(`Position ${id} not found`);
    return { ...p, entry_detail: JSON.parse(p.entry_detail), exit_detail: p.exit_detail ? JSON.parse(p.exit_detail) : null };
  }

  /** Edit an open position. Entry costs are recomputed with the cost settings captured when it was opened. */
  function edit(id, { qty, entryPrice, entryAt, notes, fx = null }) {
    const p = get(id);
    if (p.status !== 'open') throw new PaperError('Only open positions can be edited');
    const inst = requireInstrument(p.instrument_id);
    const costs = p.entry_detail.costs || settings().costs;
    const est = estimateBuy({
      qty: qty ?? p.qty, price: entryPrice ?? p.entry_price, currency: inst.currency,
      fx: fx || (p.entry_detail.conversion ? { rate: p.entry_detail.conversion.rate, date: p.entry_detail.conversion.date, source: p.entry_detail.conversion.source } : null),
      costs, stampDuty: !!inst.stamp_duty,
    });
    const at = entryAt ? validDate(entryAt, 'Entry date') : p.entry_at;
    return tx(db, () => {
      const available = add(cash(), p.entry_cost_eur);
      if (!settings().allowNegativeCash && dec(est.totalCostEur) > available) {
        throw new PaperError(`Not enough simulated cash for this edit: need €${est.totalCostEur}, available €${money(available)}`);
      }
      db.prepare('UPDATE positions SET qty = ?, entry_price = ?, entry_at = ?, entry_cost_eur = ?, entry_detail = ?, notes = ?, updated_at = ? WHERE id = ?')
        .run(est.qty, est.quotedPrice, at, est.totalCostEur, JSON.stringify({ ...est, costs }), notes !== undefined ? String(notes).slice(0, 2000) : p.notes, clock(), p.id);
      log('edit', p.id, { before: { qty: p.qty, price: p.entry_price, entryAt: p.entry_at, cost: p.entry_cost_eur }, after: { qty: est.qty, price: est.quotedPrice, entryAt: at, cost: est.totalCostEur } });
      return get(p.id);
    });
  }

  /** Close all or part of an open position at a hypothetical exit price. */
  function close(id, { qty, exitPrice, exitAt, notes, fx = null }) {
    const p = get(id);
    if (p.status !== 'open') throw new PaperError('Position is already closed');
    const inst = requireInstrument(p.instrument_id);
    parsePrice(exitPrice, 'Exit price');
    const total = dec(p.qty);
    const closeQty = qty === undefined || qty === null || qty === '' ? total : parseQty(qty);
    if (closeQty > total) throw new PaperError(`Cannot close ${toStr(closeQty, 0)} shares; position holds ${toStr(total, 0)}`);
    const at = validDate(exitAt || clock(), 'Exit date');
    if (new Date(at) < new Date(p.entry_at)) throw new PaperError('Exit date cannot be before entry date');
    const s = settings();
    const conv = p.entry_detail.conversion;
    const sell = estimateSell({ qty: toStr(closeQty, 0), price: exitPrice, currency: inst.currency, fx: fx || (conv ? { rate: conv.rate, date: conv.date, source: conv.source } : null), costs: s.costs });

    return tx(db, () => {
      const t = clock();
      let targetId = p.id;
      let basis = dec(p.entry_cost_eur);
      if (closeQty < total) {
        // Split: allocate cost basis pro rata; remainder keeps the rest so totals stay exact.
        basis = round(div(mul(p.entry_cost_eur, closeQty), total), 2);
        const remainingCost = sub(p.entry_cost_eur, basis);
        const remainingQty = sub(total, closeQty);
        db.prepare('UPDATE positions SET qty = ?, entry_cost_eur = ?, updated_at = ? WHERE id = ?').run(toStr(remainingQty, 0), money(remainingCost), t, p.id);
        const r = db.prepare(`INSERT INTO positions (instrument_id, qty, entry_price, entry_at, entry_cost_eur, entry_detail, notes, status, parent_id, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`).run(p.instrument_id, toStr(closeQty, 0), p.entry_price, p.entry_at, money(basis), JSON.stringify({ ...p.entry_detail, splitFrom: p.id }), p.notes, p.id, t, t);
        targetId = Number(r.lastInsertRowid);
      }
      const realized = sub(sell.netProceedsEur, basis);
      db.prepare(`UPDATE positions SET status = 'closed', exit_price = ?, exit_at = ?, exit_proceeds_eur = ?, exit_detail = ?, realized_pl_eur = ?, notes = COALESCE(?, notes), updated_at = ? WHERE id = ?`)
        .run(sell.quotedPrice, at, sell.netProceedsEur, JSON.stringify({ ...sell, costs: s.costs }), money(realized), notes ?? null, t, targetId);
      log('close', targetId, { instrument: inst.ticker, qty: sell.qty, price: sell.quotedPrice, proceedsEur: sell.netProceedsEur, realizedEur: money(realized), partialOf: closeQty < total ? p.id : null });
      return get(targetId);
    });
  }

  function remove(id) {
    const p = get(id);
    tx(db, () => {
      db.prepare('DELETE FROM positions WHERE id = ?').run(p.id);
      log('delete', p.id, { instrument_id: p.instrument_id, qty: p.qty, status: p.status, entry_cost_eur: p.entry_cost_eur });
    });
    return { deleted: p.id };
  }

  /**
   * Portfolio summary. prices: Map(instrumentId -> { price, freshness, asOf, fx }).
   * Open positions are valued at estimated net sale proceeds (after configured exit costs).
   */
  function summary(prices = new Map()) {
    const s = settings();
    const rows = db.prepare('SELECT * FROM positions ORDER BY entry_at DESC, id DESC').all().map((p) => get(p.id));
    const open = []; const closed = [];
    let unrealized = 0n; let openValue = 0n; let openCost = 0n; let realized = 0n; let closedCost = 0n;
    let unvalued = 0; let staleValued = 0;
    for (const p of rows) {
      const inst = getInstrument(p.instrument_id);
      const base = { ...p, ticker: inst?.ticker ?? p.instrument_id, name: inst?.name ?? '', currency: inst?.currency ?? 'EUR' };
      if (p.status === 'closed') {
        realized = add(realized, p.realized_pl_eur); closedCost = add(closedCost, p.entry_cost_eur);
        const pp = pct(p.realized_pl_eur, p.entry_cost_eur);
        closed.push({ ...base, realizedPct: pp === null ? null : toStr(round(pp, 2), 2) });
        continue;
      }
      openCost = add(openCost, p.entry_cost_eur);
      const mkt = prices.get(p.instrument_id);
      if (!mkt || mkt.price == null || mkt.freshness?.status === 'missing' || mkt.freshness?.status === 'invalid') {
        unvalued += 1;
        open.push({ ...base, valuation: null, valuationNote: 'No valid market price; not valued.' });
        continue;
      }
      let sell;
      try { sell = estimateSell({ qty: p.qty, price: String(mkt.price), currency: base.currency, fx: mkt.fx, costs: s.costs }); }
      catch (e) { unvalued += 1; open.push({ ...base, valuation: null, valuationNote: e.message }); continue; }
      const pl = sub(sell.netProceedsEur, p.entry_cost_eur);
      const pp = pct(pl, p.entry_cost_eur);
      const isStale = !mkt.freshness?.usable;
      if (isStale) staleValued += 1;
      unrealized = add(unrealized, pl); openValue = add(openValue, sell.netProceedsEur);
      open.push({ ...base, valuation: {
        price: String(mkt.price), priceAsOf: mkt.asOf, priceLabel: mkt.freshness?.label, priceStatus: mkt.freshness?.status, stale: isStale,
        marketValueEur: sell.grossEur, netLiquidationEur: sell.netProceedsEur, unrealizedEur: money(pl), unrealizedPct: pp === null ? null : toStr(round(pp, 2), 2),
      } });
    }
    const c = cash();
    const up = pct(unrealized, openCost); const rp = pct(realized, closedCost);
    const total = add(c, openValue);
    const tp = pct(sub(total, s.startingCash), s.startingCash);
    return {
      settings: s,
      cashEur: money(c),
      openCostEur: money(openCost),
      openValueEur: money(openValue),
      portfolioValueEur: money(total),
      totalReturnPct: tp === null ? null : toStr(round(tp, 2), 2),
      unrealizedEur: money(unrealized), unrealizedPct: up === null ? null : toStr(round(up, 2), 2),
      realizedEur: money(realized), realizedPct: rp === null ? null : toStr(round(rp, 2), 2),
      unvaluedPositions: unvalued, staleValuedPositions: staleValued,
      valuationNote: 'Open positions are valued at estimated net sale proceeds (latest price minus configured spread, slippage and commission). Positions without a valid price are excluded from portfolio value.',
      open, closed,
    };
  }

  function activity(limit = 200) {
    return db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT ?').all(limit).map((a) => ({ ...a, detail: JSON.parse(a.detail) }));
  }

  return { settings, updateSettings, open, edit, close, remove, get, summary, activity, cash: () => money(cash()) };
}

export { CalcError };
