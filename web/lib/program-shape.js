// Small shapes of the programs for the training selection (SVG path data), and which program is chosen at first.

import { programPath } from './chart.js';
import { expand } from './program-edit.js';

const MIN_SCALE_WATTS = 200; // easy programs alone must not look hard
const MIN_SPAN_M = 50; // a flat route must not look like a mountain
const FLOOR = 0.15; // share of the height below a route's lowest point
const FREE = 0.3; // height of the bar for a ride without a program

const num = (n) => String(Math.round(n * 10) / 10);

/** Watts at the top of every program shape: the highest of all `programs`, so a hard one looks higher than an easy one. */
export function sharedMax(programs) {
  const watts = programs.flatMap((p) => (p.blocks || []).flatMap((b) => (b.steps || []).flatMap((s) => [s.start_watts, s.end_watts])));
  return watts.reduce((a, b) => Math.max(a, b), MIN_SCALE_WATTS);
}

/** Target watts over time; `max` from `sharedMax`. "" without steps. */
export function programShape(program, w, h, max) {
  const segments = expand(program);
  const total = segments.reduce((sum, s) => sum + s.duration_secs, 0);
  return total > 0 ? programPath(segments, total, w, h, max) : '';
}

/** Height profile of a route from evenly spaced `heights`; uses its own range. "" with fewer than two heights. */
export function heightShape(heights, w, h) {
  if (!heights || heights.length < 2) return '';
  const lo = Math.min(...heights);
  const span = Math.max(Math.max(...heights) - lo, MIN_SPAN_M);
  const pts = heights.map((e, i) => `${num((i / (heights.length - 1)) * w)},${num((1 - FLOOR) * h * (1 - (e - lo) / span))}`);
  return `M0,${num(h)} L${pts.join(' ')} ${num(w)},${num(h)} Z`;
}

/** A flat bar: ride without a program. */
export function freeShape(w, h) {
  const y = num(h * (1 - FREE));
  return `M0,${num(h)} L0,${y} ${num(w)},${y} ${num(w)},${num(h)} Z`;
}

/** Id of the program of the newest finished ride (`rides` newest first); null = free ride, also without rides or when the program is gone. */
export function lastChoice(rides, programs) {
  const last = (rides || []).find((r) => r.finished);
  return last && programs.some((p) => p.id === last.program_id) ? last.program_id : null;
}
