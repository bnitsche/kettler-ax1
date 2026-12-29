// Browser-side helpers for GPX routes: the track from GET /api/programs/{id}/track as typed arrays in local
// metres, interpolated height/grade/heading, the next-climb hint, and the texts shown around them.

import { LEVEL_COLORS, gradeLevel } from './profile-view.js';
import { decimal1, km } from './format.js';

const EARTH_R = 6371000;

/** Track JSON (lat/lon/ele/head per step_m) to typed arrays; x/y are metres east/north of the first point. */
export function prepareTrack(track) {
  const n = track.lat.length;
  const step = track.step_m;
  const r = Math.PI / 180;
  const cosLat = Math.cos(track.lat[0] * r);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = (track.lon[i] - track.lon[0]) * r * EARTH_R * cosLat;
    y[i] = (track.lat[i] - track.lat[0]) * r * EARTH_R;
  }
  return {
    step,
    length: Math.max(0, n - 1) * step,
    ele: Float64Array.from(track.ele),
    x,
    y,
    head: Float64Array.from(track.head),
    lat: track.lat,
    lon: track.lon,
  };
}

function sample(t, arr, d) {
  if (arr.length < 2) return arr[0] ?? 0;
  const pos = Math.min(Math.max(d, 0), t.length) / t.step;
  const i = Math.min(arr.length - 2, Math.floor(pos));
  return arr[i] + (arr[i + 1] - arr[i]) * (pos - i);
}

/** Height in metres at distance d (clamped to the route). */
export function heightAt(t, d) {
  return sample(t, t.ele, d);
}

/** Grade (0.05 = 5 %) over d ± span metres, clamped at the ends of the route. */
export function gradeAt(t, d, span = 25) {
  const a = Math.max(d - span, 0);
  const b = Math.min(d + span, t.length);
  return b > a ? (heightAt(t, b) - heightAt(t, a)) / (b - a) : 0;
}

/** Heading in radians (unwrapped, 0 = east, counter-clockwise) at distance d. */
export function headAt(t, d) {
  return sample(t, t.head, d);
}

/** [latitude, longitude] at distance d (clamped to the route). */
export function latLngAt(t, d) {
  return [sample(t, t.lat, d), sample(t, t.lon, d)];
}

const toCompass =(deg) => ((deg % 360) + 360) % 360;

/**
 * Map bearing in degrees (0 = north, clockwise) from distance d towards the point aheadM further on the route; near
 * the end, where that point shrinks onto d, the route's own heading.
 */
export function bearingAhead(t, d, aheadM = 80) {
  const here = Math.min(Math.max(d, 0), t.length);
  const there = Math.min(here + aheadM, t.length);
  const dx = sample(t, t.x, there) - sample(t, t.x, here);
  const dy = sample(t, t.y, there) - sample(t, t.y, here);
  if (Math.hypot(dx, dy) < 1) return toCompass(90 - (headAt(t, here) * 180) / Math.PI);
  return toCompass((Math.atan2(dx, dy) * 180) / Math.PI);
}

/** Angle cur turned by the share k (0…1) towards target the shorter way round, in [0, 360). */
export function turnToward(cur, target, k) {
  const diff = ((((target - cur) % 360) + 540) % 360) - 180;
  return toCompass(cur + diff * k);
}

/** The smaller angle in degrees between two bearings, 0…180. */
export function angleGap(a, b) {
  return Math.abs(((((b - a) % 360) + 540) % 360) - 180);
}

/**
 * Share of the route's Web Mercator length at every point, 0…1. MapLibre's `line-progress` runs by that length, which
 * grows with sec(latitude), so on a long north-south route it drifts from the share in metres.
 */
export function mercatorShares(t) {
  const n = t.lat.length;
  const r = Math.PI / 180;
  const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * r) / 2));
  const shares = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    shares[i] = shares[i - 1] + Math.hypot((t.lon[i] - t.lon[i - 1]) * r, mercY(t.lat[i]) - mercY(t.lat[i - 1]));
  }
  const total = shares[n - 1];
  if (total > 0) for (let i = 1; i < n; i++) shares[i] /= total;
  return shares;
}

/** The `line-progress` share at distance d (clamped to the route), from `mercatorShares(t)`. */
export function shareAt(t, shares, d) {
  return sample(t, shares, d);
}

/** Same steps and colours as the load levels in the profile view: below -2, 3, 6, 9 % and above. */
export const GRADE_COLORS = LEVEL_COLORS;

export function gradeColor(g) {
  return GRADE_COLORS[gradeLevel(g)];
}

/** The same step for text, readable on the page background. */
export function gradeTextColor(g) {
  return `var(--level-${gradeLevel(g)}-text)`;
}

const CLIMB_HORIZON_M = 3000;
const CLIMB_MIN_M = 200;

/**
 * The next climb within 3 km: starts at 3 % (200 m average), ends below 2 %, at least 200 m long.
 * `at` is the distance to its start, `open` marks one that is still going at the horizon.
 */
export function nextClimb(t, d0) {
  const horizon = Math.min(t.length, d0 + CLIMB_HORIZON_M);
  let start = null;
  // d is the centre of the 200 m window the grade is averaged over, so a climb under way shows up as "now".
  for (let d = d0; d < horizon; d += 20) {
    const g = gradeAt(t, d, 100);
    if (start === null && g >= 0.03) start = d;
    if (start !== null && g < 0.02) {
      if (d - start >= CLIMB_MIN_M) {
        return { at: start - d0, len: d - start, grade: (heightAt(t, d) - heightAt(t, start)) / (d - start) };
      }
      start = null;
    }
  }
  if (start !== null && horizon - start >= CLIMB_MIN_M) {
    return { at: start - d0, len: horizon - start, grade: (heightAt(t, horizon) - heightAt(t, start)) / (horizon - start), open: true };
  }
  return null;
}

export function climbText(c) {
  if (!c) return 'kein Anstieg in den nächsten 3 km';
  const when = c.at < 30 ? 'jetzt' : `in ${Math.round(c.at / 10) * 10} m`;
  const len = c.len >= 1000 ? `${km(c.len)} km` : `${Math.round(c.len / 10) * 10} m`;
  return `${when}: ${decimal1(c.grade * 100)} % auf ${c.open ? 'mind. ' : ''}${len}`;
}

/** Road heading relative to the camera, softly limited so hairpins turn at most maxDeg; 0 = no curves. */
export function displayHead(head, camYaw, maxDeg) {
  if (!maxDeg) return camYaw;
  const m = (maxDeg * Math.PI) / 180;
  return camYaw + m * Math.tanh((head - camYaw) / m);
}

/** "22,5 km · 1255 Hm · höchster Punkt 2474 m" */
export function routeStatsText(stats) {
  return `${km(stats.length_m)} km · ${Math.round(stats.gain_m)} Hm · höchster Punkt ${Math.round(stats.max_ele_m)} m`;
}

/** "Gang 9 · 50/21": the virtual gear with front and rear sprocket. */
export function gearText(r) {
  return `Gang ${r.gear} · ${r.front}/${r.rear}`;
}

/** "12,4 / 22,5 km": ridden and total distance. */
export function progressText(posM, lengthM) {
  return `${km(posM)} / ${km(lengthM)} km`;
}
