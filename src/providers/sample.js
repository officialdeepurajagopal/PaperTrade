// SAMPLE provider: deterministic, generated data for offline demos and tests.
// Every value it returns carries sample: true and the UI labels it "SAMPLE — NOT REAL MARKET DATA".
// It never generates news, because invented headlines could be mistaken for real reporting.
import { lastCompletedSession, previousTradingDay } from '../lib/freshness.js';

function seeded(str) {
  let h = 2166136261;
  for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 1_000_000) / 1_000_000; };
}

export function createSampleProvider({ now = () => new Date(), days = 260 } = {}) {
  const source = { name: 'Sample generator', url: null, note: 'Generated test data. Not real market data.' };
  function history(symbol) {
    const rnd = seeded(symbol);
    const dates = [];
    let d = lastCompletedSession(now());
    for (let i = 0; i < days; i++) { dates.unshift(d); d = previousTradingDay(d); }
    let px = 2 + rnd() * 60;
    const drift = (rnd() - 0.45) * 0.002;
    return dates.map((date) => {
      const open = px;
      px = Math.max(0.05, px * (1 + drift + (rnd() - 0.5) * 0.035));
      const high = Math.max(open, px) * (1 + rnd() * 0.01);
      const low = Math.min(open, px) * (1 - rnd() * 0.01);
      const r = (x) => Math.round(x * 1000) / 1000;
      return { date, open: r(open), high: r(high), low: r(low), close: r(px), adjClose: r(px), volume: Math.round(20000 + rnd() * 800000) };
    });
  }
  return {
    id: 'sample',
    label: 'SAMPLE data (generated — not real)',
    priceKind: 'eod',
    delayMinutes: null,
    sample: true,
    source,
    callCost: { quote: 0, history: 0, news: 0, symbols: 0 },
    async getQuote(symbol) {
      const h = history(symbol);
      const last = h[h.length - 1];
      const prev = h[h.length - 2];
      return {
        price: last.close,
        asOf: new Date(`${last.date}T16:30:00Z`).toISOString(),
        kind: 'eod', delayMinutes: null,
        open: last.open, high: last.high, low: last.low,
        prevClose: prev.close, change: +(last.close - prev.close).toFixed(4),
        changePct: +(((last.close - prev.close) / prev.close) * 100).toFixed(2),
        volume: last.volume, source, sample: true,
      };
    },
    async getHistory(symbol) { return history(symbol); },
    async getNews() { return []; },
    async listExchangeSymbols() { return []; },
  };
}
