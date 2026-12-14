// EODHD adapter (https://eodhd.com). Documented endpoints only:
//  - /api/real-time/{SYMBOL}      live (delayed 15–20 min) quote
//  - /api/eod/{SYMBOL}            end-of-day history
//  - /api/news?s={SYMBOL}         news articles (aggregated; mostly English-language financial press)
//  - /api/exchange-symbol-list/IR list of symbols EODHD carries for the Irish exchange (XDUB)
// EODHD states its data is not guaranteed real-time or accurate and is partly sourced from aggregators.
import { getJson, ProviderError } from './http.js';

const BASE = 'https://eodhd.com/api';
const NA = (v) => (v === 'NA' || v === null || v === undefined || v === '' ? null : v);
const num = (v) => { const x = NA(v); if (x === null) return null; const n = Number(x); return Number.isFinite(n) ? n : null; };

export function createEodhdProvider({ apiKey, fetchImpl, delayMinutes = 20 } = {}) {
  if (!apiKey) throw new Error('EODHD_API_KEY is required for the EODHD provider');
  const call = (pathAndQuery) => {
    const sep = pathAndQuery.includes('?') ? '&' : '?';
    return getJson(`${BASE}${pathAndQuery}${sep}api_token=${encodeURIComponent(apiKey)}&fmt=json`, { fetchImpl, redact: [apiKey, encodeURIComponent(apiKey)] });
  };
  const source = { name: 'EODHD', url: 'https://eodhd.com', note: 'Delayed 15–20 min; aggregated, not a direct exchange feed.' };

  return {
    id: 'eodhd',
    label: 'EODHD (delayed quotes + end-of-day)',
    priceKind: 'delayed',
    delayMinutes,
    sample: false,
    source,
    callCost: { quote: 1, history: 1, news: 5, symbols: 1 },

    async getQuote(symbol) {
      const r = await call(`/real-time/${encodeURIComponent(symbol)}`);
      return parseRealtime(r, { delayMinutes, source });
    },

    async getHistory(symbol, { from } = {}) {
      const q = from ? `?from=${from}` : '';
      const rows = await call(`/eod/${encodeURIComponent(symbol)}${q}`);
      return parseEod(rows);
    },

    async getNews(symbol, { limit = 10 } = {}) {
      const rows = await call(`/news?s=${encodeURIComponent(symbol)}&limit=${limit}`);
      return parseNews(rows);
    },

    async listExchangeSymbols() {
      const rows = await call('/exchange-symbol-list/IR');
      if (!Array.isArray(rows)) throw new ProviderError('Unexpected symbol list payload', { code: 'bad_payload' });
      return rows.map((r) => ({ code: r.Code, name: r.Name, exchange: r.Exchange, currency: r.Currency, type: r.Type, isin: NA(r.Isin) }));
    },
  };
}

export function parseRealtime(r, { delayMinutes, source }) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new ProviderError('Unexpected quote payload', { code: 'bad_payload' });
  const ts = num(r.timestamp);
  const price = num(r.close);
  return {
    price,
    asOf: ts ? new Date(ts * 1000).toISOString() : null,
    kind: 'delayed',
    delayMinutes,
    open: num(r.open), high: num(r.high), low: num(r.low),
    prevClose: num(r.previousClose), change: num(r.change), changePct: num(r.change_p),
    volume: num(r.volume),
    source,
    sample: false,
  };
}

export function parseEod(rows) {
  if (!Array.isArray(rows)) throw new ProviderError('Unexpected history payload', { code: 'bad_payload' });
  return rows
    .map((r) => ({ date: r.date, open: num(r.open), high: num(r.high), low: num(r.low), close: num(r.close), adjClose: num(r.adjusted_close), volume: num(r.volume) }))
    .filter((r) => r.date && r.close !== null && r.close > 0)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function parseNews(rows) {
  if (!Array.isArray(rows)) throw new ProviderError('Unexpected news payload', { code: 'bad_payload' });
  return rows
    .filter((r) => r && r.title && r.link)
    .map((r) => {
      let publisher = 'Unknown publisher';
      try { publisher = new URL(r.link).hostname.replace(/^www\./, ''); } catch { /* keep default */ }
      const t = r.date ? new Date(r.date) : null;
      return {
        title: String(r.title),
        url: String(r.link),
        publisher,
        publishedAt: t && !Number.isNaN(t.getTime()) ? t.toISOString() : null,
        excerpt: r.content ? String(r.content).replace(/\s+/g, ' ').slice(0, 280) : '',
        symbols: Array.isArray(r.symbols) ? r.symbols : [],
        sentiment: r.sentiment && typeof r.sentiment.polarity === 'number' ? { polarity: r.sentiment.polarity, label: 'Provider-computed sentiment' } : null,
        via: 'EODHD news API',
      };
    });
}
