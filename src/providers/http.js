// Minimal HTTP helper with timeout and typed errors. fetchImpl is injectable for tests.
export class ProviderError extends Error {
  constructor(message, { code = 'provider_error', status = null, retryable = false } = {}) {
    super(message);
    this.code = code; this.status = status; this.retryable = retryable;
  }
}

export async function getJson(url, { fetchImpl = globalThis.fetch, timeoutMs = 10000, redact = [] } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const safeUrl = redact.reduce((u, s) => (s ? u.split(s).join('***') : u), url);
  let res;
  try {
    res = await fetchImpl(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
  } catch (e) {
    throw new ProviderError(`Network error or timeout calling ${new URL(safeUrl).host}`, { code: 'network', retryable: true });
  } finally { clearTimeout(timer); }
  if (res.status === 429) throw new ProviderError('Provider rate limit reached (HTTP 429)', { code: 'rate_limited', status: 429, retryable: true });
  if (res.status === 401 || res.status === 403) throw new ProviderError('Provider rejected the API key or plan (HTTP ' + res.status + ')', { code: 'unauthorized', status: res.status });
  if (res.status === 402) throw new ProviderError('Provider says this data needs a paid plan or the daily quota is used up (HTTP 402)', { code: 'quota', status: 402 });
  if (res.status === 404) throw new ProviderError('Symbol or endpoint not found at provider (HTTP 404)', { code: 'not_found', status: 404 });
  if (!res.ok) throw new ProviderError(`Provider error HTTP ${res.status}`, { code: 'http', status: res.status, retryable: res.status >= 500 });
  try { return await res.json(); } catch { throw new ProviderError('Provider returned invalid JSON', { code: 'bad_payload' }); }
}
