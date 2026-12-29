// Ride view "Profil" (spec 4.2): the whole program as a flat height profile, the next minutes large, the next
// harder segment and the big values. The height curve is the ridden one up to now and the program preview
// (shifted onto the current height) after it; the area is coloured by the target relative to the flat watts.

import { el } from '../lib/dom.js';
import { svgEl, attachTap } from '../lib/chart-dom.js';
import { downsample } from '../lib/chart.js';
import { mmss, km } from '../lib/format.js';
import { bandValues } from '../lib/big-view.js';
import { elevationRange, elevationSteps, gainText } from '../lib/elevation.js';
import {
  shiftedPreview, LEVEL_COLORS, nextHarder, profileWindow, colorPieces, curveSlice, windowRange, segmentWatts, labelHasWatts,
  gradeSegments, gradeLevel,
} from '../lib/profile-view.js';
import { heightAt as trackHeightAt, climbText, nextClimb, gearText, progressText } from '../lib/route.js';

const W = 1000;
const TOP_H = 60;
const MAIN_H = 200;
// Points of the ridden curve in the whole-program profile at most; long rides are downsampled.
const TRACE_POINTS = 2000;
// A segment label narrower than this (px) is left out rather than cut to nothing.
const MIN_MARK_PX = 56;
// Room above the curve of the window for the segment labels, as a share of the height span.
const MARK_ROOM = 0.5;
// Routes: the big window shows 100 m behind and 2 km ahead; grades are told per 100 m from 1.5 % on.
const ROUTE_BACK_M = 100;
const ROUTE_AHEAD_M = 2000;
const GRADE_PIECE_M = 100;
const GRADE_MIN = 0.015;
// A grade label needs this many px; narrower pieces show every n-th one.
const GRADE_LABEL_PX = 38;

const num = (n) => String(Math.round(n * 10) / 10);

/**
 * One height profile in a `W` x `height` viewBox, stretched to its box: coloured area pieces, the line on top,
 * a dot for "now" (HTML, so it stays round). With `axis`, metre lines and labels; with `marks`, segment bounds
 * with watts and name. `draw(…)` redraws everything.
 */
