// Ride sums per day, ISO week or month in local time, and the comparison with the period before.

/** Bars per window. */
export const UNITS = { day: 30, week: 12, month: 12 };

const WEEK_MS = 7 * 86_400_000;

/** Local 00:00 of the day, of the week's Monday or of the month's 1st. */
export function periodStart(date, unit) {
  const y = date.getFullYear();
  const m = date.getMonth();
  if (unit === 'month') return new Date(y, m, 1);
  const d = date.getDate();
  if (unit === 'week') return new Date(y, m, d - ((date.getDay() + 6) % 7));
  return new Date(y, m, d);
}

/** `n` units later (negative: earlier) by calendar fields, keeping the clock time across DST. */
export function shift(date, unit, n) {
  const days = unit === 'week' ? 7 * n : unit === 'day' ? n : 0;
  const months = unit === 'month' ? n : 0;
  return new Date(date.getFullYear(), date.getMonth() + months, date.getDate() + days,
    date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds());
}

/** ISO 8601 week: weeks start on Monday, week 1 holds the year's first Thursday. */
export function isoWeek(date) {
  // Calendar day in UTC so DST cannot shift the arithmetic; the week's Thursday decides the year.
  const thursday = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate() + 3 - ((date.getDay() + 6) % 7));
  const year = new Date(thursday).getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const firstThursday = jan4.getTime() + (3 - ((jan4.getUTCDay() + 6) % 7)) * 86_400_000;
  return { year, week: 1 + Math.round((thursday - firstThursday) / WEEK_MS) };
}

export function finished(rides) {
  return rides.filter((r) => r.finished === true);
}

export function totals(rides) {
  const sum = { secs: 0, kj: 0, meters: 0, count: 0 };
  for (const r of rides) {
    sum.secs += r.ride_secs || 0;
    sum.kj += r.energy_kj || 0;
    sum.meters += r.distance_m || 0;
    sum.count += 1;
  }
  return sum;
}

/** Rides started in [start, end), newest first. */
export function ridesIn(rides, start, end) {
  const from = start.getTime();
  const to = end.getTime();
  return rides
    .filter((r) => r.started_at * 1000 >= from && r.started_at * 1000 < to)
    .sort((a, b) => b.started_at - a.started_at || b.id - a.id);
}

/**
 * The buckets of one window, oldest first. `page` 0 ends with the current period, 1 is the window
 * before; negative pages count as 0. Only finished rides count.
 */
export function buildWindow(rides, unit, now, page) {
  const n = UNITS[unit];
  const current = periodStart(now, unit);
  const last = shift(current, unit, -n * Math.max(0, page || 0));
  const done = finished(rides);
  // Each bucket ends where the next starts, also where local midnight is skipped by DST.
  const starts = Array.from({ length: n + 1 }, (_, i) => shift(last, unit, i - (n - 1)));
  return starts.slice(0, n).map((start, i) => {
    const end = starts[i + 1];
    const inside = ridesIn(done, start, end);
    return { start, end, current: start.getTime() === current.getTime(), rides: inside, totals: totals(inside) };
  });
}

// ---- Text --------------------------------------------------------------------
// Own German names instead of Intl, so the text does not depend on the browser's locale data.
const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

const dayMonth = (d) => `${d.getDate()}. ${MONTHS_SHORT[d.getMonth()]}`;
const kw = (d) => `KW${isoWeek(d).week}`;

