// Runs the AI picks job in the background so the browser can poll for progress.
import { PICKS_SCHEMA_TABLE, SYSTEM_PROMPT, buildPacket, buildPrompt, extractJson, validatePlan, evaluatePlan, sessionNote } from './picks.js';

export function createPicksRunner({ db, md, ai, listInstruments, getCosts, now = () => new Date(), defaultTradeSizeEur = 1000 }) {
  db.exec(PICKS_SCHEMA_TABLE);
  // A run left "running" by a previous server process can never finish.
  db.prepare("UPDATE picks_runs SET status = 'error', error = 'Interrupted: the server was restarted during this run.' WHERE status = 'running'").run();
  let current = null;

  const row = (r) => (r ? {
    id: r.id, createdAt: r.created_at, finishedAt: r.finished_at, status: r.status, model: r.model,
    sessionDate: r.session_date, tradeSizeEur: r.trade_size_eur, error: r.error,
    usage: r.usage ? JSON.parse(r.usage) : null, costUsd: r.cost_usd,
    result: r.result ? JSON.parse(r.result) : null,
  } : null);

  async function collect() {
    const insts = listInstruments().filter((i) => i.watch && i.grp === 'euronext-dublin');
    const rows = [];
    for (const inst of insts) {
      let bars = [];
      try { bars = (await md.history(inst)).data || []; } catch { /* reported via quote freshness */ }
      const quoteInfo = await md.quote(inst, { hist: { data: bars } });
      rows.push({ inst, bars, quoteInfo });
    }
    return { insts, rows };
  }

  async function execute(id, tradeSizeEur) {
    const started = now();
    try {
      const { insts, rows } = await collect();
      if (!rows.length) throw new Error('No watched Euronext Dublin stocks. Enable some under Sources & settings.');
      const packet = buildPacket({ rows, now: started });
      if (!packet.stocks.some((s) => s.priceUsable)) throw new Error('No current price data for any watched stock, so no plan can be checked. Check the data provider and API budget.');
      db.prepare('UPDATE picks_runs SET session_date = ? WHERE id = ?').run(packet.lastCompletedSession, id);
      const research = await ai.research({ system: SYSTEM_PROMPT, prompt: buildPrompt(packet) });
      const plan = extractJson(research.finalText || research.fullText);
      const result = validatePlan({ plan, packet, research, instruments: insts, costs: getCosts(), tradeSizeEur });
      result.sessionNote = sessionNote(started);
      result.packetSummary = packet.stocks.map((s) => ({ ticker: s.ticker, lastPrice: s.lastPrice, priceTime: s.priceTime, priceStatus: s.priceStatus }));
      result.research = { queries: research.queries, sourcesSeen: research.searchResults.length, searchErrors: research.searchErrors, stopReason: research.stopReason };
      db.prepare("UPDATE picks_runs SET status = 'done', finished_at = ?, result = ?, usage = ?, cost_usd = ? WHERE id = ?")
        .run(now().toISOString(), JSON.stringify(result), JSON.stringify(research.usage), research.costUsd, id);
    } catch (e) {
      db.prepare("UPDATE picks_runs SET status = 'error', finished_at = ?, error = ? WHERE id = ?").run(now().toISOString(), String(e.message || e).slice(0, 1000), id);
    } finally { current = null; }
  }

  function start({ tradeSizeEur } = {}) {
    if (!ai) throw Object.assign(new Error('AI picks are not configured. Add ANTHROPIC_API_KEY to .env and restart.'), { code: 'not_configured' });
    if (current) return { id: current, alreadyRunning: true };
    const size = Number(tradeSizeEur) > 0 ? Math.min(Number(tradeSizeEur), 1e7) : defaultTradeSizeEur;
    const r = db.prepare("INSERT INTO picks_runs (created_at, status, model, trade_size_eur) VALUES (?, 'running', ?, ?)").run(now().toISOString(), ai.model, String(size));
    current = Number(r.lastInsertRowid);
    const id = current;
    execute(id, size); // not awaited: the browser polls
    return { id, alreadyRunning: false };
  }

  const get = (id) => row(db.prepare('SELECT * FROM picks_runs WHERE id = ?').get(Number(id)));
  const latest = () => row(db.prepare("SELECT * FROM picks_runs WHERE status = 'done' ORDER BY id DESC LIMIT 1").get());
  const lastAttempt = () => row(db.prepare('SELECT * FROM picks_runs ORDER BY id DESC LIMIT 1').get());

  /** Past runs with each buy plan scored against later daily bars (uses cached history). */
  async function history(limit = 15) {
    const runs = db.prepare("SELECT * FROM picks_runs WHERE status = 'done' ORDER BY id DESC LIMIT ?").all(limit).map(row);
    const instById = new Map(listInstruments().map((i) => [i.id, i]));
    const barsCache = new Map();
    const barsFor = async (id) => {
      if (barsCache.has(id)) return barsCache.get(id);
      let bars = []; const inst = instById.get(id);
      if (inst) { try { bars = (await md.history(inst)).data || []; } catch { /* leave empty */ } }
      barsCache.set(id, bars); return bars;
    };
    const out = [];
    for (const run of runs) {
      const buys = [];
      for (const p of run.result?.picks || []) {
        if (p.action !== 'buy' || !p.plan) continue;
        buys.push({ ticker: p.ticker, conviction: p.conviction, entry: p.plan.entry, stop: p.plan.stop, target1: p.plan.targets[0]?.price, outcome: evaluatePlan(p.plan, await barsFor(p.instrumentId), run.sessionDate) });
      }
      out.push({ id: run.id, createdAt: run.createdAt, sessionDate: run.sessionDate, model: run.model, costUsd: run.costUsd, buyCount: buys.length, buys });
    }
    return out;
  }

  return { start, get, latest, lastAttempt, history, isRunning: () => current };
}
