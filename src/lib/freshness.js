// Classify how current a price is. The rule is conservative: when in doubt, mark it stale.
// Euronext Dublin continuous trading: Mon–Fri 08:00–16:30 Irish time.
// Exchange holidays are NOT modelled, so on a holiday data may be flagged stale (the safe direction).

export const MARKET_TZ = 'Europe/Dublin';
export const OPEN_MIN = 8 * 60;
export const CLOSE_MIN = 16 * 60 + 30;

/** Local date/time parts in Dublin for a Date. */
export function dublinParts(date) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: MARKET_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false,
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  const hour = Number(p.hour) % 24;
  return {
    ymd: `${p.year}-${p.month}-${p.day}`,
    minutes: hour * 60 + Number(p.minute),
    weekday: p.weekday, // Mon..Sun
  };
}

const isWeekend = (wd) => wd === 'Sat' || wd === 'Sun';

function addDaysYmd(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekdayOf = (ymd) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${ymd}T12:00:00Z`).getUTCDay()];

export function previousTradingDay(ymd) {
  let d = addDaysYmd(ymd, -1);
  while (isWeekend(weekdayOf(d))) d = addDaysYmd(d, -1);
  return d;
}

export function isMarketOpen(now = new Date()) {
  const p = dublinParts(now);
  return !isWeekend(p.weekday) && p.minutes >= OPEN_MIN && p.minutes < CLOSE_MIN;
}

/** Date of the most recent session that has *completed* (closed) as of `now`. */
export function lastCompletedSession(now = new Date()) {
  const p = dublinParts(now);
  if (!isWeekend(p.weekday) && p.minutes >= CLOSE_MIN) return p.ymd;
  let d = p.ymd;
  do { d = addDaysYmd(d, -1); } while (isWeekend(weekdayOf(d)));
  return d;
}

/** Date of the current session if open, else the last completed one. */
export function currentOrLastSession(now = new Date()) {
  const p = dublinParts(now);
  if (!isWeekend(p.weekday) && p.minutes >= OPEN_MIN) return p.ymd;
  return lastCompletedSession(now);
}

/**
 * quote: { price, asOf (ISO string or ms), kind: 'delayed'|'eod'|'realtime', delayMinutes, sample }
 * Returns { status, label, usable, ageMinutes, message }.
 *  status: 'delayed' | 'eod' | 'realtime' | 'stale' | 'missing' | 'invalid'
 *  usable: may be used for valuation/scenarios (always accompanied by its label).
 */
export function classifyQuote(quote, now = new Date(), opts = {}) {
  const graceMin = opts.delayedGraceMinutes ?? 30;
  if (!quote || quote.price === null || quote.price === undefined || quote.price === '' || Number.isNaN(Number(quote.price)) || Number(quote.price) <= 0) {
    return { status: 'missing', label: 'No price', usable: false, ageMinutes: null, message: 'No valid price is available from the data provider.' };
  }
  const t = quote.asOf ? new Date(quote.asOf) : null;
  if (!t || Number.isNaN(t.getTime())) {
    return { status: 'missing', label: 'No timestamp', usable: false, ageMinutes: null, message: 'The price has no timestamp, so its freshness cannot be verified. It is not shown as current.' };
  }
  const ageMinutes = Math.round((now.getTime() - t.getTime()) / 60000);
  if (ageMinutes < -5) {
    return { status: 'invalid', label: 'Bad timestamp', usable: false, ageMinutes, message: 'The price timestamp is in the future; treating it as invalid.' };
  }
  const sampleNote = quote.sample ? ' SAMPLE DATA — not a real market price.' : '';
  const qDay = dublinParts(t).ymd;
  const kind = quote.kind || 'eod';

  if (kind === 'realtime' || kind === 'delayed') {
    const delay = Number(quote.delayMinutes ?? (kind === 'delayed' ? 20 : 0));
    const open = isMarketOpen(now);
    const session = currentOrLastSession(now);
    let fresh;
    if (open) fresh = ageMinutes <= delay + graceMin;
    else fresh = qDay >= session; // last print of the most recent session
    if (!fresh) {
      return { status: 'stale', label: `Stale (${fmtAge(ageMinutes)} old)`, usable: false, ageMinutes,
        message: `Latest price is from ${t.toISOString()} — older than expected for a ${kind} feed. Do not treat it as current.${sampleNote}` };
    }
    const label = kind === 'realtime' ? 'Real-time' : `Delayed ~${delay} min${open ? '' : ' (market closed)'}`;
    return { status: kind, label, usable: true, ageMinutes,
      message: `${label}. Price time ${t.toISOString()}.${sampleNote}` };
  }

  // End-of-day bar. Allow one trading day of publication lag after the last completed session.
  const expected = lastCompletedSession(now);
  const oldestOk = previousTradingDay(expected);
  if (qDay < oldestOk) {
    return { status: 'stale', label: `Stale EOD (${qDay})`, usable: false, ageMinutes,
      message: `Latest end-of-day close is for ${qDay}; expected ${expected}. Data is stale.${sampleNote}` };
  }
  return { status: 'eod', label: `End-of-day close ${qDay}`, usable: true, ageMinutes,
    message: `End-of-day closing price for ${qDay}; not an intraday price.${sampleNote}` };
}

export function fmtAge(min) {
  if (min == null) return 'unknown';
  if (min < 90) return `${min} min`;
  if (min < 60 * 48) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / 1440)} days`;
}
