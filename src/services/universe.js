import fs from 'node:fs';

export const GROUPS = {
  'euronext-dublin': 'Listed on Euronext Dublin (XDUB)',
  'irish-other-exchange': 'Irish companies listed on other exchanges',
};

export function seedUniverse(db, file) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM instruments').get().n;
  if (count > 0) return 0;
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ins = db.prepare(`INSERT INTO instruments (id, grp, ticker, name, exchange, mic, currency, isin, provider_symbol, stamp_duty, watch, verification, official_url, ir_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const i of cfg.instruments) addInstrument(db, i, ins);
  return cfg.instruments.length;
}

export function addInstrument(db, i, stmt) {
  const grp = i.group || 'euronext-dublin';
  if (!GROUPS[grp]) throw new Error(`Unknown group ${grp}`);
  if (!i.ticker || !i.name) throw new Error('ticker and name are required');
  const isXdub = grp === 'euronext-dublin';
  const ticker = String(i.ticker).toUpperCase().trim();
  const id = `${isXdub ? 'XDUB' : (i.mic || 'OTHER')}:${ticker}`;
  (stmt || db.prepare(`INSERT INTO instruments (id, grp, ticker, name, exchange, mic, currency, isin, provider_symbol, stamp_duty, watch, verification, official_url, ir_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)).run(
    id, grp, ticker, String(i.name).trim(),
    isXdub ? 'Euronext Dublin' : (i.exchange || 'Other exchange'),
    isXdub ? 'XDUB' : (i.mic || null),
    (i.currency || 'EUR').toUpperCase(), i.isin || null,
    i.providerSymbol || (isXdub ? `${ticker}.IR` : null),
    i.stampDuty === false ? 0 : 1, i.watch === false ? 0 : 1,
    i.verification || 'Added manually — unverified',
    isXdub ? `https://live.euronext.com/en/search_instruments/${encodeURIComponent(i.isin || ticker)}` : (i.officialUrl || null),
    i.irUrl || null,
  );
  return id;
}

export const listInstruments = (db) => db.prepare('SELECT * FROM instruments ORDER BY grp, ticker').all();
export const getInstrument = (db, id) => db.prepare('SELECT * FROM instruments WHERE id = ?').get(id);

/** Compare the universe with the provider's IR exchange list. Does not modify anything. */
export function compareWithProvider(instruments, providerRows) {
  const byCode = new Map(providerRows.map((r) => [String(r.code).toUpperCase(), r]));
  const checked = instruments.filter((i) => i.grp === 'euronext-dublin').map((i) => {
    const code = String(i.provider_symbol || '').replace(/\.IR$/i, '').toUpperCase();
    const hit = byCode.get(code);
    return { id: i.id, ticker: i.ticker, name: i.name, found: !!hit, providerName: hit?.name ?? null, providerType: hit?.type ?? null, providerCurrency: hit?.currency ?? null, providerIsin: hit?.isin ?? null };
  });
  const known = new Set(checked.map((c) => String(instruments.find((i) => i.id === c.id).provider_symbol || '').replace(/\.IR$/i, '').toUpperCase()));
  const candidates = providerRows
    .filter((r) => r.type === 'Common Stock' && !known.has(String(r.code).toUpperCase()))
    .map((r) => ({ code: r.code, name: r.name, currency: r.currency, isin: r.isin }));
  return { checked, candidates };
}
