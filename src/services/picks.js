// Next-session trade ideas: Claude researches the latest news with web search, then proposes
// trade plans. The server checks every plan against the app's own price data and against the
// URLs that the searches actually returned, before anything is shown.
// Output is hypothetical research for the paper-trading simulator, not financial advice.
import { indicators } from './analysis.js';
import { calculate } from '../lib/costs.js';
import { lastCompletedSession, dublinParts, isMarketOpen, previousTradingDay } from '../lib/freshness.js';

export const PICKS_SCHEMA_TABLE = `
CREATE TABLE IF NOT EXISTS picks_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  model TEXT,
  session_date TEXT,
  trade_size_eur TEXT,
  result TEXT,
  error TEXT,
  usage TEXT,
  cost_usd REAL
);`;

const r4 = (x) => Math.round(x * 10000) / 10000;
const r2 = (x) => Math.round(x * 100) / 100;
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x)) ? Number(x) : null);

export const ENTRY_BAND = 0.04;   // entry must be within ±4% of the last close
export const MAX_STOP_DIST = 0.15; // stop no more than 15% below the entry low
export const MIN_STOP_ATR = 0.5;
export const MIN_RR = 1;           // reward:risk to target 1 after costs must be at least this   // stop at least 0.5×ATR below the entry low (else noise stops it out)

export const SYSTEM_PROMPT = `You are a senior equity analyst with long experience of Irish shares listed on Euronext Dublin. You prepare a next-session trade plan for a user who tests ideas in a PAPER-TRADING simulator (no real orders).

How to work:
1. Use web search to find news from roughly the last 72 hours for each company in the packet: results, trading updates, guidance, M&A, director dealings, broker rating changes, regulatory announcements, and relevant sector or Irish/European macro news (ECB, ISEQ moves, housing, banks, airlines, food).
   Prefer primary and reputable sources: company investor-relations/RNS pages, Euronext, Reuters, Irish Times, RTÉ, Business Post, Irish Independent, Irish Examiner, Bloomberg, FT.
   Batch companies into searches efficiently; you have a limited number of searches.
2. Never invent news, dates, figures or URLs. Every news item you list must come from a search result you actually saw, with its exact URL. If you found nothing recent for a company, say so and do not pretend otherwise.
3. Prices: use ONLY the price data in the packet (last close, averages, ATR, ranges). Do not take prices from articles as the current price.
4. Be candid and selective. Most stocks on most days should be "watch" or "avoid". Recommending zero buys is a perfectly good answer when nothing is compelling. Do not overstate certainty; no outcome is guaranteed.
5. For each "buy", give a concrete plan:
   - entry: a limit range (or a buy-stop above a level) within ±4% of the last close,
   - stop: below the entry low by at least 0.5×ATR and no more than 15% below it,
   - one to three profit-taking targets above the entry high, each with the % of the position to sell there (summing to 100),
   - exit rules: e.g. move stop to break-even after target 1, time stop (exit if no progress in N sessions), exit if specific news breaks,
   - aim for reward/risk of at least 2:1 to target 1 after the 1% Irish stamp duty on purchases.
6. Write plainly for a private investor. Keep each thesis to 2–4 sentences, linking it to specific news or price behaviour.

Return ONLY a single JSON object inside a \`\`\`json code block, matching this schema exactly:
{
  "marketContext": { "summary": string, "sources": [ { "title": string, "url": string, "publisher": string, "publishedAt": string|null } ] },
  "picks": [ {
    "ticker": string,                       // as given in the packet
    "action": "buy" | "watch" | "avoid",
    "conviction": "low" | "medium" | "high",
    "thesis": string,
    "newsDrivers": [ { "headline": string, "url": string, "publisher": string, "publishedAt": string|null, "impact": "positive"|"negative"|"neutral" } ],
    "entry": { "type": "limit" | "buy-stop", "low": number, "high": number } | null,
    "stop": number | null,
    "targets": [ { "price": number, "sellPct": number, "note": string } ],
    "exitRules": [ string ],
    "timeHorizon": string,
    "risks": [ string ]
  } ],
  "noBuyReason": string | null
}
Include every ticker in the packet exactly once. For "watch" and "avoid", entry/stop may be null and targets empty.`;

