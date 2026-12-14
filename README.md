# Irish Paper Desk

A local web app for researching shares listed on **Euronext Dublin** and testing ideas with **paper trades**.

> **Research and simulation only.** This app does not give financial advice. It cannot place real orders, has no broker connection, and its scenarios are hypothetical. They are not predictions, and fills at the shown prices are not guaranteed.

## Quick start

Requires **Node.js 22.13+**. It uses the built-in `node:sqlite`, so there is no native build step.

```bash
npm install
cp .env.example .env        # then add your EODHD key
npm start                   # http://127.0.0.1:3000
npm test                    # 47 tests, all offline, no live prices
npm run demo                # interface demo with GENERATED sample data (red banner)
```

Without a key, the app still runs. Prices show as **"No price"**, scenarios show **"No setup"**, and the paper portfolio and calculator still work with prices you type in.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `DATA_PROVIDER` | `eodhd` if a key is set, else `none` | `eodhd`, `sample` (generated demo data) or `none` |
| `EODHD_API_KEY` | — | Server-side only. Never sent to the browser. |
| `EODHD_DELAY_MINUTES` | `20` | The quote delay EODHD documents; used by the freshness check |
| `API_DAILY_BUDGET` | `18` for EODHD | The app's own cap on calls per day. Once it's reached, it serves cached data or shows an error |
| `NEWS_ENABLED` | `true` | News costs 5 calls per stock on EODHD |
| `LIVE_QUOTES` | `true` | `false` = use end-of-day closes only (saves 1 call per stock) |
| `FX_ENABLED` | `true` | ECB reference rates, only needed for non-EUR instruments |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Local only by default |
| `DB_PATH` | `data/paperdesk.sqlite` | SQLite file |
| `ANTHROPIC_API_KEY` | — | Turns on the Trade ideas page. Server-side only |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Model used for the research |
| `PICKS_MAX_SEARCHES` | `10` | Web-search cap per refresh |
| `PICKS_TRADE_SIZE_EUR` | `1000` | Default sizing for ideas |

**On the free EODHD plan (20 calls a day):** set `NEWS_ENABLED=false` and `LIVE_QUOTES=false`, and watch at most about 8 stocks. Each needs 1 history call, and the cache keeps the data for 6 hours. With everything turned on, 12 stocks need about 84 calls per refresh. That needs a paid plan.

## Data sources and their limits

| Data | Source | Timeliness | Notes |
|---|---|---|---|
| Quotes | EODHD `/api/real-time/{SYM}.IR` | **Delayed 15–20 min**, never real-time | EODHD says its data comes from aggregators, not the exchange feed directly |
| Daily history | EODHD `/api/eod/{SYM}.IR` | **End-of-day** | Free plan: 1 year of history |
| News | EODHD `/api/news?s={SYM}.IR` | Varies | Mostly English-language financial press. Coverage of Irish small caps is thin. The publisher is taken from the article's domain |
| Exchange symbol list | EODHD `/api/exchange-symbol-list/IR` | Daily | Used only by "Check universe against provider". Nothing is added automatically |
| FX | Frankfurter (ECB reference rates) | Daily, about 16:00 CET | Not executable rates |
| Official announcements (RNS) | Euronext Dublin, company IR sites | Real-time | **Linked, not scraped.** Reusing Euronext market data needs a licence |

How provider choices were checked (December 2026):

- **EODHD** lists the Irish exchange (code `IR`, MIC XDUB). Its free plan gives 20 calls a day, 1 year of end-of-day history, 15-minute-delayed live data and news. Personal paid plans start at $19.99 a month for 100,000 calls a day. Check its Terms & Conditions for your use.
- **Twelve Data** offers Euronext Dublin as **end-of-day only**, on its paid Grow plan.
- **Real-time Euronext Dublin data** is only available through licensed redistributors (for example ICE Data Services). That needs a paid, licensed feed.

## How it works

