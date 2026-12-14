// Rule-based analysis. Everything here is transparent arithmetic on sourced data.
// It does not predict prices. Scenario levels are hypothetical reference points.
import { calculate } from '../lib/costs.js';
import { classifyQuote, lastCompletedSession, previousTradingDay } from '../lib/freshness.js';

const r4 = (x) => Math.round(x * 10000) / 10000;
const r2 = (x) => Math.round(x * 100) / 100;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

export const MIN_BARS = 60;

export function indicators(bars) {
  if (!Array.isArray(bars) || bars.length < MIN_BARS) return null;
  const closes = bars.map((b) => b.close);
  const n = bars.length;
  const last = bars[n - 1];
  const sma = (k) => mean(closes.slice(-k));
  const trs = [];
  for (let i = n - 14; i < n; i++) {
    const b = bars[i]; const pc = bars[i - 1].close;
    const hi = b.high ?? b.close; const lo = b.low ?? b.close;
    trs.push(Math.max(hi - lo, Math.abs(hi - pc), Math.abs(lo - pc)));
  }
  const prior20 = bars.slice(-21, -1);
  const vols = bars.slice(-20).map((b) => b.volume).filter((v) => v != null);
  const ret = (k) => (n > k ? (closes[n - 1] / closes[n - 1 - k] - 1) * 100 : null);
  const yr = bars.slice(-252);
  return {
    lastDate: last.date,
    close: last.close,
    sma20: r4(sma(20)),
    sma50: r4(sma(50)),
    atr14: r4(mean(trs)),
    atrPct: r2((mean(trs) / last.close) * 100),
    high20: r4(Math.max(...prior20.map((b) => b.high ?? b.close))),
    low20: r4(Math.min(...prior20.map((b) => b.low ?? b.close))),
    high52w: r4(Math.max(...yr.map((b) => b.high ?? b.close))),
    low52w: r4(Math.min(...yr.map((b) => b.low ?? b.close))),
    avgVolume20: vols.length ? Math.round(mean(vols)) : null,
    avgValue20: vols.length ? Math.round(mean(bars.slice(-20).map((b) => (b.volume ?? 0) * b.close))) : null,
    ret1d: ret(1) === null ? null : r2(ret(1)),
    ret5d: ret(5) === null ? null : r2(ret(5)),
    ret20d: ret(20) === null ? null : r2(ret(20)),
    bars: n,
  };
}

/** Is the last bar of the history recent enough to base a scenario on? */
export function historyFresh(bars, now = new Date()) {
  if (!bars?.length) return false;
  const lastDate = bars[bars.length - 1].date;
  return lastDate >= previousTradingDay(lastCompletedSession(now));
}

/**
 * Build a hypothetical long-only trade scenario, or { setup: null, reasons } ("no setup").
 * qty: share count used for the cash reward/risk illustration.
 */
