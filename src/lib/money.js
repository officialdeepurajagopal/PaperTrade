// Exact decimal arithmetic using BigInt fixed-point (8 decimal places).
// Floating point is never used for money or prices: 0.1 + 0.2 must equal 0.3.

export const DP = 8;
export const SCALE = 10n ** BigInt(DP);

/** Parse a string / number / bigint-dec into a scaled BigInt. Throws on invalid input. */
export function dec(value) {
  if (typeof value === 'bigint') return value;
  if (value === null || value === undefined || value === '') {
    throw new TypeError('Missing numeric value');
  }
  let s;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`Invalid number: ${value}`);
    s = /e/i.test(String(value)) ? value.toFixed(DP) : String(value);
  } else {
    s = String(value).trim().replace(/,/g, '');
  }
  const m = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[2] === '' && (m[3] === undefined || m[3] === ''))) {
    throw new TypeError(`Invalid decimal: "${value}"`);
  }
  const sign = m[1] === '-' ? -1n : 1n;
  const intPart = m[2] || '0';
  let frac = m[3] || '';
  let roundUp = false;
  if (frac.length > DP) {
    roundUp = Number(frac[DP]) >= 5; // half away from zero
    frac = frac.slice(0, DP);
  }
  frac = frac.padEnd(DP, '0');
  let v = BigInt(intPart) * SCALE + BigInt(frac);
  if (roundUp) v += 1n;
  return sign * v;
}

/** Safe parse: returns null instead of throwing. */
export function tryDec(value) {
  try { return dec(value); } catch { return null; }
}

// Integer division rounding half away from zero.
function divRound(n, d) {
  if (d === 0n) throw new RangeError('Division by zero');
  const neg = (n < 0n) !== (d < 0n);
  const an = n < 0n ? -n : n;
  const ad = d < 0n ? -d : d;
  let q = an / ad;
  if ((an % ad) * 2n >= ad) q += 1n;
  return neg ? -q : q;
}

export const add = (...xs) => xs.reduce((a, b) => a + dec(b), 0n);
export const sub = (a, b) => dec(a) - dec(b);
export const mul = (a, b) => divRound(dec(a) * dec(b), SCALE);
export const div = (a, b) => divRound(dec(a) * SCALE, dec(b));
export const neg = (a) => -dec(a);
export const abs = (a) => (dec(a) < 0n ? -dec(a) : dec(a));
export const cmp = (a, b) => (dec(a) === dec(b) ? 0 : dec(a) > dec(b) ? 1 : -1);
export const max = (a, b) => (cmp(a, b) >= 0 ? dec(a) : dec(b));
export const min = (a, b) => (cmp(a, b) <= 0 ? dec(a) : dec(b));
export const isZero = (a) => dec(a) === 0n;
export const ZERO = 0n;

/** Round to `dp` decimal places (half away from zero). */
export function round(a, dp = 2) {
  const f = 10n ** BigInt(DP - dp);
  return divRound(dec(a), f) * f;
}

/** Percentage change a relative to base: (a / base) * 100. Returns null when base is zero. */
export function pct(a, base) {
  if (dec(base) === 0n) return null;
  return mul(div(a, base), 100);
}

/** String representation with fixed decimals (default: trim trailing zeros, min 2dp). */
export function toStr(a, dp) {
  const v = dp === undefined ? dec(a) : round(a, dp);
  const negative = v < 0n;
  const av = negative ? -v : v;
  const i = av / SCALE;
  let f = (av % SCALE).toString().padStart(DP, '0');
  if (dp === undefined) {
    f = f.replace(/0+$/, '');
    if (f.length < 2) f = f.padEnd(2, '0');
  } else {
    f = f.slice(0, dp);
  }
  const body = f.length ? `${i}.${f}` : `${i}`;
  return (negative && v !== 0n ? '-' : '') + body;
}

/** Convert to JS number for display / charting only. Never feed back into money maths. */
export const toNum = (a) => Number(toStr(a));
