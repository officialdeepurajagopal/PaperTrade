// Minimal Anthropic Messages API client with the server-side web search tool.
// Docs: https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool
// The API key stays on the server. Nothing here is sent to the browser.
import { ProviderError } from './http.js';

const API_URL = 'https://api.anthropic.com/v1/messages';

// Published list prices (USD) used only to *estimate* the cost of a run. Check current pricing.
export const PRICES = {
  'claude-sonnet-5-5': { in: 2, out: 10 },
  'claude-opus-5-5': { in: 4, out: 20 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
  searchPer1000: 10,
};

export function estimateCostUsd(model, usage) {
  const p = PRICES[model] || PRICES['claude-sonnet-5-5'];
  const cost = (usage.input_tokens / 1e6) * p.in + (usage.output_tokens / 1e6) * p.out + (usage.web_search_requests / 1000) * PRICES.searchPer1000;
  return Math.round(cost * 10000) / 10000;
}

export function createAnthropicClient({ apiKey, model = 'claude-sonnet-5-5', fetchImpl = globalThis.fetch, maxSearches = 10, timeoutMs = 240000, maxContinuations = 4 } = {}) {
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is required');

  async function post(body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(API_URL, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new ProviderError(ctrl.signal.aborted ? 'Claude API request timed out' : 'Network error calling the Claude API', { code: 'network', retryable: true });
    } finally { clearTimeout(timer); }
    let data = null;
    try { data = await res.json(); } catch { /* handled below */ }
    if (!res.ok) {
      const msg = data?.error?.message ? String(data.error.message).replaceAll(apiKey, '***') : `HTTP ${res.status}`;
      const code = res.status === 401 ? 'unauthorized' : res.status === 429 ? 'rate_limited' : res.status === 529 ? 'overloaded' : res.status === 400 && /credit/i.test(msg) ? 'quota' : 'http';
      throw new ProviderError(`Claude API error: ${msg}`, { code, status: res.status, retryable: res.status === 429 || res.status >= 500 });
    }
    if (!data || !Array.isArray(data.content)) throw new ProviderError('Unexpected Claude API response', { code: 'bad_payload' });
    return data;
  }

  /**
   * Run one research request. Returns the final text, every search result URL Claude saw,
   * citations from the answer, and summed token/search usage.
   */
  async function research({ system, prompt, maxTokens = 8000 }) {
    const tools = [{
      type: 'web_search_20250305', name: 'web_search', max_uses: maxSearches,
      user_location: { type: 'approximate', city: 'Dublin', country: 'IE', timezone: 'Europe/Dublin' },
    }];
    const messages = [{ role: 'user', content: prompt }];
    const usage = { input_tokens: 0, output_tokens: 0, web_search_requests: 0 };
    const allBlocks = [];
    let stopReason = null;
    for (let i = 0; i <= maxContinuations; i++) {
      const data = await post({ model, max_tokens: maxTokens, system, tools, messages });
      usage.input_tokens += data.usage?.input_tokens || 0;
      usage.output_tokens += data.usage?.output_tokens || 0;
      usage.web_search_requests += data.usage?.server_tool_use?.web_search_requests || 0;
      allBlocks.push(...data.content);
      stopReason = data.stop_reason;
      if (stopReason !== 'pause_turn') break;
      // Long searches can pause the turn: send the assistant content back unchanged to continue.
      messages.push({ role: 'assistant', content: data.content });
    }
    const searchResults = [];
    const searchErrors = [];
    const queries = [];
    for (const b of allBlocks) {
      if (b.type === 'server_tool_use' && b.name === 'web_search') queries.push(b.input?.query);
      if (b.type === 'web_search_tool_result') {
        if (Array.isArray(b.content)) for (const r of b.content) searchResults.push({ url: r.url, title: r.title, pageAge: r.page_age || null });
        else if (b.content?.error_code) searchErrors.push(b.content.error_code);
      }
    }
    // The answer is the text that follows the last search result.
    let lastResultIdx = -1;
    allBlocks.forEach((b, idx) => { if (b.type === 'web_search_tool_result') lastResultIdx = idx; });
    const finalText = allBlocks.slice(lastResultIdx + 1).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const fullText = allBlocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const citations = allBlocks.filter((b) => b.type === 'text' && Array.isArray(b.citations))
      .flatMap((b) => b.citations.filter((c) => c.url).map((c) => ({ url: c.url, title: c.title, citedText: c.cited_text })));
    return { finalText, fullText, searchResults, searchErrors, queries: queries.filter(Boolean), citations, usage, stopReason, model, costUsd: estimateCostUsd(model, usage) };
  }

  return { model, maxSearches, research };
}
