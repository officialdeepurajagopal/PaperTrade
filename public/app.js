// Irish Paper Desk — client. Plain ES modules, no build step. All server text is escaped before rendering.
const $ = (s, el = document) => el.querySelector(s);
const main = $('#main');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);
const link = (u, text) => { const s = safeUrl(u); return s ? `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(text)}<span class="sr-only"> (opens in new tab)</span></a>` : esc(text); };
const eur = (v) => (v == null ? '—' : `€${Number(v).toLocaleString('en-IE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const signed = (v, suffix = '') => (v == null ? '—' : `${Number(v) > 0 ? '+' : ''}${v}${suffix}`);
const cls = (v) => (v == null ? '' : Number(v) > 0 ? 'up' : Number(v) < 0 ? 'down' : '');
const dt = (iso) => (iso ? new Date(iso).toLocaleString('en-IE', { timeZone: 'Europe/Dublin', dateStyle: 'medium', timeStyle: 'short' }) + ' (Dublin)' : 'unknown time');
const dOnly = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IE', { timeZone: 'Europe/Dublin', dateStyle: 'medium' }) : '—');

let META = null;
let PREFILL = null;

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 3200);
}

function freshBadge(fr, sample) {
  if (!fr) return '';
  const s = sample ? '<span class="badge b-sample">SAMPLE</span> ' : '';
  return `${s}<span class="badge b-${esc(fr.status)}" title="${esc(fr.message)}">${esc(fr.label)}</span>`;
}

function errorState(e, retry) {
  return `<div class="card warnbox" role="alert"><strong>Could not load.</strong> ${esc(e.message)} ${retry ? '<button type="button" data-retry>Retry</button>' : ''}</div>`;
}

// ---------- Header ----------
async function loadMeta() {
  META = await api('/api/meta');
  $('#sampleBanner').hidden = !META.provider.sample;
  const m = META.market;
  $('#marketStatus').innerHTML = `<div><b>${esc(m.name)}</b> (${esc(m.mic)}) · ${m.open ? 'market open' : 'market closed'}</div>
    <div>Data: ${esc(META.provider.label)}${META.apiUsage.dailyBudget ? ` · API calls today ${META.apiUsage.today}/${META.apiUsage.dailyBudget}` : ''}</div>`;
}

// ---------- Dashboard ----------
async function viewDashboard() {
  main.innerHTML = `
    <div class="row"><div><h1>Daily research dashboard</h1>
      <p class="lede">Watched Euronext Dublin shares, sorted by how many attention flags each has. The flags explain why a stock is near the top. They do not rank expected returns.</p></div>
      <span class="spacer"></span>
      <label class="check small"><input type="checkbox" id="withNews" checked> Load news (EODHD charges 5 calls per stock)</label>
      <button type="button" id="refresh" class="primary">Refresh</button></div>
    <div id="dash" aria-busy="true"><div class="stock-list">${'<div class="skeleton"></div>'.repeat(6)}</div></div>`;
  const load = async () => {
    const box = $('#dash'); box.setAttribute('aria-busy', 'true');
    box.innerHTML = `<div class="stock-list">${'<div class="skeleton"></div>'.repeat(6)}</div>`;
    try {
      const d = await api(`/api/dashboard?news=${$('#withNews').checked ? 1 : 0}`);
      box.innerHTML = renderDashboard(d);
      loadMeta().catch(() => {});
    } catch (e) {
      box.innerHTML = errorState(e, true);
      $('[data-retry]', box)?.addEventListener('click', load);
    } finally { box.setAttribute('aria-busy', 'false'); }
  };
  $('#refresh').addEventListener('click', load);
  await load();
}

function renderDashboard(d) {
  if (!d.rows.length) return '<div class="card empty">No stocks are on your watch list. Add or re-enable some under <a href="#/sources">Sources &amp; settings</a>.</div>';
  const notConfigured = d.rows.every((r) => r.freshness.status === 'missing') && META?.provider.id === 'none';
  const top = notConfigured ? '<div class="card notebox" role="alert"><strong>No market-data provider is configured.</strong> Add <code>EODHD_API_KEY</code> to <code>.env</code> and restart the server. To try the interface with generated data, run <code>npm run demo</code>. Prices below are shown as unavailable instead of being guessed.</div><br>' : '';
  return `${top}<p class="small muted">Generated ${esc(dt(d.generatedAt))}.</p><div class="stock-list">${d.rows.map(stockCard).join('')}</div>`;
}

function stockCard(r) {
  const i = r.instrument; const q = r.quote;
  const price = q?.price != null ? `${esc(q.price)} <span class="small">${esc(i.currency)}</span>` : '<span class="muted">No price</span>';
  const chg = q?.changePct != null ? `<span class="${cls(q.changePct)}">${esc(signed(q.changePct, '%'))}</span>` : '';
  const stale = !r.freshness.usable ? `<div class="warnbox" role="alert">${esc(r.freshness.message)}</div>` : '';
  const sc = r.scenario;
  return `<article class="card stock" aria-labelledby="t-${esc(i.id)}">
    <header>
      <div><div class="tick" id="t-${esc(i.id)}">${esc(i.ticker)}</div><div class="nm">${esc(i.name)}</div>
        <div class="meta">${esc(i.exchange)} · ${esc(i.currency)}</div></div>
      <div class="px"><div class="p">${price}</div><div>${chg}</div>
        <div>${freshBadge(r.freshness, q?.sample)}</div>
        <div class="meta">${q?.asOf ? esc(dt(q.asOf)) : ''}</div></div>
    </header>
    ${stale}
    <div><h3>Why it's shown</h3><ul class="why">${r.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>
    ${r.risks.length ? `<div><h3>Risks / caveats</h3><ul>${r.risks.slice(0, 3).map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
    ${r.news.length ? `<div><h3>Latest news</h3><ul>${r.news.slice(0, 2).map((n) => `<li>${link(n.url, n.title)} <span class="src">· ${esc(n.publisher)} · ${esc(dOnly(n.publishedAt))}</span></li>`).join('')}</ul></div>` : ''}
    <footer>
      ${sc?.setup ? `<span class="badge b-setup">Scenario: ${esc(sc.label)}</span>` : '<span class="badge b-nosetup">No setup</span>'}
      <span class="badge b-${esc(r.quality.level)}" title="${esc(r.quality.note)}">Data quality ${esc(r.quality.level)} (${r.quality.score}/100)</span>
      <span class="spacer"></span>
      <a class="btn" href="#/stock/${encodeURIComponent(i.id)}">Details<span class="sr-only"> for ${esc(i.name)}</span></a>
    </footer>
  </article>`;
}

// ---------- Stock detail ----------
async function viewStock(id, qty) {
  main.innerHTML = '<p><a href="#/dashboard">← Dashboard</a></p><div class="skeleton" aria-busy="true"></div>';
  let r;
  try { r = await api(`/api/stocks/${encodeURIComponent(id)}${qty ? `?qty=${encodeURIComponent(qty)}` : ''}`); }
  catch (e) { main.innerHTML = `<p><a href="#/dashboard">← Dashboard</a></p>${errorState(e)}`; return; }
  const i = r.instrument; const q = r.quote; const sc = r.scenario;
  main.innerHTML = `
    <p><a href="#/dashboard">← Dashboard</a></p>
    <div class="row"><div><h1>${esc(i.name)} <span class="mono muted">${esc(i.ticker)}</span></h1>
      <p class="lede">${esc(i.exchange)} (${esc(i.mic || '')}) · ${esc(i.currency)} · ISIN ${esc(i.isin || 'not recorded')} · provider symbol <span class="mono">${esc(i.providerSymbol || '—')}</span>
      ${i.officialUrl ? ` · ${link(i.officialUrl, 'Euronext page / announcements')}` : ''}${i.irUrl ? ` · ${link(i.irUrl, 'Investor relations')}` : ''}</p></div>
      <span class="spacer"></span>
      <button type="button" id="toPaper">Paper-trade this</button>
      <button type="button" id="toCalc">Open in calculator</button>
    </div>
    <div class="grid kpis">
      <div class="card kpi"><div class="label">Latest price</div><div class="value">${q?.price != null ? esc(q.price) : '—'} <span class="small">${esc(i.currency)}</span></div>
        <div class="hint">${freshBadge(r.freshness, q?.sample)}</div><div class="hint">${esc(q?.asOf ? dt(q.asOf) : 'no timestamp')}</div></div>
      <div class="card kpi"><div class="label">vs previous close</div><div class="value ${cls(q?.changePct)}">${esc(signed(q?.changePct, '%'))}</div><div class="hint">prev close ${esc(q?.prevClose ?? '—')}</div></div>
      <div class="card kpi"><div class="label">Data quality</div><div class="value">${r.quality.score}<span class="small">/100</span></div><div class="hint"><span class="badge b-${esc(r.quality.level)}">${esc(r.quality.level)}</span> not a performance score</div></div>
      <div class="card kpi"><div class="label">Source</div><div class="value small">${esc(q?.source?.name || META?.provider.label || '—')}</div><div class="hint">${esc(q?.source?.note || '')}</div></div>
    </div>
    ${!r.freshness.usable ? `<div class="warnbox" role="alert"><strong>Price not current.</strong> ${esc(r.freshness.message)}</div><br>` : ''}
    ${r.warnings?.length ? `<div class="notebox">${r.warnings.map(esc).join('<br>')}</div><br>` : ''}
    <div class="cols-2">
      <section class="card"><h2>Price history (daily close)</h2>${chart(r.history, sc?.setup)}
        <p class="src">End-of-day closes from ${esc(META?.provider.source?.name || 'provider')}${r.history.length ? `, ${esc(r.history[0].date)} to ${esc(r.history[r.history.length - 1].date)}` : ''}.</p></section>
      <section class="card"><h2>Why it's on the dashboard</h2><ul class="why">${r.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
        <h3>Data quality breakdown</h3><table class="qparts"><tbody>${r.quality.parts.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.pts}/${p.max}</td><td class="small muted">${esc(p.note)}</td></tr>`).join('')}</tbody></table>
        <p class="small muted">${esc(r.quality.note)}</p></section>
    </div><br>
    <section class="card"><h2>Evidence summary</h2>
      <div class="cols-2">
        <div><h3>Verified facts (from sources)</h3><ul class="facts">${r.summary.facts.map((f) => `<li>${esc(f.text)} <span class="src">Source: ${esc(f.source)}${f.asOf ? `, ${esc(f.asOf.length > 10 ? dt(f.asOf) : f.asOf)}` : ''}</span></li>`).join('')}</ul></div>
        <div><h3>Interpretation (this app's rules)</h3>${r.summary.interpretation.length ? `<ul class="interp">${r.summary.interpretation.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p class="muted">Not enough data to interpret.</p>'}</div>
      </div>
      <div class="cols-2">
        <div><h3>Potential catalysts</h3>${r.catalysts.length ? `<ul>${r.catalysts.map((c) => `<li>${link(c.url, c.text)} <span class="src">${esc(c.publisher)} · ${esc(dOnly(c.publishedAt))}. ${esc(c.note)}</span></li>`).join('')}</ul>` : '<p class="muted small">No event-related headlines found in the last 14 days. Company announcements on Euronext Dublin may still exist: check the Euronext page linked above.</p>'}</div>
        <div><h3>Risks</h3>${r.risks.length ? `<ul>${r.risks.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p class="muted small">No rule-based risk flags. This does not mean the stock is low-risk.</p>'}</div>
      </div>
    </section><br>
    <section class="card" aria-labelledby="sc-h"><h2 id="sc-h">Hypothetical trade scenario</h2>${scenarioBlock(sc)}</section><br>
    <section class="card"><h2>News &amp; announcements</h2>
      ${r.news.length ? `<ul class="news">${r.news.map((n) => `<li>${link(n.url, n.title)}<div class="src">${esc(n.publisher)} · published ${esc(dt(n.publishedAt))} · via ${esc(n.via)}${n.sentiment ? ` · provider sentiment ${esc(n.sentiment.polarity.toFixed(2))} (automated)` : ''}</div>${n.excerpt ? `<div class="small muted">${esc(n.excerpt)}…</div>` : ''}</li>`).join('')}</ul>` : '<p class="muted">No news items returned by the provider. Coverage of Irish companies is limited.</p>'}
      ${r.newsWarning ? `<p class="notebox">${esc(r.newsWarning)}</p>` : ''}
      <p class="small muted">Official regulatory announcements (RNS) are published by Euronext Dublin and on company investor-relations sites. This app links to them but does not scrape them.</p>
    </section>`;
  $('#toPaper').addEventListener('click', () => { PREFILL = { instrumentId: i.id, entryPrice: r.freshness.usable ? q.price : '' }; location.hash = '#/paper'; });
  $('#toCalc').addEventListener('click', () => { PREFILL = { instrumentId: i.id, entryPrice: sc?.setup?.entry ?? (r.freshness.usable ? q.price : ''), exitPrice: sc?.setup?.target ?? '', stopPrice: sc?.setup?.stop ?? '' }; location.hash = '#/calc'; });
  $('#scQtyForm')?.addEventListener('submit', (ev) => { ev.preventDefault(); const v = $('#scQty').value; viewStock(id, v); });
}