export function buildScenario({ instrument, bars, quoteInfo, costs, fx = null, qty = null, now = new Date() }) {
  const noSetup = (reasons) => ({ setup: null, label: 'No setup', reasons, hypothetical: true });
  const reasons = [];
  if (!quoteInfo?.freshness?.usable) reasons.push(`Price not usable: ${quoteInfo?.freshness?.message || 'no quote'}`);
  if (!bars || bars.length < MIN_BARS) reasons.push(`Not enough price history (${bars?.length || 0} of ${MIN_BARS} daily bars needed).`);
  else if (!historyFresh(bars, now)) reasons.push(`Daily history ends ${bars[bars.length - 1].date}; too old to base a scenario on.`);
  if (instrument.currency !== 'EUR' && !fx) reasons.push(`No ${instrument.currency}→EUR rate available.`);
  if (reasons.length) return noSetup(reasons);

  const ind = indicators(bars);
  const price = Number(quoteInfo.quote.price);
  if (!(ind.atr14 > 0)) return noSetup(['Average true range is zero; cannot size a stop.']);
  if (ind.avgVolume20 !== null && ind.avgVolume20 === 0) return noSetup(['No trading volume in the last 20 sessions.']);

  let setup = null;
  const pullback = price > ind.sma50 && ind.sma20 > ind.sma50 && price >= ind.sma20 - ind.atr14 && price <= ind.sma20 + 0.5 * ind.atr14;
  const breakout = price > ind.sma50 && price >= 0.98 * ind.high20;

  if (breakout) {
    const entryLow = ind.high20;
    const entryHigh = ind.high20 + 0.25 * ind.atr14;
    const entry = entryLow;
    const stop = ind.high20 - 1.5 * ind.atr14;
    setup = {
      type: 'Breakout watch',
      entryRange: [entryLow, entryHigh], entry, stop,
      target: entry + 2 * (entry - stop),
      reasoning: [
        { level: 'entry', text: `Entry only if price trades above the prior 20-session high of ${r4(ind.high20)} (range up to +0.25×ATR = ${r4(entryHigh)}). It is conditional, not an order.` },
        { level: 'stop', text: `Invalidation at prior 20-day high minus 1.5×ATR(14) = ${r4(stop)}. A fall back below this level would mean the breakout did not hold.` },
        { level: 'target', text: `Profit-taking reference at 2× the entry-to-stop distance (2R) = ${r4(entry + 2 * (entry - stop))}. It is a ratio, not a forecast.` },
      ],
      conditions: [`Last price ${price} is within 2% of the 20-day high ${r4(ind.high20)}.`, `Last price is above the 50-day average ${r4(ind.sma50)}.`],
    };
  } else if (pullback) {
    const entryLow = Math.max(price - 0.5 * ind.atr14, 0.0001);
    const entry = price;
    const stop = price - 2 * ind.atr14;
    setup = {
      type: 'Trend pullback',
      entryRange: [entryLow, price], entry, stop,
      target: entry + 2 * (entry - stop),
      reasoning: [
        { level: 'entry', text: `Entry range ${r4(entryLow)}–${r4(price)}: from the latest price down by 0.5×ATR(14) (ATR ${r4(ind.atr14)}).` },
        { level: 'stop', text: `Invalidation at entry minus 2×ATR = ${r4(stop)}. That is about two average daily ranges, so normal day-to-day noise should not reach it.` },
        { level: 'target', text: `Profit-taking reference at 2R = ${r4(entry + 2 * (entry - stop))}. It is a ratio, not a forecast.${entry + 2 * (entry - stop) > ind.high52w ? ' This level is above the 52-week high, so there is no recent trading at that price.' : ''}` },
      ],
      conditions: [`20-day average ${r4(ind.sma20)} is above the 50-day average ${r4(ind.sma50)}.`, `Price is near the 20-day average (within −1/+0.5 ATR).`],
    };
  }
  if (!setup) {
    return noSetup([
      'Neither rule-based setup applies right now:',
      `• Breakout watch needs price above the 50-day average (${r4(ind.sma50)}) and within 2% of the 20-day high (${r4(ind.high20)}).`,
      `• Trend pullback needs 20-day avg > 50-day avg and price near the 20-day avg (${r4(ind.sma20)}).`,
    ]);
  }
  if (!(setup.stop > 0)) return noSetup(['Computed stop level is not positive; the stock is too volatile for these rules.']);

  const refQty = qty && Number(qty) > 0 ? Math.floor(Number(qty)) : Math.max(1, Math.floor(1000 / setup.entry));
  const calc = calculate({
    qty: String(refQty), entryPrice: r4(setup.entry).toString(), exitPrice: r4(setup.target).toString(), stopPrice: r4(setup.stop).toString(),
    currency: instrument.currency, fx, costs, stampDuty: !!instrument.stamp_duty,
  });
  const pctMove = (lvl) => r2(((lvl - setup.entry) / setup.entry) * 100);
  return {
    setup: {
      ...setup,
      entryRange: setup.entryRange.map(r4), entry: r4(setup.entry), stop: r4(setup.stop), target: r4(setup.target),
      priceMovePct: { target: pctMove(setup.target), stop: pctMove(setup.stop) },
      illustration: {
        qty: refQty,
        qtyNote: qty ? 'Using the share quantity you entered.' : 'Illustrative size: about €1,000 at entry. Enter your own quantity to recalculate.',
        totalCostEur: calc.buy.totalCostEur,
        rewardEur: calc.exit.plEur, rewardPct: calc.exit.plPct,
        riskEur: calc.stop.plEur, riskPct: calc.stop.plPct,
        rewardToRisk: calc.rewardToRisk,
      },
      indicators: ind,
    },
    label: setup.type,
    dataAsOf: { quote: quoteInfo.quote.asOf, quoteKind: quoteInfo.freshness.label, history: ind.lastDate },
    hypothetical: true,
    disclaimer: 'This is a hypothetical scenario from simple rules. It is not a prediction or advice, and fills at these prices are not guaranteed.',
    assumptions: calc.assumptions,
  };
}

