// Pure helpers for the elevation grid ride view: depth scale, side terrain, the smoothed ride clock and, on route
// rides, the smoothed position and the curved road the grid is laid along.

import { headAt, displayHead } from './route.js';

/** Metres of depth per second of program (about 25 km/h); fixed so a program always looks the same. */
export const SECS_TO_M = 7;
/** Fixed vertical exaggeration of the modelled height. */
export const EXAG = 2;
/** Half width of the road in metres; the terrain beside it starts at the road's height. */
export const ROAD_M = 4;

// Hill amplitude and the distance over which the terrain rises from the road edge to full hills.
const HILL_M = 40;
const BLEND_M = 250;
// Live values come once per second; between two of them the clock runs on for at most this long.
const MAX_LEAD_SECS = 1.5;

const smoothstep = (t) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

function hash(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Smooth value noise in 0 … 1, deterministic in its position. */
function noise(x, y) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/**
 * Height of the side terrain in metres relative to the road, at depth `dAbs` (metres from the ride's start) and
 * `x` metres beside the road's middle: 0 on the road, then rising into hills over 250 m. Same place, same height.
 */
export function terrainHeight(dAbs, x) {
  const ax = Math.abs(x);
  if (ax <= ROAD_M) return 0;
  const side = smoothstep((ax - ROAD_M) / BLEND_M);
  const hills = (noise(x / 180, dAbs / 220) - 0.35) * HILL_M + (noise(x / 60, dAbs / 70) - 0.5) * 12;
  return side * (hills + ax * 0.04);
}

/**
 * Ride time for drawing: the last live `rideSecs`, counted on since it arrived (`receivedAtMs`) up to `nowMs`,
 * by at most 1.5 s; standing still when the ride is not active.
 */
export function smoothNow(rideSecs, receivedAtMs, nowMs, active) {
  if (!active) return rideSecs;
  const lead = Math.min(MAX_LEAD_SECS, Math.max(0, (nowMs - receivedAtMs) / 1000));
  return rideSecs + lead;
}

// A new anchor rarely matches the clock counted on exactly; the difference fades over this time.
const CATCH_UP_SECS = 0.3;
// Below a thousandth the difference counts as gone (after about 2.1 s).
const CATCH_UP_DONE_MS = CATCH_UP_SECS * 1000 * Math.log(1000);

/**
 * Ride time shown at `nowMs` for the anchor `{ rideSecs, receivedAt, active, offset }`: the clock counted on plus the
 * difference to the previous anchor (`offset`), faded out over 0.3 s (0 once below a thousandth).
 */
export function shownAt(anchor, nowMs) {
  return smoothNow(anchor.rideSecs, anchor.receivedAt, nowMs, anchor.active) + catchUp(anchor, nowMs);
}

/** What is left at `nowMs` of the anchor's `offset` to the previous one (fading over 0.3 s). */
function catchUp(anchor, nowMs) {
  const since = Math.max(0, nowMs - anchor.receivedAt);
  return since >= CATCH_UP_DONE_MS ? 0 : anchor.offset * Math.exp(-since / 1000 / CATCH_UP_SECS);
}

/**
 * Route position for drawing at `nowMs` for the anchor `{ pos, mps, receivedAt, active, offset }`: the last live
 * position plus speed (m/s) times the time since it arrived, by at most 1.5 s, standing still when the ride is not
 * active; the difference to the previous anchor (`offset`) fades like in `shownAt`.
 */
export function smoothPos(anchor, nowMs) {
  const lead = anchor.active ? Math.min(MAX_LEAD_SECS, Math.max(0, (nowMs - anchor.receivedAt) / 1000)) : 0;
  return anchor.pos + anchor.mps * lead + catchUp(anchor, nowMs);
}

/**
 * Whether a live value moves the smoothed clock's anchor: only a new ride time or a phase change does. The server
 * sends more than one frame per second (status poll, tick, strap changes) and repeats the same ride time; taking
 * those as a new anchor would pull the counted-on clock back and make the grid pump or run backwards.
 */
export function newAnchor(prev, rideSecs, active) {
  return !prev || prev.rideSecs !== rideSecs || prev.active !== active;
}

/**
 * Whether the picture drawn `sinceMs` after the last anchor can no longer change by itself, so the grid may stop
 * drawing until new data or a resize: the camera has settled, nothing new is waiting, the anchor's catch-up `offset`
 * has faded out, and the clock stands (paused) or has run into its lead cap (no new ride time, e.g. the ergometer
 * is gone).
 */
export function gridStill({ active, sinceMs, settled, offset, dirty }) {
  if (!settled || dirty) return false;
  if (offset !== 0 && sinceMs < CATCH_UP_DONE_MS) return false;
  return !active || sinceMs >= MAX_LEAD_SECS * 1000;
}

/** Columns of the grid on route rides (metres beside the road's middle): the road, beside it an ever coarser grid. */
export const ROUTE_XS = [-360, -280, -210, -150, -100, -65, -38, -18, -ROAD_M,
  ROAD_M, 18, 38, 65, 100, 150, 210, 280, 360];

// The road's middle is summed up from the rider in steps of this length.
const CURVE_STEP_M = 5;
// On the inside of a curve a column at x metres beside the road would cross the road's middle once x reaches the
// curve's radius and fold the grid over; there the columns are pulled in softly to at most 0.8 of the smallest
// radius within +-20 m (one row before and after), so they bunch up in a hairpin's inside instead.
const INSIDE_SHARE = 0.8;
const INSIDE_REACH_M = 20;

/**
 * The road of a route ride laid out flat around the rider (origin), relative to the camera's yaw: `build(…)` sums up
 * the road's middle in 5 m steps along the shown heading (`displayHead`: the real heading, turns softly limited to
 * `maxDeg`, 0 = straight), from `back` metres behind the rider to `ahead` metres ahead; `point(d, x, out)` writes
 * the world position `d` metres along the road and `x` metres right of its middle (across the road, pulled in on
 * the inside of curves) into `out[0]`, `out[1]` and the offset used into `out[2]`, and returns it. The buffers are
 * reused from frame to frame.
 */
export function roadFrame() {
  let heads = new Float64Array(0);
  let cx = heads;
  let cy = heads;
  // Largest curvature (1/m) to the left and to the right within the reach, per sample.
  let leftK = heads;
  let rightK = heads;
  let n = 0;
  // Distance (relative to the rider) of the first sample.
  let first = 0;

  function build({ track, pos, camYaw, maxDeg, back, ahead }) {
    const i0 = Math.ceil(back / CURVE_STEP_M) + 1;
    first = -i0 * CURVE_STEP_M;
    n = i0 + Math.ceil(ahead / CURVE_STEP_M) + 2;
    if (heads.length < n) {
      heads = new Float64Array(n);
      cx = new Float64Array(n);
      cy = new Float64Array(n);
      leftK = new Float64Array(n);
      rightK = new Float64Array(n);
    }
    for (let i = 0; i < n; i++) heads[i] = displayHead(headAt(track, pos + first + i * CURVE_STEP_M), camYaw, maxDeg);
    cx[i0] = 0;
    cy[i0] = 0;
    for (let i = i0; i < n - 1; i++) {
      const h = (heads[i] + heads[i + 1]) / 2;
      cx[i + 1] = cx[i] + CURVE_STEP_M * Math.cos(h);
      cy[i + 1] = cy[i] + CURVE_STEP_M * Math.sin(h);
    }
    for (let i = i0; i > 0; i--) {
      const h = (heads[i] + heads[i - 1]) / 2;
      cx[i - 1] = cx[i] - CURVE_STEP_M * Math.cos(h);
      cy[i - 1] = cy[i] - CURVE_STEP_M * Math.sin(h);
    }
    const reach = Math.round(INSIDE_REACH_M / CURVE_STEP_M);
    for (let i = 0; i < n; i++) {
      let l = 0;
      let r = 0;
      for (let j = Math.max(1, i - reach); j <= Math.min(n - 2, i + reach); j++) {
        const k = (heads[j + 1] - heads[j - 1]) / (2 * CURVE_STEP_M);
        if (k > l) l = k;
        if (-k > r) r = -k;
      }
      leftK[i] = l;
      rightK[i] = r;
    }
  }

  function point(d, x, out) {
    const k = Math.min(n - 1, Math.max(0, (d - first) / CURVE_STEP_M));
    const i = Math.min(n - 2, Math.floor(k));
    const f = k - i;
    const h = heads[i] + (heads[i + 1] - heads[i]) * f;
    // Left of the road (x < 0) is the inside of a left turn, right of it the inside of a right turn.
    const curv = x < 0 ? leftK[i] + (leftK[i + 1] - leftK[i]) * f : rightK[i] + (rightK[i + 1] - rightK[i]) * f;
    // Beyond the road's edge the distance e approaches the room left up to the limit, never quite reaching it, so
    // the columns stay apart and in order; the road itself keeps its width.
    let g = x;
    const e = Math.abs(x) - ROAD_M;
    if (curv > 0 && e > 0) {
      const room = Math.max(0, INSIDE_SHARE / curv - ROAD_M);
      g = Math.sign(x) * (ROAD_M + (room > 0 ? e / (1 + e / room) : 0));
    }
    out[0] = cx[i] + (cx[i + 1] - cx[i]) * f + g * Math.sin(h);
    out[1] = cy[i] + (cy[i + 1] - cy[i]) * f - g * Math.cos(h);
    out[2] = g;
    return out;
  }

  return { build, point };
}
