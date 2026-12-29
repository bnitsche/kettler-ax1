// Route preview: height profile over distance coloured by grade, next to a top view of the track.

import { el } from '../lib/dom.js';
import { km } from '../lib/format.js';
import { prepareTrack, gradeColor, GRADE_COLORS } from '../lib/route.js';
import { profileBands, fitTopView } from '../lib/route-edit.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PROFILE_W = 1000;
const MIN_SPAN_M = 50; // a flat track must not look like a mountain
const TOP_SIZE = 200;

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function profile(t, bands, height) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const e of t.ele) { lo = Math.min(lo, e); hi = Math.max(hi, e); }
  const span = Math.max(hi - lo, MIN_SPAN_M);
  const mid = (hi + lo) / 2;
  const top = mid + span / 2 + span * 0.08;
  const bottom = mid - span / 2 - span * 0.08;
  const ys = (e) => ((top - e) / (top - bottom)) * height;
  const xs = (d) => (d / t.length) * PROFILE_W;
  const chart = svg('svg', { viewBox: `0 0 ${PROFILE_W} ${height}`, preserveAspectRatio: 'none', class: 'chart-svg' });
  for (const b of bands) {
    const color = gradeColor(b.grade);
    chart.append(svg('polygon', {
      class: 'route-band',
      points: `${xs(b.d0)},${height} ${xs(b.d0)},${ys(b.e0)} ${xs(b.d1)},${ys(b.e1)} ${xs(b.d1)},${height}`,
      style: `fill:${color};stroke:${color}`,
    }));
  }
  return [chart, `${Math.round(hi)} m`, `${Math.round(lo)} m`];
}

function topView(t, bands) {
  const pts = fitTopView(t, TOP_SIZE, TOP_SIZE, 12);
  const view = svg('svg', { viewBox: `0 0 ${TOP_SIZE} ${TOP_SIZE}`, preserveAspectRatio: 'xMidYMid meet', class: 'chart-svg' });
  for (const b of bands) {
    view.append(svg('polyline', {
      class: 'route-line',
      points: pts.slice(b.i0, b.i1 + 1).map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' '),
      style: `stroke:${gradeColor(b.grade)}`,
    }));
  }
  const dot = (p, cls) => svg('circle', { cx: p[0], cy: p[1], r: 5, class: cls });
  if (pts.length > 1) view.append(dot(pts[0], 'route-start'), dot(pts[pts.length - 1], 'route-end'));
  return view;
}

/** `track` is the JSON of GET /api/programs/{id}/track; returns a node of the given pixel height. */
export function routePreview(track, { height = 160 } = {}) {
  const t = prepareTrack(track);
  const bands = profileBands(t);
  const [chart, hiText, loText] = profile(t, bands, height);
  const legend = el('div', { class: 'route-legend' },
    ...GRADE_COLORS.map((c, i) => el('span', { class: 'route-key', style: `--c:${c}` }, ['< −2 %', '< 3 %', '< 6 %', '< 9 %', '≥ 9 %'][i])));
  return el('div', { class: 'route-preview' },
    el('div', { class: 'route-views', style: `height:${height}px` },
      el('div', { class: 'route-profile' }, chart,
        el('span', { class: 'route-label hi' }, hiText),
        el('span', { class: 'route-label lo' }, loText),
        el('span', { class: 'route-label len' }, `${km(t.length)} km`)),
      el('div', { class: 'route-top', 'aria-label': 'Draufsicht' }, topView(t, bands))),
    legend);
}