export function buildPacket({ rows, now }) {
  const session = lastCompletedSession(now);
  const stocks = rows.map(({ inst, bars, quoteInfo }) => {
    const ind = indicators(bars);
    const q = quoteInfo.quote;
    return {
      ticker: inst.ticker,
      name: inst.name,
      exchange: 'Euronext Dublin',
      currency: inst.currency,
      lastPrice: q?.price ?? null,
      priceTime: q?.asOf ?? null,
      priceStatus: quoteInfo.freshness.status,
      priceUsable: !!quoteInfo.freshness.usable,
      prevClose: q?.prevClose ?? null,
      changePct: q?.changePct ?? null,
      indicators: ind ? {
        sma20: ind.sma20, sma50: ind.sma50, atr14: ind.atr14, atrPct: ind.atrPct,
        high20: ind.high20, low20: ind.low20, high52w: ind.high52w, low52w: ind.low52w,
        ret5dPct: ind.ret5d, ret20dPct: ind.ret20d, avgDailyValueEur: ind.avgValue20, lastBarDate: ind.lastDate,
      } : null,
      recentCloses: bars.slice(-10).map((b) => [b.date, b.close]),
    };
  });
  return { generatedAt: now.toISOString(), lastCompletedSession: session, marketOpenNow: isMarketOpen(now), stocks };
}

export function buildPrompt(packet) {
  const d = dublinParts(new Date(packet.generatedAt));
  return `Today is ${d.ymd} (${d.weekday}), Dublin time. The most recent completed Euronext Dublin session is ${packet.lastCompletedSession}. Prepare the trade plan for the next session.

Price packet from the app (the only prices you may use):
${JSON.stringify(packet.stocks, null, 1)}

Search for the latest news now, then answer with the JSON object only.`;
}

/** Pull the JSON object out of Claude's answer (```json block, or the outermost braces). */
export function extractJson(text) {
  if (!text) throw new Error('Claude returned no answer text');
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]);
  const candidates = blocks.length ? blocks.reverse() : [];
  const first = text.indexOf('{'); const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) { try { return JSON.parse(c); } catch { /* try next */ } }
  throw new Error('Could not read the JSON plan in Claude\'s answer');
}

const normUrl = (u) => { try { const x = new URL(u); return `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/$/, '')}`; } catch { return null; } };

/**
 * Validate the plan. Every "buy" must fit the app's price data; every link must be one that
 * the web searches actually returned. Invalid buys are downgraded to "watch" with the reasons.
 */