function scenarioBlock(sc) {
  if (!sc) return '<p class="muted">Unavailable.</p>';
  if (!sc.setup) {
    return `<div class="infobox"><strong>No setup.</strong> <ul>${sc.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
      <p class="small muted">The app only shows a scenario when the data is sufficient and a rule matches.</p>`;
  }
  const s = sc.setup; const il = s.illustration;
  return `<p class="notebox"><strong>Hypothetical.</strong> ${esc(sc.disclaimer)}</p>
    <p><span class="badge b-setup">${esc(s.type)}</span> <span class="small muted">Based on price ${esc(dt(sc.dataAsOf.quote))} (${esc(sc.dataAsOf.quoteKind)}) and daily history to ${esc(sc.dataAsOf.history)}.</span></p>
    <div class="levels">
      <div class="level"><div class="k">Entry range</div><div class="v">${esc(s.entryRange[0])}–${esc(s.entryRange[1])}</div><div class="small muted">reference ${esc(s.entry)}</div></div>
      <div class="level"><div class="k">Profit-taking level</div><div class="v up">${esc(s.target)}</div><div class="small">${esc(signed(s.priceMovePct.target, '%'))} price move</div></div>
      <div class="level"><div class="k">Stop / invalidation</div><div class="v down">${esc(s.stop)}</div><div class="small">${esc(signed(s.priceMovePct.stop, '%'))} price move</div></div>
      <div class="level"><div class="k">Reward : risk (after costs)</div><div class="v">${esc(il.rewardToRisk ?? '—')}</div><div class="small muted">for ${esc(il.qty)} shares</div></div>
    </div>
    <h3>Reasoning for each level</h3><ul>${s.reasoning.map((x) => `<li><strong>${esc(x.level)}:</strong> ${esc(x.text)}</li>`).join('')}</ul>
    <h3>Conditions met</h3><ul>${s.conditions.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    <h3>Reward and risk in cash (incl. configured costs)</h3>
    <div class="table-wrap"><table><thead><tr><th>Case</th><th class="num">P/L €</th><th class="num">P/L %</th></tr></thead><tbody>
      <tr><td>Exit at profit-taking level</td><td class="num ${cls(il.rewardEur)}">${eur(il.rewardEur)}</td><td class="num ${cls(il.rewardPct)}">${esc(signed(il.rewardPct, '%'))}</td></tr>
      <tr><td>Exit at stop</td><td class="num ${cls(il.riskEur)}">${eur(il.riskEur)}</td><td class="num ${cls(il.riskPct)}">${esc(signed(il.riskPct, '%'))}</td></tr>
    </tbody></table></div>
    <p class="small muted">${esc(il.qtyNote)} Total entry cost ${eur(il.totalCostEur)}.</p>
    <form id="scQtyForm" class="row inline-form"><label for="scQty">Recalculate for shares</label><input id="scQty" type="number" min="1" step="1" inputmode="numeric" value="${esc(il.qty)}" class="mono"><button type="submit">Recalculate</button></form>
    <details><summary>Assumptions</summary><ul class="small">${sc.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>
      <p class="small">Indicators: SMA20 ${esc(s.indicators.sma20)}, SMA50 ${esc(s.indicators.sma50)}, ATR14 ${esc(s.indicators.atr14)} (${esc(s.indicators.atrPct)}%), ${esc(s.indicators.bars)} daily bars.</p></details>`;
}

