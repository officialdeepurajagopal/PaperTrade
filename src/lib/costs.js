// Cost model and gain/loss maths for hypothetical (paper) trades.
// All inputs are decimal strings or numbers; all outputs are decimal strings (cents for money).
import { dec, tryDec, add, sub, mul, div, max, round, pct, toStr, cmp } from './money.js';

export const DEFAULT_COSTS = Object.freeze({
  commissionFixed: '0',     // EUR per order
  commissionPct: '0',       // % of gross order value
  commissionMin: '0',       // EUR minimum per order
  spreadBps: '0',           // full bid/ask spread in basis points; half is paid on each side
  slippageBps: '0',         // extra adverse price movement per fill, in basis points
  stampDutyPct: '1',        // Irish stamp duty on purchases of Irish-incorporated shares (1%)
});

const money = (x) => toStr(round(x, 2), 2);

export class CalcError extends Error {}

export function normaliseCosts(costs = {}) {
  const c = { ...DEFAULT_COSTS, ...costs };
  for (const k of Object.keys(DEFAULT_COSTS)) {
    const v = tryDec(c[k]);
    if (v === null || v < 0n) throw new CalcError(`Cost setting "${k}" must be a non-negative number`);
    c[k] = toStr(v);
  }
  return c;
}

export function parseQty(q) {
  const v = tryDec(q);
  if (v === null || v <= 0n) throw new CalcError('Number of shares must be greater than zero');
  if (v % 10n ** 8n !== 0n) throw new CalcError('Number of shares must be a whole number');
  return v;
}

export function parsePrice(p, label = 'Price') {
  const v = tryDec(p);
  if (v === null || v <= 0n) throw new CalcError(`${label} must be a positive number`);
  return v;
}

/**
 * Convert an amount in the instrument's quote currency to EUR.
 * fx: { rate: EUR per 1 unit of currency, date, source } — required unless currency is EUR.
 * GBX (pence) is converted to GBP first.
 */
export function toEur(amount, currency, fx) {
  let a = dec(amount);
  let ccy = (currency || 'EUR').toUpperCase();
  if (ccy === 'GBX' || ccy === 'GBP_PENCE') { a = div(a, 100); ccy = 'GBP'; }
  if (ccy === 'EUR') return { eur: a, conversion: null };
  const rate = fx && tryDec(fx.rate);
  if (rate === null || rate === undefined || rate <= 0n) {
    throw new CalcError(`No exchange rate available for ${ccy} → EUR; cannot value in euros`);
  }
  return {
    eur: mul(a, rate),
    conversion: { from: ccy, rate: toStr(rate), date: fx.date || null, source: fx.source || 'unknown' },
  };
}

/** Fill price after half-spread and slippage, applied adversely to the trader. */
export function fillPrice(side, price, costs) {
  const c = normaliseCosts(costs);
  const bps = add(div(c.spreadBps, 2), c.slippageBps);
  const factor = div(bps, 10000);
  const p = dec(price);
  return side === 'buy' ? add(p, mul(p, factor)) : sub(p, mul(p, factor));
}

function commission(grossEur, c) {
  const variable = add(c.commissionFixed, mul(grossEur, div(c.commissionPct, 100)));
  return round(max(variable, c.commissionMin), 2);
}

/**
 * Estimate the total cost of a hypothetical purchase.
 * stampDuty: whether Irish stamp duty applies (Irish-incorporated shares).
 */
export function estimateBuy({ qty, price, currency = 'EUR', fx = null, costs = {}, stampDuty = true }) {
  const q = parseQty(qty);
  const p = parsePrice(price, 'Entry price');
  const c = normaliseCosts(costs);
  const fill = fillPrice('buy', p, c);
  const grossLocal = mul(q, fill);
  const { eur: grossEur, conversion } = toEur(grossLocal, currency, fx);
  const gross = round(grossEur, 2);
  const comm = commission(gross, c);
  const stamp = stampDuty ? round(mul(gross, div(c.stampDutyPct, 100)), 2) : 0n;
  const spreadSlip = round(sub(gross, toEur(mul(q, p), currency, fx).eur), 2);
  return {
    side: 'buy',
    qty: toStr(q, 0),
    quotedPrice: toStr(p),
    fillPrice: toStr(round(fill, 6)),
    currency: currency.toUpperCase(),
    grossEur: money(gross),
    commissionEur: money(comm),
    stampDutyEur: money(stamp),
    spreadSlippageEur: money(spreadSlip),
    totalCostEur: money(add(gross, comm, stamp)),
    conversion,
  };
}