export function validatePlan({ plan, packet, research, instruments, costs, tradeSizeEur = 1000 }) {
  const seen = new Set([...research.searchResults, ...research.citations].map((r) => normUrl(r.url)).filter(Boolean));
  const linkOk = (u) => typeof u === 'string' && /^https?:\/\//i.test(u) && seen.has(normUrl(u));
  let removedLinks = 0;
  const cleanLinks = (items) => (Array.isArray(items) ? items : []).filter((n) => { const ok = n && linkOk(n.url); if (!ok) removedLinks++; return ok; })
    .map((n) => ({ headline: String(n.headline || n.title || '').slice(0, 300), title: String(n.title || n.headline || '').slice(0, 300), url: n.url, publisher: String(n.publisher || (() => { try { return new URL(n.url).hostname.replace(/^www\./, ''); } catch { return ''; } })()).slice(0, 80), publishedAt: n.publishedAt || null, impact: ['positive', 'negative', 'neutral'].includes(n.impact) ? n.impact : 'neutral' }));

  const byTicker = new Map(packet.stocks.map((s) => [s.ticker.toUpperCase(), s]));
  const instByTicker = new Map(instruments.map((i) => [i.ticker.toUpperCase(), i]));
  const out = [];
  const given = new Set();
  for (const raw of Array.isArray(plan.picks) ? plan.picks : []) {
    const ticker = String(raw?.ticker || '').toUpperCase().replace(/\.IR$/, '');
    const s = byTicker.get(ticker); const inst = instByTicker.get(ticker);
    if (!s || !inst || given.has(ticker)) continue;
    given.add(ticker);
    const pick = {
      ticker, instrumentId: inst.id, name: inst.name, currency: inst.currency,
      action: ['buy', 'watch', 'avoid'].includes(raw.action) ? raw.action : 'watch',
      aiAction: raw.action,
      conviction: ['low', 'medium', 'high'].includes(raw.conviction) ? raw.conviction : 'low',
      thesis: String(raw.thesis || '').slice(0, 1500),
      newsDrivers: cleanLinks(raw.newsDrivers),
      exitRules: (Array.isArray(raw.exitRules) ? raw.exitRules : []).map((x) => String(x).slice(0, 300)).slice(0, 6),
      timeHorizon: String(raw.timeHorizon || '').slice(0, 100),
      risks: (Array.isArray(raw.risks) ? raw.risks : []).map((x) => String(x).slice(0, 300)).slice(0, 6),
      lastClose: s.lastPrice, priceTime: s.priceTime, priceStatus: s.priceStatus,
      checks: [], plan: null,
    };
    if (pick.action === 'buy') {
      const problems = [];
      const close = num(s.lastPrice); const atr = s.indicators?.atr14 ?? null;
      const lo = num(raw.entry?.low); const hi = num(raw.entry?.high); const stop = num(raw.stop);
      let targets = (Array.isArray(raw.targets) ? raw.targets : []).map((t) => ({ price: num(t?.price), sellPct: num(t?.sellPct), note: String(t?.note || '').slice(0, 200) }))
        .filter((t) => t.price !== null).sort((a, b) => a.price - b.price).slice(0, 3);
      if (!s.priceUsable || close === null) problems.push('Price data is not current, so no buy plan can be checked.');
      if (lo === null || hi === null || lo <= 0 || hi < lo) problems.push('Entry range is missing or invalid.');
      if (stop === null || stop <= 0) problems.push('Stop level is missing.');
      if (!targets.length) problems.push('No profit-taking target given.');
      if (!problems.length) {
        if (lo < close * (1 - ENTRY_BAND) || hi > close * (1 + ENTRY_BAND)) problems.push(`Entry ${lo}–${hi} is more than ${ENTRY_BAND * 100}% away from the last close ${close}.`);
        if (stop >= lo) problems.push(`Stop ${stop} is not below the entry low ${lo}.`);
        else if (stop < lo * (1 - MAX_STOP_DIST)) problems.push(`Stop ${stop} is more than ${MAX_STOP_DIST * 100}% below the entry low.`);
        else if (atr && lo - stop < MIN_STOP_ATR * atr) pick.checks.push(`Stop is tighter than ${MIN_STOP_ATR}×ATR (${r4(atr)}); ordinary daily moves may trigger it.`);
        if (targets.some((t) => t.price <= hi)) problems.push('A target is not above the entry high.');
      }
      if (!problems.length) {
        const pctSum = targets.reduce((a, t) => a + (t.sellPct > 0 ? t.sellPct : 0), 0);
        if (pctSum <= 0) targets = targets.map((t) => ({ ...t, sellPct: r2(100 / targets.length) }));
        else if (Math.abs(pctSum - 100) > 0.5) { targets = targets.map((t) => ({ ...t, sellPct: r2(((t.sellPct > 0 ? t.sellPct : 0) / pctSum) * 100) })); pick.checks.push('Sell percentages did not add up to 100%; rescaled.'); }
        const qty = Math.floor(Number(tradeSizeEur) / hi);
        if (qty < 1) problems.push(`Trade size €${tradeSizeEur} buys less than one share at ${hi}.`);
        else {
          pick.plan = null;
          const ref = (p) => calculate({ qty: String(qty), entryPrice: String(r4(hi)), exitPrice: String(r4(p)), stopPrice: String(r4(stop)), currency: inst.currency, costs, stampDuty: !!inst.stamp_duty });
          const perTarget = targets.map((t) => { const c = ref(t.price); return { ...t, price: r4(t.price), movePct: r2(((t.price - hi) / hi) * 100), plEur: c.exit.plEur, plPct: c.exit.plPct }; });
          const c1 = ref(targets[0].price);
          const blended = perTarget.reduce((a, t) => a + Number(t.plEur) * (t.sellPct / 100), 0);
          pick.plan = {
            entry: { type: raw.entry?.type === 'buy-stop' ? 'buy-stop' : 'limit', low: r4(lo), high: r4(hi) },
            stop: r4(stop), stopMovePct: r2(((stop - hi) / hi) * 100),
            targets: perTarget,
            sizing: { tradeSizeEur: Number(tradeSizeEur), qty, basis: 'Worst case: bought at the top of the entry range.', totalCostEur: c1.buy.totalCostEur },
            riskEur: c1.stop.plEur, riskPct: c1.stop.plPct,
            rewardToRiskT1: c1.rewardToRisk,
            blendedRewardEur: r2(blended).toFixed(2),
            assumptions: c1.assumptions,
          };
          if (c1.rewardToRisk === null || Number(c1.rewardToRisk) < MIN_RR) problems.push(`Reward:risk to target 1 after costs is ${c1.rewardToRisk ?? 'n/a'}, below the ${MIN_RR} minimum.`);
          else if (Number(c1.rewardToRisk) < 1.5) pick.checks.push(`Reward:risk to target 1 after costs is only ${c1.rewardToRisk}.`);
        }
      }
      if (problems.length) {
        pick.plan = null;
        pick.action = 'watch';
        pick.downgraded = true;
        pick.checks.unshift(...problems.map((p) => `Downgraded from buy: ${p}`));
      }
    }
    out.push(pick);
  }
  // Any stock the model skipped is listed as watch so nothing silently disappears.
  for (const s of packet.stocks) {
    if (!given.has(s.ticker.toUpperCase())) {
      const inst = instByTicker.get(s.ticker.toUpperCase());
      out.push({ ticker: s.ticker, instrumentId: inst?.id, name: inst?.name, currency: s.currency, action: 'watch', conviction: 'low', thesis: '', newsDrivers: [], exitRules: [], risks: [], timeHorizon: '', lastClose: s.lastPrice, priceTime: s.priceTime, priceStatus: s.priceStatus, checks: ['Not covered in Claude\'s answer.'], plan: null });
    }
  }
  const order = { buy: 0, watch: 1, avoid: 2 }; const conv = { high: 0, medium: 1, low: 2 };
  out.sort((a, b) => order[a.action] - order[b.action] || conv[a.conviction] - conv[b.conviction] || a.ticker.localeCompare(b.ticker));
  const ctx = plan.marketContext || {};
  return {
    marketContext: { summary: String(ctx.summary || '').slice(0, 2000), sources: cleanLinks(ctx.sources) },
    picks: out,
    noBuyReason: plan.noBuyReason ? String(plan.noBuyReason).slice(0, 1000) : null,
    removedLinks,
    buyCount: out.filter((p) => p.action === 'buy').length,
  };
}

