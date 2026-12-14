// Market data access with SQLite caching, a local daily call budget, and graceful fallback.
// If the provider fails, the last cached response is returned with a warning; its own timestamp
// then decides (via freshness.js) whether it can be shown as current. Usually it cannot.
import { ProviderError } from '../providers/http.js';
import { classifyQuote, lastCompletedSession } from '../lib/freshness.js';

export const TTL = { quote: 5 * 60e3, history: 6 * 3600e3, news: 30 * 60e3, symbols: 24 * 3600e3, fx: 6 * 3600e3 };

export function createNoneProvider() {
  const err = () => { throw new ProviderError('No market-data provider configured. Set EODHD_API_KEY (or DATA_PROVIDER=sample for a demo with generated data).', { code: 'not_configured' }); };
  return { id: 'none', label: 'Not configured', priceKind: null, sample: false, source: null, callCost: {}, getQuote: err, getHistory: err, getNews: err, listExchangeSymbols: err };
}

export function createMarketData({ db, provider, fx, now = () => new Date(), dailyBudget = Infinity, liveQuotes = true }) {
  const day = () => now().toISOString().slice(0, 10);
  const usage = () => db.prepare('SELECT calls FROM api_usage WHERE provider = ? AND day = ?').get(provider.id, day())?.calls ?? 0;
  const spend = (n) => db.prepare('INSERT INTO api_usage (provider, day, calls) VALUES (?, ?, ?) ON CONFLICT(provider, day) DO UPDATE SET calls = calls + excluded.calls').run(provider.id, day(), n);

  // isComplete(data): optional check that cached data is still the newest that can exist.
  // If it fails, the cache is refreshed early (but not more than every 30 min).
  async function cached(key, ttl, cost, fetcher, isComplete = null) {
    const fullKey = `${provider.id}:${key}`;
    const row = db.prepare('SELECT payload, fetched_at FROM cache WHERE key = ?').get(fullKey);
    const age = row ? now().getTime() - row.fetched_at : Infinity;
    const outdated = row && isComplete && age > 30 * 60e3 && !isComplete(JSON.parse(row.payload));
    if (row && age < ttl && !outdated) return { data: JSON.parse(row.payload), fetchedAt: new Date(row.fetched_at).toISOString(), fromCache: true, warning: null };
    const fallback = (err) => {
      if (row) return { data: JSON.parse(row.payload), fetchedAt: new Date(row.fetched_at).toISOString(), fromCache: true, warning: `${err.message}. Showing cached data fetched ${new Date(row.fetched_at).toISOString()}.`, errorCode: err.code };
      throw err;
    };
    if (cost > 0 && usage() + cost > dailyBudget) {
      return fallback(new ProviderError(`Local daily API budget (${dailyBudget} calls) reached`, { code: 'budget' }));
    }
    try {
      const data = await fetcher();
      if (cost > 0) spend(cost);
      db.prepare('INSERT INTO cache (key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at')
        .run(fullKey, JSON.stringify(data), now().getTime());
      return { data, fetchedAt: now().toISOString(), fromCache: false, warning: null };
    } catch (e) {
      if (cost > 0 && e.code !== 'network') spend(cost);
      return fallback(e);
    }
  }

  const sym = (inst) => inst.provider_symbol || inst.ticker;

  async function history(inst) {
    const from = new Date(now().getTime() - 400 * 864e5).toISOString().slice(0, 10);
    const hasLatestSession = (bars) => Array.isArray(bars) && bars.length > 0 && bars[bars.length - 1].date >= lastCompletedSession(now());
    return cached(`eod:${sym(inst)}`, TTL.history, provider.callCost?.history ?? 1, () => provider.getHistory(sym(inst), { from }), hasLatestSession);
  }

  /** Latest quote with freshness. Falls back to the last EOD bar when the live quote is unavailable. */
  async function quote(inst, { hist } = {}) {
    const warnings = [];
    let q = null;
    if (liveQuotes) try {
      const r = await cached(`quote:${sym(inst)}`, TTL.quote, provider.callCost?.quote ?? 1, () => provider.getQuote(sym(inst)));
      q = r.data; if (r.warning) warnings.push(r.warning);
    } catch (e) { warnings.push(`Quote unavailable: ${e.message}`); }
    if (!q || q.price == null) {
      try {
        const h = hist || (await history(inst));
        const bars = h.data || [];
        if (bars.length) {
          const last = bars[bars.length - 1];
          const prev = bars[bars.length - 2];
          q = {
            price: last.close, asOf: new Date(`${last.date}T16:30:00Z`).toISOString(), kind: 'eod', delayMinutes: null,
            open: last.open, high: last.high, low: last.low, volume: last.volume,
            prevClose: prev ? prev.close : null,
            change: prev ? +(last.close - prev.close).toFixed(6) : null,
            changePct: prev ? +(((last.close - prev.close) / prev.close) * 100).toFixed(2) : null,
            source: provider.source, sample: provider.sample,
          };
          warnings.push(liveQuotes ? 'Live quote unavailable; using the last end-of-day close instead.' : 'Live quotes are switched off (LIVE_QUOTES=false); showing the last end-of-day close.');
        }
      } catch (e) { warnings.push(`History unavailable: ${e.message}`); }
    }
    const freshness = classifyQuote(q, now());
    return { quote: q, freshness, warnings, currency: inst.currency };
  }

  async function news(inst, limit = 10) {
    return cached(`news:${sym(inst)}:${limit}`, TTL.news, provider.callCost?.news ?? 5, () => provider.getNews(sym(inst), { limit }));
  }

  async function fxToEur(ccy) {
    if (!ccy || ccy.toUpperCase() === 'EUR') return null;
    if (!fx) return null;
    try {
      const r = await cached(`fx:${ccy}`, TTL.fx, 0, () => fx.rateToEur(ccy));
      return r.data;
    } catch { return null; }
  }

  async function exchangeSymbols() {
    return cached('symbols:IR', TTL.symbols, provider.callCost?.symbols ?? 1, () => provider.listExchangeSymbols());
  }

  return { provider, history, quote, news, fxToEur, exchangeSymbols, usage, dailyBudget, liveQuotes };
}
