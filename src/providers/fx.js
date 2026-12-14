// ECB reference FX rates via Frankfurter (https://frankfurter.dev), free, no API key.
// Reference rates are published once per ECB working day (~16:00 CET); they are not executable rates.
import { getJson } from './http.js';

export function createFxProvider({ fetchImpl, baseUrl = 'https://api.frankfurter.dev/v1' } = {}) {
  return {
    id: 'frankfurter-ecb',
    async rateToEur(ccy) {
      const c = ccy.toUpperCase() === 'GBX' ? 'GBP' : ccy.toUpperCase();
      if (c === 'EUR') return { rate: '1', date: null, source: 'identity' };
      const r = await getJson(`${baseUrl}/latest?base=${encodeURIComponent(c)}&symbols=EUR`, { fetchImpl });
      const rate = r && r.rates && r.rates.EUR;
      if (typeof rate !== 'number' || !(rate > 0)) throw new Error(`No EUR rate for ${c}`);
      return { rate: String(rate), date: r.date || null, source: 'ECB reference rate via Frankfurter' };
    },
  };
}