/** Seconds as "h:mm", rounded down to minutes (8100 → "2:15"). */
export function hoursMinutes(secs) {
  const m = Math.floor(Math.max(0, secs || 0) / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** A time difference as signed "h:mm", cut to whole minutes first so "+0:00" cannot appear green. */
export function signedDuration(secs) {
  return signed(Math.trunc(secs / 60) * 60 || 0, hoursMinutes);
}

/** A difference with its sign: "+3:05", "−210", "±0". */
export function signed(diff, format) {
  if (diff === 0) return `±${format(0)}`;
  return `${diff > 0 ? '+' : '−'}${format(Math.abs(diff))}`;
}

/** " 2025" when `year` is not the current one, else "". */
const otherYear = (year, now) => (year === now.getFullYear() ? '' : ` ${year}`);

/** "Mi, 21. Oktober", "KW44 · 26. Okt – 1. Nov", "Oktober 2026"; days and weeks of another year name it. */
export function bucketTitle(bucket, unit, now = new Date()) {
  const s = bucket.start;
  if (unit === 'month') return `${MONTHS[s.getMonth()]} ${s.getFullYear()}`;
  if (unit === 'week') {
    return `${kw(s)}${otherYear(isoWeek(s).year, now)} · ${dayMonth(s)} – ${dayMonth(shift(bucket.end, 'day', -1))}`;
  }
  return `${WEEKDAYS[s.getDay()]}, ${s.getDate()}. ${MONTHS[s.getMonth()]}${otherYear(s.getFullYear(), now)}`;
}

/**
 * The span a window covers: "1.–30. Oktober", "16. Sep – 15. Okt", "KW33–KW44", "Nov 2025 – Okt 2026";
 * with the year when it is not the current one or the window crosses New Year.
 */
export function windowLabel(buckets, unit, now = new Date()) {
  const a = buckets[0].start;
  const b = buckets[buckets.length - 1].start;
  const monthYear = (d) => `${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}`;
  if (unit === 'month') return `${monthYear(a)} – ${monthYear(b)}`;
  if (unit === 'week') {
    const ya = isoWeek(a).year;
    const yb = isoWeek(b).year;
    if (ya !== yb) return `${kw(a)} ${ya} – ${kw(b)} ${yb}`;
    return `${kw(a)}–${kw(b)}${otherYear(yb, now)}`;
  }
  if (a.getFullYear() !== b.getFullYear()) return `${a.getDate()}. ${monthYear(a)} – ${b.getDate()}. ${monthYear(b)}`;
  const year = otherYear(b.getFullYear(), now);
  if (a.getMonth() !== b.getMonth()) return `${dayMonth(a)} – ${dayMonth(b)}${year}`;
  return `${a.getDate()}.–${b.getDate()}. ${MONTHS[b.getMonth()]}${year}`;
}

/** Axis text under bar `index`: every 2nd day and week counted from the right, every month. */
export function axisLabel(buckets, index, unit) {
  const s = buckets[index].start;
  const fromRight = buckets.length - 1 - index;
  if (unit === 'month') return MONTHS_SHORT[s.getMonth()];
  if (fromRight % 2 !== 0) return '';
  return unit === 'week' ? String(isoWeek(s).week) : `${s.getDate()}.`;
}

const MAX_LINES = 4;
const TIME_STEPS_MIN = [5, 10, 15, 30, 60, 120, 180, 300, 600];
const decades = (mantissas) => [0, 1, 2, 3, 4, 5].flatMap((e) => mantissas.map((m) => m * 10 ** e));

/**
 * The y-axis for a bar metric (`max` in seconds, kJ, km or rides): the smallest round step that needs
 * at most four lines, the axis top, and the line labels; the top one carries the unit.
 */
export function axisScale(max, metric) {
  if (!(max > 0)) return { top: 0, steps: [], labels: [] };
  const candidates = metric === 'secs' ? TIME_STEPS_MIN.map((m) => m * 60) : decades([1, 2, 5]);
  const step = candidates.find((c) => Math.ceil(max / c) <= MAX_LINES) || candidates[candidates.length - 1];
  const lines = Math.ceil(max / step);
  const steps = Array.from({ length: lines }, (_, i) => (i + 1) * step);
  const text = (v) => (metric === 'secs' ? hoursMinutes(v) : String(v));
  const unit = { secs: 'h', kj: 'kJ', km: 'km', count: steps[lines - 1] === 1 ? 'Fahrt' : 'Fahrten' }[metric];
  return { top: steps[lines - 1], steps, labels: steps.map((v, i) => (i === lines - 1 ? `${text(v)} ${unit}` : text(v))) };
}

// ---- Remembered view -----------------------------------------------------------
const STORAGE_KEY = 'kettler.stats_view';

/** Bar metrics and their button texts. */
export const METRICS = ['secs', 'kj', 'km', 'count'];
export const METRIC_TEXT = { secs: 'Zeit', kj: 'kJ', km: 'km', count: 'Fahrten' };

export const DEFAULT_VIEW = { unit: 'day', metric: 'secs' };

/** Parses the stored JSON; unknown or malformed values fall back to day and time. */
export function parseView(text) {
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // Not JSON: use the defaults.
  }
  return {
    unit: data && Object.hasOwn(UNITS, data.unit) ? data.unit : DEFAULT_VIEW.unit,
    metric: data && METRICS.includes(data.metric) ? data.metric : DEFAULT_VIEW.metric,
  };
}

const defaultStorage = () => {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
};

export function loadView(storage = defaultStorage()) {
  try {
    return parseView(storage.getItem(STORAGE_KEY));
  } catch {
    return { ...DEFAULT_VIEW };
  }
}

export function saveView(view, storage = defaultStorage()) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ unit: view.unit, metric: view.metric }));
  } catch {
    // Private mode or storage disabled: the choice is only kept for this page.
  }
}

// ---- Comparison ------------------------------------------------------------------
/** Where the previous period stops when the current one is still running: the same point in time. */
function previousCutoff(unit, now, prevStart, prevEnd) {
  if (unit === 'week') return shift(now, 'week', -1);
  const day = now.getDate();
  const daysInPrev = new Date(prevStart.getFullYear(), prevStart.getMonth() + 1, 0).getDate();
  if (day > daysInPrev) return prevEnd;
  return new Date(prevStart.getFullYear(), prevStart.getMonth(), day,
    now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
}

/**
 * The bucket's totals minus the previous period's, a running period only up to the same point in
 * time. `null` for days and when the previous period has no finished ride.
 */
export function comparison(rides, bucket, unit, now) {
  if (unit === 'day') return null;
  const start = shift(bucket.start, unit, -1);
  let end = bucket.start;
  if (bucket.current) {
    const cutoff = previousCutoff(unit, now, start, end);
    if (cutoff < end) end = cutoff;
  }
  const prev = totals(ridesIn(finished(rides), start, end));
  if (prev.count === 0) return null;
  const t = bucket.totals;
  return { secs: t.secs - prev.secs, kj: t.kj - prev.kj, meters: t.meters - prev.meters, count: t.count - prev.count };
}