const EVENT_WORDS = /\b(results?|earnings|trading update|interim|annual report|dividend|agm|egm|acquisition|acquire|merger|takeover|offer|placing|guidance|profit warning|buyback|share buy-?back|ceo|chief executive|rating)\b/i;

/** Dashboard row: facts vs interpretation, catalysts, risks, reasons, data quality. */
export function buildDashboardRow({ instrument, quoteInfo, histRes, newsRes, newsError, scenario, provider, now = new Date() }) {
  const bars = histRes?.data || [];
  const ind = indicators(bars);
  const q = quoteInfo.quote;
  const fr = quoteInfo.freshness;
  const news = Array.isArray(newsRes?.data) ? newsRes.data : [];
  const nowMs = now.getTime();
  const recent = (h) => news.filter((n) => n.publishedAt && nowMs - new Date(n.publishedAt).getTime() <= h * 3600e3);
  const src = provider.source?.name || provider.label;

  const facts = [];
  if (q && q.price != null) {
    facts.push({ text: `Latest price ${q.price} ${instrument.currency} (${fr.label}).`, source: src, asOf: q.asOf });
    if (q.changePct != null && q.prevClose != null) facts.push({ text: `Change vs previous close ${q.prevClose}: ${q.changePct > 0 ? '+' : ''}${q.changePct}%.`, source: src, asOf: q.asOf });
  } else facts.push({ text: 'No price available from the provider.', source: src, asOf: null });
  if (ind) {
    facts.push({ text: `20-session range (prior): ${ind.low20}–${ind.high20}; 52-week range ${ind.low52w}–${ind.high52w}.`, source: `${src} EOD history`, asOf: ind.lastDate });
    facts.push({ text: `Average daily volume (20d): ${ind.avgVolume20?.toLocaleString('en-IE') ?? 'n/a'} shares.`, source: `${src} EOD history`, asOf: ind.lastDate });
  }
  const n7 = recent(24 * 7);
  if (newsRes && !newsError) facts.push({ text: `${n7.length} news item(s) in the last 7 days from the provider's news feed.`, source: `${src} news`, asOf: newsRes.fetchedAt });

  const interpretation = [];
  if (ind) {
    interpretation.push(ind.close > ind.sma50 ? `Price is above its 50-day average (${ind.sma50}). This app's rules read that as an upward trend.` : `Price is below its 50-day average (${ind.sma50}). This app's rules read that as a weak or downward trend.`);
    interpretation.push(`Typical daily range (ATR14) is ${ind.atrPct}% of the price.${ind.atrPct > 4 ? ' That is high, so stops would need to be wide.' : ''}`);
  }

  const catalysts = recent(24 * 14).filter((n) => EVENT_WORDS.test(n.title)).slice(0, 4)
    .map((n) => ({ text: n.title, url: n.url, publisher: n.publisher, publishedAt: n.publishedAt, note: 'A headline mentioning a corporate event. Its effect on the price is unknown.' }));

  const risks = [];
  if (!fr.usable) risks.push(`Price data is ${fr.status}. ${fr.message}`);
  if (q?.sample || provider.sample) risks.push('SAMPLE (generated) data — nothing here reflects the real market.');
  if (ind && ind.atrPct > 4) risks.push(`High volatility: average daily range ${ind.atrPct}% of price.`);
  if (ind && ind.avgValue20 != null && ind.avgValue20 < 100000) risks.push(`Low liquidity: average daily traded value ≈ €${ind.avgValue20.toLocaleString('en-IE')}. Wide spreads and slippage are likely.`);
  if (ind && ind.close < ind.sma50) risks.push('Price is below its 50-day average.');
  const sentiments = n7.map((n) => n.sentiment?.polarity).filter((x) => typeof x === 'number');
  if (sentiments.length >= 2 && mean(sentiments) < -0.2) risks.push(`Average provider-computed news sentiment over 7 days is negative (${r2(mean(sentiments))}). This is an automated score, not verified.`);
  if (newsError) risks.push(`News could not be loaded: ${newsError}`);
  if (!bars.length) risks.push('No price history available.');

  const why = ['In your Euronext Dublin watch universe.'];
  if (q?.changePct != null && Math.abs(q.changePct) >= 3) why.push(`Moved ${q.changePct > 0 ? '+' : ''}${q.changePct}% vs previous close (threshold ±3%).`);
  const n72 = recent(72);
  if (n72.length) why.push(`${n72.length} news item(s) in the last 72 hours.`);
  if (ind && q?.price && q.price >= 0.98 * ind.high20) why.push('Within 2% of its prior 20-session high.');
  if (ind && q?.price && q.price <= 1.02 * ind.low20) why.push('Within 2% of its prior 20-session low.');
  if (scenario?.setup) why.push(`Rule-based setup present: ${scenario.label}.`);

  const quality = dataQuality({ fr, bars, newsRes, newsError, news, provider, q, now });

  return {
    instrument: publicInstrument(instrument),
    quote: q, freshness: fr, warnings: quoteInfo.warnings,
    indicators: ind,
    news: news.slice(0, 8),
    newsFetchedAt: newsRes?.fetchedAt || null,
    newsWarning: newsRes?.warning || null,
    summary: { facts, interpretation },
    catalysts, risks,
    why, attention: why.length - 1,
    scenario,
    quality,
  };
}