function profileChart({ height, axis = false, marks = false }) {
  const gridLines = svgEl('g', { class: 'grid' });
  const areas = svgEl('g');
  const bounds = svgEl('g', { class: 'pv-bounds' });
  const line = svgEl('polyline', { class: 'pv-line', 'vector-effect': 'non-scaling-stroke' });
  const svgNode = svgEl('svg', { viewBox: `0 0 ${W} ${height}`, preserveAspectRatio: 'none', class: 'chart-svg' });
  svgNode.append(gridLines, areas, bounds, line);
  const labels = el('div', { class: 'grid-labels', 'aria-hidden': 'true' });
  const markLayer = el('div', { class: 'pv-marks', 'aria-hidden': 'true' });
  const dot = el('div', { class: 'pv-dot', hidden: true });
  const body = el('div', { class: 'pv-body' }, svgNode, labels, markLayer, dot);

  /**
   * `past`/`future`: `[secs, height]` curves; `from … to` the time shown; `range` the height axis; `pieces` the
   * coloured stretches of the future (`{from, to, level}`); `pastLevel` null for grey, else the step of the
   * ridden part (free ride); `segments` for the marks; `now` and `heightNow` for the dot. `axisMax`: no metre
   * line above it (the room left for the segment labels). `percents` (routes, instead of `segments`): `{ a, b, grade }`
   * pieces in the x unit, labelled with their grade.
   */
  function draw({ past, future, from, to, range, pieces, pastLevel, segments, percents, now, heightNow, axisMax = range.max }) {
    const x = (t) => ((t - from) / (to - from)) * W;
    const y = (h) => Math.min(height, Math.max(0, height - ((h - range.min) / (range.max - range.min)) * height));
    const area = (pts, cls, color) => {
      const d = `M${num(x(pts[0][0]))},${height} ${pts.map((p) => `L${num(x(p[0]))},${num(y(p[1]))}`).join(' ')} L${num(x(pts[pts.length - 1][0]))},${height} Z`;
      const node = svgEl('path', { class: cls, d });
      if (color) node.style.fill = color;
      return node;
    };

    const shown = [];
    const pastPts = curveSlice(past, from, Math.min(now, to));
    if (pastPts.length) shown.push(area(pastPts, pastLevel == null ? 'pv-area done' : 'pv-area', pastLevel == null ? null : LEVEL_COLORS[pastLevel]));
    for (const p of pieces) {
      const pts = curveSlice(future, p.from, p.to);
      if (pts.length) shown.push(area(pts, 'pv-area', LEVEL_COLORS[p.level]));
    }
    areas.replaceChildren(...shown);
    const linePts = [...pastPts, ...curveSlice(future, Math.max(from, now), to)];
    line.setAttribute('points', linePts.map((p) => `${num(x(p[0]))},${num(y(p[1]))}`).join(' '));

    if (axis) {
      const steps = elevationSteps({ min: range.min, max: axisMax }).filter((v) => v <= axisMax);
      gridLines.replaceChildren(...steps.map((v) => svgEl('line', { x1: 0, x2: W, y1: num(y(v)), y2: num(y(v)), 'vector-effect': 'non-scaling-stroke' })));
      // Under the segment labels the highest metre label goes below its line.
      const below = axisMax < range.max;
      labels.replaceChildren(...steps.map((v, i) => {
        const top = below && i === steps.length - 1;
        const span = el('span', { class: top ? 'grid-label top pv-axis' : 'grid-label pv-axis' }, `${v} m`);
        span.style.bottom = `${((v - range.min) / (range.max - range.min)) * 100}%`;
        return span;
      }));
    }

    if (marks && percents) {
      bounds.replaceChildren();
      const px = body.clientWidth / W;
      const pieceM = Math.max(1, ...percents.map((p) => p.b - p.a));
      const every = Math.max(1, Math.ceil(GRADE_LABEL_PX / (((pieceM / (to - from)) * W * px) || 1)));
      markLayer.replaceChildren(...percents.flatMap((p, i) => {
        if (Math.abs(p.grade) < GRADE_MIN || i % every !== 0) return [];
        const mark = el('div', { class: 'pv-mark pv-grade' }, `${Math.round(p.grade * 100)} %`);
        mark.style.left = `${(x(p.a) / W) * 100}%`;
        mark.style.width = `${(((p.b - p.a) * every) / (to - from)) * 100}%`;
        return [mark];
      }));
    } else if (marks) {
      const inView = (segments || []).filter((s) => s.start_secs < to && s.start_secs + s.duration_secs > from);
      bounds.replaceChildren(...inView.filter((s) => s.start_secs > from).map((s) => {
        const bx = num(x(s.start_secs));
        return svgEl('line', { x1: bx, x2: bx, y1: 0, y2: height, 'vector-effect': 'non-scaling-stroke' });
      }));
      const px = body.clientWidth / W;
      markLayer.replaceChildren(...inView.flatMap((s) => {
        const a = x(Math.max(from, s.start_secs));
        const b = x(Math.min(to, s.start_secs + s.duration_secs));
        if ((b - a) * px < MIN_MARK_PX) return [];
        // A label that names its watts ("Stufe 110 W") would only repeat the bold line.
        const mark = el('div', { class: 'pv-mark' }, el('span', { class: 'pv-mark-watts' }, segmentWatts(s)),
          ...(labelHasWatts(s.label) ? [] : [el('span', { class: 'pv-mark-name' }, s.label)]));
        mark.style.left = `${(a / W) * 100}%`;
        mark.style.width = `${((b - a) / W) * 100}%`;
        return [mark];
      }));
    }

    dot.hidden = !(now >= from && now <= to);
    dot.style.left = `${(x(now) / W) * 100}%`;
    dot.style.top = `${(y(heightNow) / height) * 100}%`;
  }

  return { body, draw };
}

/** Ridden curve, shifted program preview and colouring of a live ride at `now` (shared by profile and grid). */
function rideCurves(ride, points, now) {
  const program = Boolean(ride.segments);
  const heightNow = ride.elevation_m ?? 0;
  const ridden = (pts) => pts.filter((p) => p.elevation != null && p.t <= now).map((p) => [p.t, p.elevation]);
  const future = program && ride.elevation_preview ? shiftedPreview(ride.elevation_preview.points, now, heightNow) : [];
  return {
    program, heightNow, ridden, future,
    // Free ride: the ridden part in the colour of level 1, there is no target to colour it by.
    pastLevel: program ? null : 1,
    pieces: (from, to) => (future.length ? colorPieces(ride.segments, Math.max(from, now), to, ride.flat_watts) : []),
  };
}

