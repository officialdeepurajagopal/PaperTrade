import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { seedUniverse } from './services/universe.js';
import { createEodhdProvider } from './providers/eodhd.js';
import { createSampleProvider } from './providers/sample.js';
import { createFxProvider } from './providers/fx.js';
import { createNoneProvider } from './services/marketData.js';
import { createAnthropicClient } from './providers/anthropic.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Load .env without a dependency (KEY=VALUE lines). Real environment variables win.
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const env = process.env;
const choice = (env.DATA_PROVIDER || (env.EODHD_API_KEY ? 'eodhd' : 'none')).toLowerCase();
let provider;
if (choice === 'eodhd' && !env.EODHD_API_KEY) {
  console.warn('⚠ DATA_PROVIDER=eodhd but EODHD_API_KEY is empty: running with no data provider. Add your key to .env and restart.');
  provider = createNoneProvider();
} else if (choice === 'eodhd') provider = createEodhdProvider({ apiKey: env.EODHD_API_KEY, delayMinutes: Number(env.EODHD_DELAY_MINUTES || 20) });
else if (choice === 'sample') provider = createSampleProvider();
else provider = createNoneProvider();

const db = openDb(env.DB_PATH || path.join(root, 'data', 'paperdesk.sqlite'));
seedUniverse(db, path.join(root, 'config', 'universe.json'));

const ai = env.ANTHROPIC_API_KEY
  ? createAnthropicClient({ apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', maxSearches: Number(env.PICKS_MAX_SEARCHES || 10) })
  : null;

const app = createApp({
  ai, picksTradeSizeEur: Number(env.PICKS_TRADE_SIZE_EUR || 1000),
  db, provider,
  fx: env.FX_ENABLED === 'false' ? null : createFxProvider(),
  dailyBudget: env.API_DAILY_BUDGET ? Number(env.API_DAILY_BUDGET) : (choice === 'eodhd' ? 18 : Infinity),
  newsEnabled: env.NEWS_ENABLED !== 'false',
  liveQuotes: env.LIVE_QUOTES !== 'false',
});

const port = Number(env.PORT || 3000);
const host = env.HOST || '127.0.0.1';
app.listen(port, host, () => {
  console.log(`Irish Paper Desk running at http://${host}:${port}`);
  console.log(`Data provider: ${provider.label}${provider.sample ? '  ⚠ SAMPLE DATA — NOT REAL' : ''}`);
  console.log(`AI trade ideas: ${ai ? `on (${ai.model}, up to ${ai.maxSearches} web searches per refresh)` : 'off (set ANTHROPIC_API_KEY in .env)'}`);
});
