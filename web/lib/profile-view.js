// Pure helpers for the profile and elevation grid ride views.
import { duration } from './format.js';

/** Height at time `t` by linear interpolation of `[secs, height]` points; clamped outside, 0 when empty. */
export function heightAt(points, t) {
  if (!points || points.length === 0) return 0;
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [t1, h1] = points[i];
    if (t <= t1) {
      const [t0, h0] = points[i - 1];
      return t1 === t0 ? h1 : h0 + ((h1 - h0) * (t - t0)) / (t1 - t0);
    }
  }
  return points[points.length - 1][1];
}

/** Points from `now` on, starting with `[now, heightNow]`, all shifted so the preview passes through `heightNow`. */
export function shiftedPreview(points, now, heightNow) {
  const dy = heightNow - heightAt(points, now);
  const rest = (points || []).filter((p) => p[0] > now).map((p) => [p[0], p[1] + dy]);
  return [[now, heightNow], ...rest];
}

/** Load colours from easy (blue) to hard (red); the values belong to the background (themes.css). */
export const LEVEL_COLORS = [0, 1, 2, 3, 4].map((i) => `var(--level-${i})`);

/** Load step 0 (blue) to 4 (red) by watts relative to the rider's flat-ground watts. */
export function loadLevel(watts, flatWatts) {
  if (!(flatWatts > 0)) return 1;
  const r = watts / flatWatts;
  if (r < 1) return 0;
  if (r < 1.5) return 1;
  if (r < 2) return 2;
  if (r < 2.5) return 3;
  return 4;
}

const peak = (s) => Math.max(s.start_watts, s.end_watts);
const endOf = (s) => s.start_secs + s.duration_secs;
const currentOf = (segments, t) => (segments || []).find((s) => t >= s.start_secs && t < endOf(s)) || null;

/** Target watts at `t` (ramps linear), or null outside the program. */
export function targetAt(segments, t) {
  const s = currentOf(segments, t);
  if (!s) return null;
  if (s.duration_secs <= 0) return s.start_watts;
  return s.start_watts + ((s.end_watts - s.start_watts) * (t - s.start_secs)) / s.duration_secs;
}

const wattsText = (s) => (s.start_watts === s.end_watts ? `${s.start_watts} W` : `${s.start_watts}–${s.end_watts} W`);

/** True when a segment label already names watts ("Stufe 110 W", "60–100 W"), so they need not be repeated. */
export function labelHasWatts(label) {
  return /\d\s*W\b/.test(label || '');
}

/** Hint for the next segment harder than the current one, or the time to the end; '' outside the program. */
export function nextHarder(segments, now) {
  const cur = currentOf(segments, now);
  if (!cur) return '';
  const next = segments.find((s) => s.start_secs > now && peak(s) > peak(cur));
  if (next) {
    const name = labelHasWatts(next.label) ? next.label : `${next.label} ${wattsText(next)}`;
    return `in ${duration(next.start_secs - now)}: ${name}, ${duration(next.duration_secs)}`;
  }
  const end = Math.max(...segments.map(endOf));
  return `Ende in ${duration(end - now)}`;
}

/** Visible time window of the profile: a minute back, eight minutes ahead. */
export function profileWindow(now) {
  return [now - 60, now + 480];
}

/** Load step at `t` for the colouring; green where no target applies (gaps, after the end, free ride). */
export function levelAt(segments, t, flatWatts) {
  const target = targetAt(segments, t);
  return target == null ? 1 : loadLevel(target, flatWatts);
}

/**
 * Pieces of `from … to` with one load step each: cut at the segment bounds and, inside ramps, every `step`
 * seconds (each piece takes the step at its middle); neighbours with the same step are merged.
 */
export function colorPieces(segments, from, to, flatWatts, step = 10) {
  if (!(to > from)) return [];
  const cuts = new Set([from, to]);
  for (const s of segments || []) {
    for (const c of [s.start_secs, endOf(s)]) if (c > from && c < to) cuts.add(c);
    if (s.start_watts !== s.end_watts) {
      for (let c = s.start_secs + step; c < endOf(s); c += step) if (c > from && c < to) cuts.add(c);
    }
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    const level = levelAt(segments, (a + b) / 2, flatWatts);
    const prev = out[out.length - 1];
    if (prev && prev.level === level) prev.to = b;
    else out.push({ from: a, to: b, level });
  }
  return out;
}

/** The part of a `[secs, height]` curve between `a` and `b`, with interpolated ends; [] where the curve has nothing. */
export function curveSlice(curve, a, b) {
  if (!curve || curve.length === 0) return [];
  const from = Math.max(a, curve[0][0]);
  const to = Math.min(b, curve[curve.length - 1][0]);
  if (!(to > from)) return [];
  const inner = curve.filter((p) => p[0] > from && p[0] < to);
  return [[from, heightAt(curve, from)], ...inner, [to, heightAt(curve, to)]];
}

const MIN_SPAN_M = 10;

/** Height axis of the profile window: the heights shown, at least 10 m around their middle, plus 10 % margin. */
export function windowRange(heights) {
  const valid = (heights || []).filter((h) => typeof h === 'number' && Number.isFinite(h));
  let lo = valid.length ? Math.min(...valid) : 0;
  let hi = valid.length ? Math.max(...valid) : 0;
  if (hi - lo < MIN_SPAN_M) {
    const mid = (lo + hi) / 2;
    lo = mid - MIN_SPAN_M / 2;
    hi = mid + MIN_SPAN_M / 2;
  }
  const margin = (hi - lo) * 0.1;
  return { min: lo - margin, max: hi + margin };
}

/** Watts of a segment: "170 W", a ramp "100–200 W". */
export const segmentWatts = wattsText;

/** Colour step 0–4 of a grade (0.05 = 5 %): below -2, 3, 6, 9 % and above; the steps of the load levels. */
export function gradeLevel(g) {
  const p = g * 100;
  return p < -2 ? 0 : p < 3 ? 1 : p < 6 ? 2 : p < 9 ? 3 : 4;
}

// Height of a prepared track (`{ step, length, ele }`, see route.js) at distance `d`; not imported from route.js,
// which itself builds on this module.
function eleAt(t, d) {
  const pos = Math.min(Math.max(d, 0), t.length) / t.step;
  const i = Math.min(t.ele.length - 2, Math.floor(pos));
  return t.ele.length < 2 ? (t.ele[0] ?? 0) : t.ele[i] + (t.ele[i + 1] - t.ele[i]) * (pos - i);
}

/**
 * Pieces of `d1 … d2` metres of a prepared track, each `step` metres long on the grid of multiples of `step`
 * (the first one is the piece containing `d1`, the last one ends at the route's end at most) as
 * `{ d, grade }`: its start and its mean grade (0.05 = 5 %).
 */
export function gradeSegments(t, d1, d2, step) {
  const out = [];
  if (!(d2 > d1)) return out;
  for (let d = Math.floor(d1 / step) * step; d < d2 && d < t.length; d += step) {
    const end = Math.min(d + step, t.length);
    out.push({ d, grade: (eleAt(t, end) - eleAt(t, d)) / (end - d) });
  }
  return out;
}