/** The part of the track's height curve from `a` to `b` metres as `[d, height]` points, with interpolated ends. */
function trackCurve(track, a, b) {
  const from = Math.max(0, a);
  const to = Math.min(track.length, b);
  if (!(to > from)) return [];
  const pts = [[from, trackHeightAt(track, from)]];
  for (let d = (Math.floor(from / track.step) + 1) * track.step; d < to; d += track.step) pts.push([d, trackHeightAt(track, d)]);
  pts.push([to, trackHeightAt(track, to)]);
  return pts;
}

/** Coloured stretches (`{from, to, level}`, same level merged) of the route ahead of `pos`, cut at `piece` metres. */
function gradePieces(track, pos, from, to, piece) {
  const out = [];
  for (const g of gradeSegments(track, Math.max(from, pos), to, piece)) {
    const a = Math.max(g.d, from, pos);
    const b = Math.min(g.d + piece, to, track.length);
    if (!(b > a)) continue;
    const level = gradeLevel(g.grade);
    const prev = out[out.length - 1];
    if (prev && prev.level === level) prev.to = b;
    else out.push({ from: a, to: b, level });
  }
  return out;
}

/**
 * The whole program as a flat height profile in a tile with title and ride time, ridden part grey, a dot for
 * "now": `{ node, update({ ride, points, total, now }) }`. Used on top of the profile and as the grid's strip.
 */
export function programOverview({ className = '' } = {}) {
  const title = el('span', { class: 'lbl pv-title' });
  const time = el('span', { class: 'lbl chart-time' });
  const chart = profileChart({ height: TOP_H });
  const node = el('div', { class: `tile pv-overview ${className}`.trim() }, el('div', { class: 'pv-head' }, title, time), chart.body);

  let track = null;
  function setTrack(t) {
    track = t;
  }

  function updateRoute(ride) {
    const r = ride.session.route;
    const pos = r.pos_m;
    if (track) {
      const past = trackCurve(track, 0, pos);
      const future = trackCurve(track, pos, track.length);
      // At most about 100 coloured pieces over the whole route.
      const piece = Math.max(GRADE_PIECE_M, Math.ceil(track.length / 100 / GRADE_PIECE_M) * GRADE_PIECE_M);
      chart.draw({
        past, future, from: 0, to: track.length, range: windowRange([...past, ...future].map((p) => p[1])),
        pieces: gradePieces(track, pos, 0, track.length, piece), pastLevel: null, segments: null, now: pos, heightNow: r.height_m,
      });
    }
    title.textContent = `Strecke${ride.program_name ? ` „${ride.program_name}“` : ''}`;
    time.textContent = progressText(pos, r.length_m);
  }

  function update({ ride, points, total, now }) {
    if (ride.session.route) { updateRoute(ride); return; }
    const s = ride.session;
    const c = rideCurves(ride, points, now);
    // Whole program: time 0 … total, height axis like the elevation strip.
    const past = c.ridden(downsample(points, TRACE_POINTS, 'elevation'));
    chart.draw({
      past, future: c.future, from: 0, to: total, range: elevationRange([...past, ...c.future], []),
      pieces: c.pieces(0, total), pastLevel: c.pastLevel, segments: ride.segments, now, heightNow: c.heightNow,
    });
    title.textContent = c.program ? `Ganzes Programm${ride.program_name ? ` „${ride.program_name}“` : ''}` : 'Freie Fahrt';
    time.textContent = c.program && s.program_secs ? `${mmss(s.ride_secs)} / ${mmss(s.program_secs)}` : mmss(s.ride_secs);
  }

  return { node, update, setTrack };
}