/**
 * Score a past buy plan against the daily bars that came after it (end-of-day data, so this is
 * approximate: intraday order of highs and lows is unknown; when a bar touches both the stop and
 * a target, the stop is assumed first).
 */
export function evaluatePlan(plan, bars, sessionDate) {
  if (!plan) return null;
  const after = (bars || []).filter((b) => b.date > sessionDate);
  if (!after.length) return { status: 'pending', note: 'No sessions since the plan yet.' };
  let entered = null;
  for (const b of after) {
    if (!entered) {
      const hit = plan.entry.type === 'buy-stop' ? (b.high ?? b.close) >= plan.entry.low : (b.low ?? b.close) <= plan.entry.high && (b.high ?? b.close) >= plan.entry.low;
      if (!hit) continue;
      entered = b.date;
      // On the entry day itself, check only the stop (conservative).
      if ((b.low ?? b.close) <= plan.stop) return { status: 'stopped', entered, exitDate: b.date, note: 'Entered and hit the stop the same session.' };
      continue;
    }
    const stopHit = (b.low ?? b.close) <= plan.stop;
    const t1Hit = (b.high ?? b.close) >= plan.targets[0].price;
    if (stopHit) return { status: 'stopped', entered, exitDate: b.date, note: t1Hit ? 'Stop and target 1 both inside this day\'s range; stop assumed first.' : 'Stop hit.' };
    if (t1Hit) return { status: 'target1', entered, exitDate: b.date, note: 'Target 1 reached.' };
  }
  return entered ? { status: 'open', entered, note: `Entered ${entered}; neither stop nor target 1 reached yet.` } : { status: 'not-entered', note: 'Price never reached the entry range.' };
}

export function sessionNote(now) {
  const open = isMarketOpen(now);
  const p = dublinParts(now);
  const weekend = p.weekday === 'Sat' || p.weekday === 'Sun';
  if (open) return 'The market is open now. This plan uses the previous session\'s close; refresh after about 18:00 for today\'s close.';
  if (!weekend && p.minutes < 8 * 60) return 'Before the open: the plan uses the last completed session\'s close.';
  return null;
}

export { previousTradingDay };