### Instrument universe (`config/universe.json`, editable in *Sources & settings*)
- **Euronext Dublin (XDUB)** is the main group. Each instrument shows its exchange, ticker, name, currency, ISIN (when verified) and data delay.
- **Irish companies listed on other exchanges** are a separate group. They are never mixed into the XDUB list.
- The seed list is a starting point. Eight entries were confirmed in EODHD's IR list; the other four are marked *Unverified*. Click **Check universe against provider**, and compare with the [official Euronext Dublin list](https://live.euronext.com/en/markets/dublin/equities/list).

### Freshness (`src/lib/freshness.js`)
Every price gets one of these labels: `delayed`, `eod`, `stale`, `missing` or `invalid`. The check uses Euronext Dublin trading hours (Mon–Fri 08:00–16:30, Irish time):
- **Delayed:** while the market is open, a quote older than the stated delay plus 30 minutes is stale. When the market is closed, the quote must be from the latest session.
- **End-of-day:** one trading day of publication lag is allowed. Anything older is stale.
- **Missing or bad data:** no price, no timestamp, or a timestamp in the future means the price is not usable.
- Stale or missing prices are never used for scenarios. The calculator won't use them for "current value". The portfolio shows a red warning for any position valued at a stale price.
- **Exchange holidays aren't modelled.** On a holiday, data may be flagged stale, which errs on the safe side.

### Dashboard
For each watched stock, the dashboard shows:
- price, timestamp, delay badge and change;
- why the stock appears: price moved ±3%, news in the last 72 hours, within 2% of its 20-day high or low, or a rule-based setup matched;
- risks, and the latest news.

Cards are sorted by the number of these flags. That is not a ranking of expected returns.

**Data quality (0–100)** adds up points for:

| Component | Points |
|---|---|
| Price freshness | 40 |
| History depth | 20 |
| News coverage | 15 |
| Source type | 15 |
| Completeness | 10 |

Sample data is capped at "Low". The score says nothing about future price moves.