function chart(hist, setup) {
  if (!hist?.length) return '<p class="muted">No price history available.</p>';
  const W = 600; const H = 180; const P = 28;
  const vals = hist.map((h) => h.close).concat(setup ? [setup.stop, setup.target] : []);
  const lo = Math.min(...vals); const hi = Math.max(...vals); const span = hi - lo || 1;
  const x = (k) => P + (k / (hist.length - 1 || 1)) * (W - P * 2);
  const y = (v) => H - P / 2 - ((v - lo) / span) * (H - P);
  const pts = hist.map((h, k) => `${x(k).toFixed(1)},${y(h.close).toFixed(1)}`).join(' ');
  const line = (v, color, label) => `<line x1="${P}" x2="${W - P}" y1="${y(v)}" y2="${y(v)}" stroke="${color}" stroke-dasharray="4 4" stroke-width="1"/><text x="${W - P}" y="${label === 'stop' ? y(v) + 12 : y(v) - 4}" text-anchor="end" font-size="10" fill="${color}">${esc(label)} ${esc(v)}</text>`;
  const first = hist[0].close; const last = hist[hist.length - 1].close;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily closing prices from ${esc(hist[0].date)} (${esc(first)}) to ${esc(hist[hist.length - 1].date)} (${esc(last)}); low ${esc(lo.toFixed(3))}, high ${esc(hi.toFixed(3))}">
    <polyline fill="none" stroke="#14202b" stroke-width="1.6" points="${pts}"/>
    ${setup ? line(setup.target, '#0f6b45', 'target') + line(setup.stop, '#b3261e', 'stop') : ''}
    <text x="${P}" y="12" font-size="10" fill="#6b7783">${esc(hi.toFixed(3))}</text><text x="${P}" y="${H - 2}" font-size="10" fill="#6b7783">${esc(lo.toFixed(3))}</text>
  </svg>`;
}

// ---------- Paper trading ----------
async function viewPaper() {
  main.innerHTML = '<h1>Paper portfolio</h1><p class="lede">Hypothetical positions only. Nothing here is sent to a broker.</p><div id="pp" aria-busy="true"><div class="skeleton"></div></div>';
  let s; let acts; let uni;
  try { [s, acts, uni] = await Promise.all([api('/api/paper'), api('/api/paper/activity'), api('/api/universe')]); }
  catch (e) { $('#pp').innerHTML = errorState(e); return; }
  const opts = uni.map((u) => `<option value="${esc(u.id)}">${esc(u.ticker)} — ${esc(u.name)} (${esc(u.exchange)}, ${esc(u.currency)})</option>`).join('');
  const c = s.settings.costs;
  const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  $('#pp').innerHTML = `
    <div class="grid kpis">
      <div class="card kpi"><div class="label">Portfolio value</div><div class="value">${eur(s.portfolioValueEur)}</div><div class="hint ${cls(s.totalReturnPct)}">${esc(signed(s.totalReturnPct, '%'))} vs starting cash ${eur(s.settings.startingCash)}</div></div>
      <div class="card kpi"><div class="label">Simulated cash</div><div class="value">${eur(s.cashEur)}</div></div>
      <div class="card kpi"><div class="label">Unrealized P/L</div><div class="value ${cls(s.unrealizedEur)}">${eur(s.unrealizedEur)}</div><div class="hint ${cls(s.unrealizedPct)}">${esc(signed(s.unrealizedPct, '%'))} of open cost ${eur(s.openCostEur)}</div></div>
      <div class="card kpi"><div class="label">Realized P/L</div><div class="value ${cls(s.realizedEur)}">${eur(s.realizedEur)}</div><div class="hint ${cls(s.realizedPct)}">${esc(signed(s.realizedPct, '%'))} on closed cost</div></div>
    </div>
    ${s.staleValuedPositions ? `<div class="warnbox" role="alert">${s.staleValuedPositions} open position(s) are valued with a <strong>stale</strong> price. Their values are not current.</div><br>` : ''}
    ${s.unvaluedPositions ? `<div class="warnbox" role="alert">${s.unvaluedPositions} open position(s) have no valid price and are excluded from portfolio value.</div><br>` : ''}
    <p class="small muted">${esc(s.valuationNote)}</p>
    <div class="cols-2">
      <section class="card"><h2>New hypothetical position</h2>
        <form id="openForm" novalidate><div class="fields">
          <label>Stock<select name="instrumentId" required>${opts}</select></label>
          <label>Shares<input name="qty" type="number" min="1" step="1" inputmode="numeric" required class="mono"></label>
          <label>Entry price<span class="hint">in the stock's currency</span><input name="entryPrice" type="text" inputmode="decimal" required class="mono"></label>
          <label>Entry date/time<input name="entryAt" type="datetime-local" value="${nowLocal}" required></label>
        </div><label>Notes (optional)<textarea name="notes" maxlength="2000"></textarea></label>
        <div id="openPreview" class="small muted" aria-live="polite"></div>
        <div class="row"><button class="primary" type="submit">Add paper position</button></div><div class="err" id="openErr" role="alert"></div></form></section>
      <section class="card"><h2>Simulation settings</h2>
        <form id="setForm"><div class="fields">
          <label>Starting cash (€)<input name="startingCash" inputmode="decimal" value="${esc(s.settings.startingCash)}" class="mono"></label>
          <label>Commission fixed (€)<input name="commissionFixed" inputmode="decimal" value="${esc(c.commissionFixed)}" class="mono"></label>
          <label>Commission (%)<input name="commissionPct" inputmode="decimal" value="${esc(c.commissionPct)}" class="mono"></label>
          <label>Commission min (€)<input name="commissionMin" inputmode="decimal" value="${esc(c.commissionMin)}" class="mono"></label>
          <label>Spread (bps, total)<input name="spreadBps" inputmode="decimal" value="${esc(c.spreadBps)}" class="mono"></label>
          <label>Slippage (bps per fill)<input name="slippageBps" inputmode="decimal" value="${esc(c.slippageBps)}" class="mono"></label>
          <label>Stamp duty on buys (%)<span class="hint">Irish shares: 1%</span><input name="stampDutyPct" inputmode="decimal" value="${esc(c.stampDutyPct)}" class="mono"></label>
        </div><p class="small muted">Cost changes apply to new trades and to exits. Existing entries keep the costs recorded when they were opened.</p>
        <button type="submit">Save settings</button><div class="err" id="setErr" role="alert"></div></form></section>
    </div><br>
    <section class="card"><h2>Open positions</h2>${openTable(s.open)}</section><br>
    <section class="card"><h2>Closed positions</h2>${closedTable(s.closed)}</section><br>
    <section class="card"><h2>Activity log</h2>${activityTable(acts)}</section>
    <dialog id="dlg"></dialog>`;

  const f = $('#openForm');
  if (PREFILL) { f.instrumentId.value = PREFILL.instrumentId; if (PREFILL.entryPrice) f.entryPrice.value = PREFILL.entryPrice; if (PREFILL.qty) f.qty.value = PREFILL.qty; PREFILL = null; f.qty.focus(); }
  const preview = async () => {
    const out = $('#openPreview');
    if (!f.qty.value || !f.entryPrice.value) { out.textContent = ''; return; }
    try {
      const r = await api('/api/calc', { method: 'POST', body: { instrumentId: f.instrumentId.value, qty: f.qty.value, entryPrice: f.entryPrice.value } });
      out.textContent = `Estimated total cost ${eur(r.buy.totalCostEur)} (gross ${eur(r.buy.grossEur)}, commission ${eur(r.buy.commissionEur)}, stamp duty ${eur(r.buy.stampDutyEur)}, spread/slippage ${eur(r.buy.spreadSlippageEur)}).`;
    } catch (e) { out.textContent = e.message; }
  };
  ['input', 'change'].forEach((ev) => f.addEventListener(ev, debounce(preview, 300)));
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault(); $('#openErr').textContent = '';
    try {
      await api('/api/paper/positions', { method: 'POST', body: { instrumentId: f.instrumentId.value, qty: f.qty.value, entryPrice: f.entryPrice.value, entryAt: new Date(f.entryAt.value).toISOString(), notes: f.notes.value } });
      toast('Paper position added'); viewPaper();
    } catch (e) { $('#openErr').textContent = e.message; }
  });
  $('#setForm').addEventListener('submit', async (ev) => {
    ev.preventDefault(); const g = ev.target; $('#setErr').textContent = '';
    const costs = Object.fromEntries(['commissionFixed', 'commissionPct', 'commissionMin', 'spreadBps', 'slippageBps', 'stampDutyPct'].map((k) => [k, g[k].value]));
    try { await api('/api/paper/settings', { method: 'PUT', body: { startingCash: g.startingCash.value, costs } }); toast('Settings saved'); viewPaper(); }
    catch (e) { $('#setErr').textContent = e.message; }
  });
  main.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => positionAction(b.dataset.act, s.open.find((p) => String(p.id) === b.dataset.id) || s.closed.find((p) => String(p.id) === b.dataset.id))));
}

function openTable(rows) {
  if (!rows.length) return '<p class="muted">No open positions.</p>';
  return `<div class="table-wrap"><table><thead><tr><th>Stock</th><th class="num">Shares</th><th class="num">Entry</th><th>Entered</th><th class="num">Cost €</th><th class="num">Latest price</th><th>Price status</th><th class="num">Net value €</th><th class="num">Unrealized</th><th>Notes</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>
  ${rows.map((p) => { const v = p.valuation; return `<tr>
    <td><a href="#/stock/${encodeURIComponent(p.instrument_id)}" class="mono">${esc(p.ticker)}</a></td><td class="num">${esc(p.qty)}</td><td class="num">${esc(p.entry_price)} ${esc(p.currency)}</td><td class="small">${esc(dt(p.entry_at))}</td>
    <td class="num">${eur(p.entry_cost_eur)}</td>
    <td class="num">${v ? esc(v.price) : '—'}</td>
    <td>${v ? `<span class="badge b-${esc(v.priceStatus)}">${esc(v.priceLabel)}</span><div class="small muted">${esc(dt(v.priceAsOf))}</div>` : `<span class="badge b-missing">${esc(p.valuationNote)}</span>`}</td>
    <td class="num">${v ? eur(v.netLiquidationEur) : '—'}</td>
    <td class="num ${cls(v?.unrealizedEur)}">${v ? `${eur(v.unrealizedEur)}<br>${esc(signed(v.unrealizedPct, '%'))}` : '—'}</td>
    <td class="small">${esc(p.notes || '')}</td>
    <td><div class="row"><button type="button" data-act="edit" data-id="${p.id}">Edit</button><button type="button" data-act="close" data-id="${p.id}">Close</button><button type="button" class="danger" data-act="delete" data-id="${p.id}">Delete</button></div></td></tr>`; }).join('')}
  </tbody></table></div>`;
}
function closedTable(rows) {
  if (!rows.length) return '<p class="muted">No closed positions yet.</p>';
  return `<div class="table-wrap"><table><thead><tr><th>Stock</th><th class="num">Shares</th><th class="num">Entry</th><th class="num">Exit</th><th>Exited</th><th class="num">Cost €</th><th class="num">Proceeds €</th><th class="num">Realized</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>
  ${rows.map((p) => `<tr><td class="mono">${esc(p.ticker)}</td><td class="num">${esc(p.qty)}</td><td class="num">${esc(p.entry_price)}</td><td class="num">${esc(p.exit_price)}</td><td class="small">${esc(dt(p.exit_at))}</td>
    <td class="num">${eur(p.entry_cost_eur)}</td><td class="num">${eur(p.exit_proceeds_eur)}</td><td class="num ${cls(p.realized_pl_eur)}">${eur(p.realized_pl_eur)}<br>${esc(signed(p.realizedPct, '%'))}</td>
    <td><button type="button" class="danger" data-act="delete" data-id="${p.id}">Delete</button></td></tr>`).join('')}
  </tbody></table></div>`;
}
function activityTable(rows) {
  if (!rows.length) return '<p class="muted">No activity yet.</p>';
  const describe = (a) => {
    const d = a.detail;
    switch (a.action) {
      case 'open': return `Opened ${d.qty} × ${d.instrument} @ ${d.price}; cost €${d.totalCostEur}`;
      case 'close': return `Closed ${d.qty} × ${d.instrument} @ ${d.price}; proceeds €${d.proceedsEur}; realized €${d.realizedEur}${d.partialOf ? ` (partial, from #${d.partialOf})` : ''}`;
      case 'edit': return `Edited: qty ${d.before.qty}→${d.after.qty}, price ${d.before.price}→${d.after.price}, cost €${d.before.cost}→€${d.after.cost}`;
      case 'delete': return `Deleted ${d.status} position (${d.qty} shares, cost €${d.entry_cost_eur})`;
      case 'settings': return `Settings changed: starting cash €${d.before.startingCash}→€${d.after.startingCash}`;
      default: return a.action;
    }
  };
  return `<div class="table-wrap"><table><thead><tr><th>When</th><th>Action</th><th>Position</th><th>Detail</th></tr></thead><tbody>
    ${rows.map((a) => `<tr><td class="small">${esc(dt(a.at))}</td><td>${esc(a.action)}</td><td class="mono">${a.position_id ? `#${a.position_id}` : '—'}</td><td class="small">${esc(describe(a))}</td></tr>`).join('')}</tbody></table></div>`;
}

function positionAction(act, p) {
  const dlg = $('#dlg');
  const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const toLocal = (iso) => new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  if (act === 'delete') {
    dlg.innerHTML = `<h2>Delete position #${p.id}?</h2><p>This removes ${esc(p.qty)} × ${esc(p.ticker)} from the simulation and recalculates cash. The deletion is recorded in the activity log.</p>
      <div class="row"><button type="button" class="danger" id="dOk">Delete</button><button type="button" id="dNo">Cancel</button></div><div class="err" id="dErr" role="alert"></div>`;
  } else if (act === 'edit') {
    dlg.innerHTML = `<h2>Edit ${esc(p.ticker)} #${p.id}</h2><form id="dForm"><div class="fields">
      <label>Shares<input name="qty" type="number" min="1" step="1" value="${esc(p.qty)}" class="mono" required></label>
      <label>Entry price<input name="entryPrice" inputmode="decimal" value="${esc(p.entry_price)}" class="mono" required></label>
      <label>Entry date/time<input name="entryAt" type="datetime-local" value="${toLocal(p.entry_at)}" required></label></div>
      <label>Notes<textarea name="notes" maxlength="2000">${esc(p.notes || '')}</textarea></label>
      <div class="row"><button class="primary" type="submit">Save</button><button type="button" id="dNo">Cancel</button></div><div class="err" id="dErr" role="alert"></div></form>`;
  } else {
    dlg.innerHTML = `<h2>Close ${esc(p.ticker)} #${p.id}</h2><p class="small muted">Hypothetical exit. Enter the price you assume you could have sold at; spread, slippage and commission from settings are applied.${p.valuation && !p.valuation.stale ? ` Latest price ${esc(p.valuation.price)} (${esc(p.valuation.priceLabel)}).` : ''}</p>
      <form id="dForm"><div class="fields">
      <label>Shares to close<span class="hint">max ${esc(p.qty)}</span><input name="qty" type="number" min="1" max="${esc(p.qty)}" step="1" value="${esc(p.qty)}" class="mono" required></label>
      <label>Exit price<input name="exitPrice" inputmode="decimal" value="${p.valuation && !p.valuation.stale ? esc(p.valuation.price) : ''}" class="mono" required></label>
      <label>Exit date/time<input name="exitAt" type="datetime-local" value="${nowLocal}" required></label></div>
      <div class="row"><button class="primary" type="submit">Close position</button><button type="button" id="dNo">Cancel</button></div><div class="err" id="dErr" role="alert"></div></form>`;
  }
  dlg.showModal();
  $('#dNo', dlg).addEventListener('click', () => dlg.close());
  const run = async (fn) => { try { await fn(); dlg.close(); toast('Saved'); viewPaper(); } catch (e) { $('#dErr', dlg).textContent = e.message; } };
  if (act === 'delete') $('#dOk', dlg).addEventListener('click', () => run(() => api(`/api/paper/positions/${p.id}`, { method: 'DELETE' })));
  else $('#dForm', dlg).addEventListener('submit', (ev) => {
    ev.preventDefault(); const g = ev.target;
    if (act === 'edit') run(() => api(`/api/paper/positions/${p.id}`, { method: 'PATCH', body: { qty: g.qty.value, entryPrice: g.entryPrice.value, entryAt: new Date(g.entryAt.value).toISOString(), notes: g.notes.value } }));
    else run(() => api(`/api/paper/positions/${p.id}/close`, { method: 'POST', body: { qty: g.qty.value, exitPrice: g.exitPrice.value, exitAt: new Date(g.exitAt.value).toISOString() } }));
  });
}

// ---------- Calculator ----------
async function viewCalc() {
  let uni = [];
  try { uni = await api('/api/universe'); } catch { /* calculator still works without it */ }
  main.innerHTML = `<h1>Amount &amp; gain/loss calculator</h1>
    <p class="lede">Enter shares and an entry price. Choose a stock to value it at the latest available price; its freshness is shown, and stale prices are not used.</p>
    <div class="cols-2"><section class="card"><form id="cForm" novalidate><div class="fields">
      <label>Stock (optional)<select name="instrumentId"><option value="">— none: manual currency —</option>${uni.map((u) => `<option value="${esc(u.id)}">${esc(u.ticker)} — ${esc(u.name)}</option>`).join('')}</select></label>
      <label>Currency<span class="hint">used if no stock chosen</span><select name="currency"><option>EUR</option><option>GBP</option><option>GBX</option><option>USD</option></select></label>
      <label>Shares<input name="qty" type="number" min="1" step="1" required class="mono"></label>
      <label>Entry price<input name="entryPrice" inputmode="decimal" required class="mono"></label>
      <label>Exit / profit-taking price<input name="exitPrice" inputmode="decimal" class="mono"></label>
      <label>Stop price<input name="stopPrice" inputmode="decimal" class="mono"></label>
      <label class="check"><input type="checkbox" name="stampDuty" checked> Apply stamp duty (manual mode only)</label>
    </div><div class="row"><button class="primary" type="submit">Calculate</button></div><div class="err" id="cErr" role="alert"></div></form></section>
    <section class="card" aria-live="polite" id="cOut"><p class="muted">Results will appear here.</p></section></div>`;
  const f = $('#cForm');
  if (PREFILL) { for (const [k, v] of Object.entries(PREFILL)) if (f[k] && v !== undefined && v !== null) f[k].value = v; PREFILL = null; f.qty.focus(); }
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault(); $('#cErr').textContent = '';
    try {
      const r = await api('/api/calc', { method: 'POST', body: { instrumentId: f.instrumentId.value || null, currency: f.currency.value, qty: f.qty.value, entryPrice: f.entryPrice.value, exitPrice: f.exitPrice.value, stopPrice: f.stopPrice.value, stampDuty: f.stampDuty.checked } });
      $('#cOut').innerHTML = calcResult(r);
    } catch (e) { $('#cErr').textContent = e.message; }
  });
}