/** The profile view: `{ node, hintsHome, update(ctx), setActive(on) }`; a tap anywhere calls `onTap()`. */
export function profileView({ onTap }) {
  const overview = programOverview();
  const main = profileChart({ height: MAIN_H, axis: true, marks: true });
  const next = el('div', { class: 'pv-next' });

  const bandNum = (cls) => el('span', { class: `band-num ${cls}` }, '–');
  const watts = bandNum('b-watts');
  const target = el('span', {}, '–');
  const targetPrefix = document.createTextNode('Ziel ');
  const targetLine = el('span', { class: 'band-sub tgt' }, targetPrefix, target);
  const label = el('span', { class: 'lbl band-label' }, '–');
  const remaining = bandNum('b-time');
  const pulse = bandNum('hr');
  const rpm = bandNum('cad');
  const gain = bandNum('pv-gain-num');
  const gainUnit = el('span', { class: 'pv-gain-unit' }, 'Hm');
  // The hints sit above the tiles, like in the large view (spec 3.4).
  const hintsHome = el('div', { class: 'pv-hints' });

  const node = el('div', { class: 'alt-view profile-view' },
    overview.node,
    el('div', { class: 'tile band-tile pv-gain' }, el('span', { class: 'lbl' }, 'Höhenmeter'), el('span', { class: 'pv-gain-val' }, gain, gainUnit)),
    // The next harder segment under the window, in the same grid cell: hidden, it leaves no gap.
    el('div', { class: 'pv-mid' }, el('div', { class: 'tile pv-main' }, main.body), next),
    hintsHome,
    el('div', { class: 'tile band-tile pv-watts' }, el('span', { class: 'lbl' }, 'Watt'), watts, targetLine),
    el('div', { class: 'tile band-tile pv-seg' }, label, remaining),
    el('div', { class: 'tile band-tile pv-pulse' }, el('span', { class: 'lbl' }, 'Puls'), pulse),
    el('div', { class: 'tile band-tile pv-rpm' }, el('span', { class: 'lbl' }, 'U/min'), rpm));
  attachTap(node, onTap);

  let track = null;
  function setTrack(t) {
    track = t;
    overview.setTrack(t);
  }

  /** The window of a route ride: x = metres, next 2 km large, coloured and labelled by grade. */
  function updateRoute(ride) {
    const r = ride.session.route;
    const pos = r.pos_m;
    const from = pos - ROUTE_BACK_M;
    const to = pos + ROUTE_AHEAD_M;
    if (track) {
      const past = trackCurve(track, from, pos);
      const future = trackCurve(track, pos, to);
      const range = windowRange([...past, ...future].map((p) => p[1]).concat(r.height_m));
      const axisMax = range.max;
      range.max += (range.max - range.min) * MARK_ROOM;
      const percents = gradeSegments(track, pos, to, GRADE_PIECE_M).map((g) => ({ a: Math.max(g.d, pos), b: Math.min(g.d + GRADE_PIECE_M, track.length), grade: g.grade }));
      main.draw({
        past, future, from, to, range, axisMax, pieces: gradePieces(track, pos, from, to, GRADE_PIECE_M), pastLevel: null,
        segments: null, percents, now: pos, heightNow: r.height_m,
      });
      next.textContent = climbText(nextClimb(track, pos));
    } else {
      next.textContent = '';
    }
    next.hidden = !next.textContent;
  }

  function update({ ride, view, points, total, now }) {
    const route = ride.session.route;
    targetPrefix.data = route ? '' : 'Ziel ';
    if (route) {
      overview.update({ ride, points, total, now });
      updateRoute(ride);
      const b = bandValues(view);
      watts.textContent = b.watts;
      target.textContent = gearText(route);
      targetLine.classList.remove('overridden');
      label.textContent = 'Noch (km)';
      remaining.textContent = km(Math.max(0, route.length_m - route.pos_m));
      remaining.classList.toggle('long', remaining.textContent.length > 5);
      pulse.textContent = b.pulse;
      rpm.textContent = b.rpm;
      const g = gainText(route.gain_m);
      gain.textContent = g.split(' ')[0];
      gainUnit.hidden = g === '–';
      return;
    }
    const program = Boolean(ride.segments);
    const { heightNow, ridden, future, pastLevel, pieces } = rideCurves(ride, points, now);
    const past = ridden(points);
    overview.update({ ride, points, total, now });

    // The next minutes, height axis fitted to what is shown.
    const [from, to] = profileWindow(now);
    const shown = [...curveSlice(past, from, now), ...curveSlice(future, now, to)].map((p) => p[1]);
    const range = windowRange([...shown, heightNow]);
    const axisMax = range.max;
    if (program) range.max += (range.max - range.min) * MARK_ROOM;
    main.draw({
      past, future, from, to, range, axisMax,
      pieces: pieces(from, to), pastLevel, segments: ride.segments, now, heightNow,
    });

    const nextText = program ? nextHarder(ride.segments, now) : '';
    next.textContent = nextText;
    next.hidden = !nextText;

    const b = bandValues(view);
    watts.textContent = b.watts;
    target.textContent = b.target;
    targetLine.classList.toggle('overridden', b.overridden);
    label.textContent = b.label;
    remaining.textContent = b.remaining;
    remaining.classList.toggle('long', b.remaining.length > 5);
    pulse.textContent = b.pulse;
    rpm.textContent = b.rpm;
    const g = gainText(ride.elevation_gain_m);
    gain.textContent = g.split(' ')[0];
    gainUnit.hidden = g === '–';
  }

  return { node, hintsHome, update, setTrack, setActive() {} };
}