The **stock detail** page splits **verified facts** (each with a source and timestamp) from **interpretation** (this app's rules). It also lists catalysts (event-related headlines with links) and risks.

### Trade scenarios (`src/services/analysis.js`)
Scenarios are long-only. Two transparent rules use daily data:
- **Breakout watch:**
  - *Conditions:* price is above the 50-day average and within 2% of the prior 20-day high.
  - *Levels:* entry above that high, stop at the high minus 1.5×ATR(14), target at 2R.
- **Trend pullback:**
  - *Conditions:* the 20-day average is above the 50-day average, and price is near the 20-day average.
  - *Levels:* entry from the current price down to −0.5×ATR, stop at entry minus 2×ATR, target at 2R.

The app shows **"No setup"** if the price is stale or missing, there are fewer than 60 daily bars, the history is too old, an FX rate is missing, or neither rule matches.

Each level comes with its reasoning, the move needed in %, and cash P/L after costs. By default this uses about €1,000 worth of shares; you can enter your own number. The data timestamps used are shown too. Stamp duty plus costs mean a "2R" price target is usually less than 2:1 after costs.

### Paper trading (`src/services/paper.js`, SQLite)
- You can open, edit, partly or fully close, and delete positions. Each has a share count, entry price, date and time, and notes.
- **Cash is always recalculated from the positions:** starting cash − every entry cost + every exit proceed. It is never kept as a running total, so edits and deletions can't put the balance out of step.
- **Partial closes** split the cost basis pro rata. The remainder keeps the leftover cents, so the totals always add up exactly.
- **Open positions** are valued at estimated *net* sale proceeds, after spread, slippage and commission. Positions without a valid price are left out of portfolio value and flagged.
- Every action is recorded in the activity log.

### Persistence
Everything lives in one SQLite file (`data/paperdesk.sqlite`): instruments, settings, positions, the activity log, the API response cache and API usage counters. To start again, delete the file; it is git-ignored. To back up, copy the file while the server is stopped.

## Calculation assumptions (configurable in *Paper portfolio → Simulation settings*)
- **Commission** = fixed + % of order value, with a minimum. It is charged on both the buy and the sell. Default: €0.
- **Spread**, in bps: half is paid on each side, measured from the quoted (last) price. Default: 0.
- **Slippage**, in bps: an adverse move on every fill. Default: 0.
- **Irish stamp duty:** 1% of the purchase consideration, on buys only. It is switched on for each instrument where the issuer is Irish-incorporated. Check this per stock.
- **Exact arithmetic:** the app uses BigInt fixed-point decimals (8 dp). Money is rounded to the cent, half away from zero, for each component.
- **Currency:** non-EUR prices are converted with the ECB reference rate, and the rate date is shown. GBX (pence) is converted to GBP first. If there's no rate, the app shows an error instead of guessing.
- **Share counts** must be whole numbers.
- **Not modelled:** CGT and other taxes, dividends, FX fees, financing costs, partial fills and market impact beyond slippage.
- New cost settings apply to new trades and to exits. Existing entries keep the costs recorded when they were opened.

## What's incomplete or needs paid data
- **Real-time prices** need a licensed Euronext feed. EODHD's "live" data is delayed.
- **Full Irish regulatory announcements (RNS)** aren't ingested. You'd need a licensed news feed, or company RSS feeds where their terms allow it.
- **Fundamentals and the earnings calendar** need EODHD's Fundamentals plan.
- **Exchange holiday calendar:** not modelled.
- **ISINs** are not pre-filled; the provider check adds them where EODHD has them. The seed universe also needs your verification.
- **Short scenarios and more setups** aren't implemented.
- **Multi-user support and authentication** don't exist. The server binds to localhost by default, so don't expose it publicly.

## Trade ideas page (AI, optional)

Press **Refresh ideas** in the evening, after about 18:00 Irish time, so the day's close is in. Each refresh does the following:

1. **Collects the app's own data** for every watched Euronext Dublin stock: last close, averages, ATR, ranges and the last 10 closes.
2. **Sends that data to Claude** (`ANTHROPIC_MODEL`, default `claude-sonnet-5-5`) with the API's web search tool. Claude makes up to `PICKS_MAX_SEARCHES` searches, located to Dublin, for news from about the last 72 hours.
3. **Gets back one plan per stock:** buy, watch or avoid. Each buy has a thesis, entry range, stop, one to three profit-taking targets with the % to sell at each, exit rules, risks and news links.
4. **Checks every plan on the server before showing it.**
   - A buy is downgraded to watch if:
     - the price isn't current;
     - the entry is more than 4% from the last close;
     - the stop isn't below the entry, or is more than 15% below it;
     - a target isn't above the entry;
     - reward:risk to target 1 after costs is below 1.
   - Any news link that wasn't actually returned by a search is removed, and the page shows how many were removed.
   - Stocks Claude left out are listed as "watch".
5. **Sizes each buy** to your trade size, assuming you buy at the top of the entry range. Euro risk and reward include your configured fees and the 1% stamp duty.
6. **Saves the run** in SQLite. "How past ideas played out" scores earlier buys from later daily bars: not entered, open, target 1 hit, or stopped. When a stop and a target fall inside the same day, the stop is assumed to have come first.

Runs take about 1 to 3 minutes and continue in the background if you leave the page. The page shows the estimated cost of each run, from token and search usage at list prices.

Limits:
- The ideas are AI-generated research for the simulator, not advice.
- News coverage depends on what the searches find.
- Claude can misread articles. Check the linked sources.

## Project layout
```
src/lib/        money.js (exact decimals), costs.js (fees/P&L/FX), freshness.js
src/providers/  eodhd.js, sample.js, fx.js, http.js
src/services/   marketData.js (cache, budget, fallback), analysis.js, paper.js, universe.js
src/app.js      Express API; server.js loads .env and starts the server
public/         index.html, styles.css, app.js (no build step)
test/           node:test suites (money, costs, freshness, paper, providers, scenario/API)
config/         universe.json seed
```