function calcResult(r) {
  const b = r.buy;
  const scen = (x) => (x.available
    ? `<tr><td>${esc(x.label)}${x.priceMeta ? `<div class="small">${freshBadge(x.priceMeta, x.priceMeta.sample)} ${esc(dt(x.priceMeta.asOf))}</div>` : ''}</td><td class="num">${esc(x.price)}</td><td class="num">${eur(x.netProceedsEur)}</td><td class="num ${cls(x.plEur)}">${eur(x.plEur)}</td><td class="num ${cls(x.plPct)}">${esc(signed(x.plPct, '%'))}</td></tr>`
    : `<tr><td>${esc(x.label)}</td><td colspan="4" class="muted">${esc(x.reason)}${x.priceMeta ? ` ${freshBadge(x.priceMeta, x.priceMeta.sample)}` : ''}</td></tr>`);
  return `<h2>Estimated cost</h2><table><tbody>
    <tr><td>Gross (${esc(b.qty)} × fill ${esc(b.fillPrice)} ${esc(b.currency)})</td><td class="num">${eur(b.grossEur)}</td></tr>
    <tr><td>Commission</td><td class="num">${eur(b.commissionEur)}</td></tr>
    <tr><td>Stamp duty</td><td class="num">${eur(b.stampDutyEur)}</td></tr>
    <tr><td class="small muted">of which spread/slippage vs quoted price</td><td class="num small muted">${eur(b.spreadSlippageEur)}</td></tr>
    <tr><th>Total cost</th><th class="num">${eur(b.totalCostEur)}</th></tr></tbody></table>
    <h2>Values (after exit costs)</h2><div class="table-wrap"><table><thead><tr><th>Case</th><th class="num">Price</th><th class="num">Net €</th><th class="num">P/L €</th><th class="num">P/L %</th></tr></thead><tbody>
    ${scen(r.current)}${scen(r.exit)}${scen(r.stop)}</tbody></table></div>
    ${r.rewardToRisk ? `<p>Reward : risk after costs = <strong class="mono">${esc(r.rewardToRisk)}</strong></p>` : ''}
    ${b.conversion ? `<p class="small">FX: 1 ${esc(b.conversion.from)} = €${esc(b.conversion.rate)} (${esc(b.conversion.source)}, ${esc(b.conversion.date)})</p>` : ''}
    <details open><summary>Assumptions</summary><ul class="small">${r.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></details>`;
}