/** Estimate net proceeds of a hypothetical sale (no stamp duty on sales). */
export function estimateSell({ qty, price, currency = 'EUR', fx = null, costs = {} }) {
  const q = parseQty(qty);
  const p = parsePrice(price, 'Exit price');
  const c = normaliseCosts(costs);
  const fill = fillPrice('sell', p, c);
  const { eur: grossEur, conversion } = toEur(mul(q, fill), currency, fx);
  const gross = round(grossEur, 2);
  const comm = commission(gross, c);
  const spreadSlip = round(sub(toEur(mul(q, p), currency, fx).eur, gross), 2);
  return {
    side: 'sell',
    qty: toStr(q, 0),
    quotedPrice: toStr(p),
    fillPrice: toStr(round(fill, 6)),
    currency: currency.toUpperCase(),
    grossEur: money(gross),
    commissionEur: money(comm),
    spreadSlippageEur: money(spreadSlip),
    netProceedsEur: money(sub(gross, comm)),
    conversion,
  };
}

/** P/L of going from a buy cost basis to a sale, in EUR and % of cost basis. */
export function gainLoss(costBasisEur, netProceedsEur) {
  const pl = sub(netProceedsEur, costBasisEur);
  const p = pct(pl, costBasisEur);
  return { plEur: money(pl), plPct: p === null ? null : toStr(round(p, 2), 2) };
}

/**
 * Calculator: shares + entry price, with optional current/exit/stop prices.
 * Missing prices produce explicit "unavailable" results rather than zeros.
 */
export function calculate({ qty, entryPrice, currentPrice, exitPrice, stopPrice, currency = 'EUR', fx = null, costs = {}, stampDuty = true, priceMeta = null }) {
  const buy = estimateBuy({ qty, price: entryPrice, currency, fx, costs, stampDuty });
  const at = (label, price, extra = {}) => {
    if (price === undefined || price === null || price === '') {
      return { label, available: false, reason: `No ${label.toLowerCase()} provided`, ...extra };
    }
    const sell = estimateSell({ qty, price, currency, fx, costs });
    return { label, available: true, price: toStr(dec(price)), ...sell, ...gainLoss(buy.totalCostEur, sell.netProceedsEur), ...extra };
  };
  const result = {
    buy,
    current: currentPrice == null
      ? { label: 'Current value', available: false, reason: 'No valid latest price available' }
      : at('Current value', currentPrice, { priceMeta }),
    exit: at('Exit scenario', exitPrice),
    stop: at('Stop scenario', stopPrice),
  };
  if (result.exit.available && result.stop.available) {
    const reward = dec(result.exit.plEur);
    const risk = -dec(result.stop.plEur);
    result.rewardToRisk = risk > 0n ? toStr(round(div(reward, risk), 2), 2) : null;
  }
  result.assumptions = assumptionsText(normaliseCosts(costs), { stampDuty, currency, fx });
  return result;
}

export function assumptionsText(c, { stampDuty, currency, fx }) {
  const lines = [
    `Commission: €${c.commissionFixed} fixed + ${c.commissionPct}% of order value, minimum €${c.commissionMin}, charged on both buy and sell.`,
    `Spread: ${c.spreadBps} bps total; half (${toStr(div(c.spreadBps, 2))} bps) is assumed to be paid on each side relative to the quoted price.`,
    `Slippage: ${c.slippageBps} bps adverse movement assumed on every fill.`,
    stampDuty
      ? `Irish stamp duty: ${c.stampDutyPct}% of the purchase consideration on buys (not on sales).`
      : 'Stamp duty: not applied to this instrument.',
    'Money is rounded to the nearest cent for each component; prices keep up to 8 decimal places.',
    'Taxes on gains (e.g. CGT), dividends, FX fees and financing are not modelled.',
  ];
  const ccy = (currency || 'EUR').toUpperCase();
  if (ccy !== 'EUR') {
    lines.push(fx
      ? `Currency: ${ccy} converted to EUR at ${fx.rate} (${fx.source || 'unknown source'}, ${fx.date || 'date unknown'}). Reference rates are not executable FX rates.`
      : `Currency: ${ccy} — no FX rate available, so EUR values cannot be computed.`);
  }
  return lines;
}

export { cmp };