export function dataQuality({ fr, bars, newsRes, newsError, news, provider, q, now = new Date() }) {
  const parts = [];
  const add = (name, pts, max, note) => parts.push({ name, pts, max, note });
  if (fr.usable && (fr.status === 'delayed' || fr.status === 'realtime')) add('Price freshness', 40, 40, fr.label);
  else if (fr.usable) add('Price freshness', 30, 40, fr.label);
  else add('Price freshness', 0, 40, fr.label);
  const nb = bars?.length || 0;
  add('Price history', nb >= 250 ? 20 : nb >= MIN_BARS ? 15 : 0, 20, `${nb} daily bars`);
  const recentNews = (news || []).some((n) => n.publishedAt && now.getTime() - new Date(n.publishedAt).getTime() < 14 * 864e5);
  if (newsError || !newsRes) add('News coverage', 0, 15, newsError ? 'News unavailable' : 'Not loaded');
  else add('News coverage', recentNews ? 15 : 8, 15, recentNews ? 'Recent items found' : 'No items in 14 days (coverage of Irish small caps is thin)');
  add('Source type', provider.sample || q?.sample ? 0 : provider.id === 'none' ? 0 : 15, 15, provider.sample ? 'Generated sample data' : provider.label);
  add('Completeness', q && q.volume != null && q.prevClose != null ? 10 : q ? 5 : 0, 10, q ? 'Volume/previous close present' : 'No quote');
  let score = parts.reduce((a, p) => a + p.pts, 0);
  // Generated sample data can never rate above "Low", whatever else is present.
  if (provider.sample || q?.sample) score = Math.min(score, 35);
  return { score, level: score >= 75 ? 'High' : score >= 50 ? 'Medium' : 'Low', parts, note: 'Measures how complete and current the data is. It says nothing about whether the price will rise.' };
}

export function publicInstrument(i) {
  return {
    id: i.id, group: i.grp, ticker: i.ticker, name: i.name, exchange: i.exchange, mic: i.mic,
    currency: i.currency, isin: i.isin, providerSymbol: i.provider_symbol, stampDuty: !!i.stamp_duty,
    watch: !!i.watch, verification: i.verification, officialUrl: i.official_url, irUrl: i.ir_url,
  };
}

export { classifyQuote };