// ---------- Sources & settings ----------
async function viewSources() {
  let uni;
  try { await loadMeta(); uni = await api('/api/universe'); } catch (e) { main.innerHTML = errorState(e); return; }
  const p = META.provider;
  const groups = Object.entries(META.groups);
  main.innerHTML = `<h1>Sources &amp; settings</h1>
    <section class="card"><h2>Active data source</h2>
      <p><strong>${esc(p.label)}</strong>${p.sample ? ' <span class="badge b-sample">SAMPLE</span>' : ''}</p>
      <ul class="small">
        <li>Price type: ${p.priceKind === 'delayed' ? `delayed about ${esc(p.delayMinutes)} min (never real-time), with an end-of-day fallback` : p.priceKind === 'eod' ? 'end-of-day closes only' : 'none configured'}.</li>
        <li>Market hours used for freshness checks: ${esc(META.market.hours)}.</li>
        <li>Live quotes: ${META.liveQuotes ? 'on' : 'off (end-of-day only)'} · News: ${META.newsEnabled ? 'on' : 'off'}${META.apiUsage.dailyBudget ? ` · Local daily call budget ${META.apiUsage.today}/${META.apiUsage.dailyBudget}` : ''}.</li>
        <li>FX: ECB reference rates via Frankfurter (daily; not executable rates).</li>
        <li>${p.source?.url ? link(p.source.url, p.source.name) : esc(p.source?.name || '—')}: ${esc(p.source?.note || '')}</li>
      </ul></section><br>
    <section class="card"><h2>Instrument universe</h2>
      <p class="small muted">Groups are kept separate. Only shares in the Euronext Dublin group are treated as Irish-listed. Check this list against the ${link('https://live.euronext.com/en/markets/dublin/equities/list', 'official Euronext Dublin equity list')}.</p>
      <div class="row"><button type="button" id="chk">Check universe against provider</button><span class="small muted">Uses 1 API call. Updates the verification column.</span></div>
      <div id="chkOut" aria-live="polite"></div>
      ${groups.map(([g, label]) => { const rows = uni.filter((u) => u.group === g); return `<h3>${esc(label)}</h3>${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Ticker</th><th>Name</th><th>Exchange</th><th>Currency</th><th>ISIN</th><th>Provider symbol</th><th>Verification</th><th>Watch</th><th>Stamp duty</th></tr></thead><tbody>
        ${rows.map((u) => `<tr><td class="mono">${esc(u.ticker)}</td><td>${esc(u.name)}</td><td>${esc(u.exchange)}</td><td>${esc(u.currency)}</td><td class="mono small">${esc(u.isin || '—')}</td><td class="mono small">${esc(u.providerSymbol || '—')}</td><td class="small">${esc(u.verification || '')}</td>
          <td><input type="checkbox" aria-label="Watch ${esc(u.ticker)}" data-watch="${esc(u.id)}" ${u.watch ? 'checked' : ''}></td>
          <td><input type="checkbox" aria-label="Stamp duty applies to ${esc(u.ticker)}" data-stamp="${esc(u.id)}" ${u.stampDuty ? 'checked' : ''}></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small">None.</p>'}`; }).join('')}
      <h3>Add instrument</h3>
      <form id="addForm"><div class="fields">
        <label>Group<select name="group">${groups.map(([g, l]) => `<option value="${esc(g)}">${esc(l)}</option>`).join('')}</select></label>
        <label>Ticker<input name="ticker" required class="mono"></label>
        <label>Company name<input name="name" required></label>
        <label>Currency<input name="currency" value="EUR" class="mono"></label>
        <label>ISIN<input name="isin" class="mono"></label>
        <label>Provider symbol<span class="hint">e.g. UPR.IR (EODHD)</span><input name="providerSymbol" class="mono"></label>
        <label>Exchange (other group)<input name="exchange" placeholder="e.g. London Stock Exchange"></label>
        <label>MIC (other group)<input name="mic" class="mono" placeholder="e.g. XLON"></label>
      </div><div class="row"><button type="submit">Add</button></div><div class="err" id="addErr" role="alert"></div></form>
    </section>`;
  main.querySelectorAll('[data-watch]').forEach((cb) => cb.addEventListener('change', () => api(`/api/universe/${encodeURIComponent(cb.dataset.watch)}`, { method: 'PATCH', body: { watch: cb.checked } }).then(() => toast('Saved')).catch((e) => toast(e.message))));
  main.querySelectorAll('[data-stamp]').forEach((cb) => cb.addEventListener('change', () => api(`/api/universe/${encodeURIComponent(cb.dataset.stamp)}`, { method: 'PATCH', body: { stampDuty: cb.checked } }).then(() => toast('Saved')).catch((e) => toast(e.message))));
  $('#chk').addEventListener('click', async () => {
    const out = $('#chkOut'); out.innerHTML = '<p class="muted">Checking…</p>';
    try {
      const r = await api('/api/universe/check', { method: 'POST' });
      out.innerHTML = `<p class="small">Provider list fetched ${esc(dt(r.fetchedAt))}. ${r.checked.filter((c) => !c.found).length} universe entries not found. ${r.candidates.length} other common stocks carried under IR (not added automatically; some may be cross-listings or delisted. Verify on Euronext before adding):</p>
        <details><summary>Show provider candidates</summary><ul class="small">${r.candidates.map((c) => `<li class="mono">${esc(c.code)} — ${esc(c.name)} (${esc(c.currency)}${c.isin ? `, ${esc(c.isin)}` : ''})</li>`).join('')}</ul></details>`;
      setTimeout(viewSources, 2500);
    } catch (e) { out.innerHTML = errorState(e); }
  });
  $('#addForm').addEventListener('submit', async (ev) => {
    ev.preventDefault(); const g = ev.target; $('#addErr').textContent = '';
    const body = Object.fromEntries(['group', 'ticker', 'name', 'currency', 'isin', 'providerSymbol', 'exchange', 'mic'].map((k) => [k, g[k].value.trim() || undefined]));
    try { await api('/api/universe', { method: 'POST', body }); toast('Instrument added'); viewSources(); } catch (e) { $('#addErr').textContent = e.message; }
  });
}

// ---------- AI trade ideas ----------
let PICKS_POLL = null;
async function viewPicks() {
  clearInterval(PICKS_POLL);
  main.innerHTML = '<h1>Next-session trade ideas</h1><div id="pk" aria-busy="true"><div class="skeleton"></div></div>';
  let s;
  try { s = await api('/api/picks'); } catch (e) { $('#pk').innerHTML = errorState(e); return; }
  const savedSize = (() => { try { return localStorage.getItem('picksTradeSize'); } catch { return null; } })();
  const size = savedSize || s.defaultTradeSizeEur;
  main.innerHTML = `
    <div class="row"><div><h1>Next-session trade ideas</h1>
      <p class="lede">Each refresh, Claude (${esc(s.model || 'AI not configured')}) searches today's news on your watched Euronext Dublin stocks. It then writes buy, watch or avoid plans from the app's own price data. The server checks every plan and link before showing it.</p></div>
      <span class="spacer"></span>
      <form id="pkForm" class="row inline-form"><label for="pkSize">Trade size (€)</label><input id="pkSize" type="number" min="50" step="50" value="${esc(size)}" class="mono">
      <button type="submit" class="primary" id="pkBtn" ${s.enabled ? '' : 'disabled'}>Refresh ideas</button></form>
    </div>
    <div class="notebox" role="note"><strong>AI-generated research for paper trading, not financial advice.</strong> No one, human or AI, can know which stock will rise tomorrow. These are hypothetical plans with real risk of loss; levels may not be reachable, and news can be incomplete or misread. Check the linked sources yourself.</div><br>
    ${s.enabled ? '' : `<div class="card warnbox" role="alert"><strong>AI trade ideas are off.</strong> Add <code>ANTHROPIC_API_KEY</code> to <code>.env</code> (get one at platform.claude.com → API keys; it needs prepaid credit) and restart with <code>start.command</code>. Each refresh costs roughly $0.20–0.60.</div><br>`}
    <div id="pkStatus" aria-live="polite"></div>
    <div id="pkBody"></div>
    <section class="card" id="pkHist"><h2>How past ideas played out</h2><p class="muted small">Loading…</p></section>`;
  $('#pkForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const v = $('#pkSize').value; try { localStorage.setItem('picksTradeSize', v); } catch { /* ignore */ }
    try { const r = await api('/api/picks/refresh', { method: 'POST', body: { tradeSizeEur: v } }); pollRun(r.id); }
    catch (e) { $('#pkStatus').innerHTML = errorState(e); }
  });
  const la = s.lastAttempt;
  if (s.running) pollRun(s.running);
  else if (la && la.status === 'error' && (!s.latest || la.id > s.latest.id)) $('#pkStatus').innerHTML = `<div class="warnbox" role="alert">The last refresh failed: ${esc(la.error)}</div><br>`;
  $('#pkBody').innerHTML = s.latest ? renderRun(s.latest) : (s.enabled ? '<div class="card empty">No ideas yet. Press <strong>Refresh ideas</strong>, ideally in the evening after about 18:00 so the day\'s closing prices are in.</div><br>' : '');
  bindPickButtons();
  loadPickHistory();
}

function pollRun(id) {
  const btn = $('#pkBtn'); if (btn) btn.disabled = true;
  const t0 = Date.now();
  const tick = async () => {
    const st = $('#pkStatus'); if (!st) { clearInterval(PICKS_POLL); return; }
    let r; try { r = await api(`/api/picks/runs/${id}`); } catch (e) { st.innerHTML = errorState(e); clearInterval(PICKS_POLL); return; }
    if (r.status === 'running') {
      const sec = Math.round((Date.now() - t0) / 1000);
      st.innerHTML = `<div class="infobox" role="status"><strong>Researching…</strong> Claude is searching the latest news and checking prices (${sec}s; usually 1–3 minutes). You can leave this page; the run continues.</div><br>`;
      return;
    }
    clearInterval(PICKS_POLL);
    if (btn) btn.disabled = false;
    if (r.status === 'error') { st.innerHTML = `<div class="warnbox" role="alert"><strong>Refresh failed.</strong> ${esc(r.error)}</div><br>`; return; }
    st.innerHTML = '';
    $('#pkBody').innerHTML = renderRun(r);
    bindPickButtons();
    loadPickHistory();
    toast('Trade ideas updated');
  };
  clearInterval(PICKS_POLL);
  tick(); PICKS_POLL = setInterval(tick, 4000);
}

function renderRun(run) {
  const r = run.result; if (!r) return '';
  const buys = r.picks.filter((p) => p.action === 'buy');
  const rest = r.picks.filter((p) => p.action !== 'buy');
  const cost = run.costUsd != null ? ` · est. cost $${Number(run.costUsd).toFixed(2)} (${run.usage?.web_search_requests ?? 0} searches)` : '';
  return `<p class="small muted">Generated ${esc(dt(run.finishedAt || run.createdAt))} by ${esc(run.model)} · prices: close of ${esc(run.sessionDate)}${cost} · trade size €${esc(run.tradeSizeEur)}${r.removedLinks ? ` · ${r.removedLinks} unverifiable link(s) removed` : ''}</p>
    ${r.sessionNote ? `<div class="notebox">${esc(r.sessionNote)}</div><br>` : ''}
    <section class="card"><h2>Market context</h2><p>${esc(r.marketContext.summary || 'No summary returned.')}</p>${sourcesList(r.marketContext.sources)}</section><br>
    <h2>Buy ideas (${buys.length})</h2>
    ${buys.length ? `<div class="stock-list">${buys.map(buyCard).join('')}</div>` : `<div class="card empty">No buy ideas for the next session.${r.noBuyReason ? ` ${esc(r.noBuyReason)}` : ''}</div>`}
    <br><section class="card"><h2>Watch &amp; avoid</h2><div class="table-wrap"><table><thead><tr><th>Stock</th><th>View</th><th>Last close</th><th>Reasoning</th><th>News</th></tr></thead><tbody>
      ${rest.map((p) => `<tr><td><a class="mono" href="#/stock/${encodeURIComponent(p.instrumentId || '')}">${esc(p.ticker)}</a><div class="small muted">${esc(p.name || '')}</div></td>
        <td><span class="badge ${p.action === 'avoid' ? 'b-stale' : 'b-nosetup'}">${esc(p.action)}</span>${p.downgraded ? '<div class="small muted">downgraded by checks</div>' : ''}</td>
        <td class="num">${esc(p.lastClose ?? '—')}</td>
        <td class="small">${esc(p.thesis || '—')}${p.checks?.length ? `<ul class="small muted">${p.checks.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}</td>
        <td class="small">${p.newsDrivers.length ? p.newsDrivers.slice(0, 2).map((n) => `${link(n.url, n.headline)} <span class="src">${esc(n.publisher)}</span>`).join('<br>') : '<span class="muted">none found</span>'}</td></tr>`).join('')}
    </tbody></table></div></section><br>
    <details class="card"><summary>Searches Claude ran (${r.research?.queries?.length || 0}) · ${r.research?.sourcesSeen || 0} results seen</summary><ul class="small">${(r.research?.queries || []).map((q) => `<li>${esc(q)}</li>`).join('')}</ul>${r.research?.searchErrors?.length ? `<p class="small">Search errors: ${esc(r.research.searchErrors.join(', '))}</p>` : ''}</details><br>`;
}

function sourcesList(src) {
  if (!src?.length) return '';
  return `<ul class="small">${src.map((n) => `<li>${link(n.url, n.title || n.headline)} <span class="src">${esc(n.publisher)}${n.publishedAt ? ` · ${esc(n.publishedAt)}` : ''}</span></li>`).join('')}</ul>`;
}

function buyCard(p) {
  const pl = p.plan;
  return `<article class="card stock" aria-labelledby="pk-${esc(p.ticker)}">
    <header><div><div class="tick" id="pk-${esc(p.ticker)}">${esc(p.ticker)}</div><div class="nm">${esc(p.name)}</div><div class="meta">Last close ${esc(p.lastClose)} ${esc(p.currency)}</div></div>
      <div class="px"><span class="badge b-setup">BUY idea</span><div class="small">conviction <strong>${esc(p.conviction)}</strong></div><div class="small muted">${esc(p.timeHorizon)}</div></div></header>
    <p>${esc(p.thesis)}</p>
    <div class="levels">
      <div class="level"><div class="k">${pl.entry.type === 'buy-stop' ? 'Buy-stop range' : 'Buy (limit) range'}</div><div class="v">${esc(pl.entry.low)}–${esc(pl.entry.high)}</div></div>
      <div class="level"><div class="k">Stop loss</div><div class="v down">${esc(pl.stop)}</div><div class="small">${esc(signed(pl.stopMovePct, '%'))} from entry high</div></div>
    </div>
    <h3>Profit booking</h3>
    <div class="table-wrap"><table><thead><tr><th>Target</th><th class="num">Price</th><th class="num">Sell</th><th class="num">P/L if all sold here</th></tr></thead><tbody>
      ${pl.targets.map((t, k) => `<tr><td>T${k + 1}${t.note ? `<div class="small muted">${esc(t.note)}</div>` : ''}</td><td class="num up">${esc(t.price)}<div class="small">${esc(signed(t.movePct, '%'))}</div></td><td class="num">${esc(t.sellPct)}%</td><td class="num ${cls(t.plEur)}">${eur(t.plEur)}<br>${esc(signed(t.plPct, '%'))}</td></tr>`).join('')}
      <tr><td>Stop</td><td class="num down">${esc(pl.stop)}</td><td class="num">100%</td><td class="num down">${eur(pl.riskEur)}<br>${esc(signed(pl.riskPct, '%'))}</td></tr>
    </tbody></table></div>
    <p class="small">For ${esc(pl.sizing.qty)} shares (≈€${esc(pl.sizing.tradeSizeEur)}, cost ${eur(pl.sizing.totalCostEur)} incl. fees and stamp duty). ${esc(pl.sizing.basis)} Reward:risk to T1 after costs: <strong class="mono">${esc(pl.rewardToRiskT1 ?? '—')}</strong>. Blended P/L if every target fills as planned: ${eur(pl.blendedRewardEur)}.</p>
    ${p.exitRules.length ? `<h3>Exit rules</h3><ul>${p.exitRules.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${p.newsDrivers.length ? `<h3>News behind it</h3><ul>${p.newsDrivers.map((n) => `<li><span class="badge ${n.impact === 'positive' ? 'b-High' : n.impact === 'negative' ? 'b-Low' : 'b-nosetup'}">${esc(n.impact)}</span> ${link(n.url, n.headline)} <span class="src">${esc(n.publisher)}${n.publishedAt ? ` · ${esc(n.publishedAt)}` : ''}</span></li>`).join('')}</ul>` : '<p class="small muted">No verified news link supports this idea; it rests on price behaviour.</p>'}
    ${p.risks.length ? `<h3>Risks</h3><ul>${p.risks.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${p.checks.length ? `<div class="notebox small">${p.checks.map(esc).join('<br>')}</div>` : ''}
    <footer><button type="button" data-pk-paper="${esc(p.instrumentId)}" data-price="${esc(pl.entry.high)}" data-qty="${esc(pl.sizing.qty)}">Paper-trade this</button><button type="button" data-pk-calc="${esc(p.instrumentId)}" data-entry="${esc(pl.entry.high)}" data-exit="${esc(pl.targets[0].price)}" data-stop="${esc(pl.stop)}">Open in calculator</button></footer>
  </article>`;
}

function bindPickButtons() {
  main.querySelectorAll('[data-pk-paper]').forEach((b) => b.addEventListener('click', () => { PREFILL = { instrumentId: b.dataset.pkPaper, entryPrice: b.dataset.price, qty: b.dataset.qty }; location.hash = '#/paper'; }));
  main.querySelectorAll('[data-pk-calc]').forEach((b) => b.addEventListener('click', () => { PREFILL = { instrumentId: b.dataset.pkCalc, entryPrice: b.dataset.entry, exitPrice: b.dataset.exit, stopPrice: b.dataset.stop }; location.hash = '#/calc'; }));
}

async function loadPickHistory() {
  const box = $('#pkHist'); if (!box) return;
  let h; try { h = await api('/api/picks/history'); } catch (e) { box.innerHTML = `<h2>How past ideas played out</h2>${errorState(e)}`; return; }
  const label = { pending: 'Pending', 'not-entered': 'Not entered', open: 'Open', target1: 'Target 1 hit', stopped: 'Stopped out' };
  const cl = { target1: 'b-High', stopped: 'b-Low', open: 'b-Medium' };
  const rows = h.flatMap((run) => run.buys.map((b) => ({ run, b })));
  box.innerHTML = `<h2>How past ideas played out</h2>
    <p class="small muted">Scored automatically from later end-of-day prices. Daily bars do not show whether the high or low came first, so when both a stop and a target fall inside one day the stop is assumed. Track this before trusting the ideas.</p>
    ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Plan for</th><th>Stock</th><th>Conviction</th><th class="num">Entry</th><th class="num">Stop</th><th class="num">T1</th><th>Outcome</th></tr></thead><tbody>
      ${rows.map(({ run, b }) => `<tr><td class="small">after ${esc(run.sessionDate)}</td><td class="mono">${esc(b.ticker)}</td><td>${esc(b.conviction)}</td><td class="num">${esc(b.entry.low)}–${esc(b.entry.high)}</td><td class="num">${esc(b.stop)}</td><td class="num">${esc(b.target1)}</td>
        <td><span class="badge ${cl[b.outcome?.status] || 'b-nosetup'}">${esc(label[b.outcome?.status] || '—')}</span><div class="small muted">${esc(b.outcome?.note || '')}</div></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted">No past buy ideas yet.</p>'}
    ${h.length ? `<p class="small muted">${h.length} run(s); total estimated AI cost $${h.reduce((a, r) => a + (r.costUsd || 0), 0).toFixed(2)}.</p>` : ''}`;
}

// ---------- Router ----------
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

async function route() {
  clearInterval(PICKS_POLL);
  const h = location.hash || '#/dashboard';
  const [, view, arg] = h.split('/');
  document.querySelectorAll('nav a').forEach((a) => a.toggleAttribute('aria-current', a.dataset.nav === (view === 'stock' ? 'dashboard' : view)));
  document.querySelectorAll('nav a[aria-current]').forEach((a) => a.setAttribute('aria-current', 'page'));
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  if (view === 'stock' && arg) return viewStock(decodeURIComponent(arg));
  if (view === 'picks') return viewPicks();
  if (view === 'paper') return viewPaper();
  if (view === 'calc') return viewCalc();
  if (view === 'sources') return viewSources();
  return viewDashboard();
}

window.addEventListener('hashchange', route);
loadMeta().catch(() => { $('#marketStatus').textContent = 'Server unreachable'; }).finally(route);
