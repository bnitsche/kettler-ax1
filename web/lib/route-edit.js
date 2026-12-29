// Pure helpers for the route preview and the route editor.

import { gradeAt } from './route.js';

export const DIFFICULTIES = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
export const CURVES = [0, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160];
export const DEFAULT_DIFFICULTY = 100;
export const DEFAULT_CURVE = 70;

/** Suggested program name from a file name: "Alpe d'Huez.GPX" -> "Alpe d'Huez", capped at `max` characters. */
export function nameFromFile(filename, max = 60) {
  return String(filename ?? '').replace(/\.gpx$/i, '').trim().slice(0, max);
}

/**
 * The track as up to `count` equal bands of points, each with the grade over the band:
 * [{ i0, i1, d0, d1, e0, e1, grade }] (i = point index, d = metres, e = height).
 */
export function profileBands(t, count = 120) {
  const segs = t.ele.length - 1;
  if (segs < 1) return [];
  const n = Math.min(count, segs);
  const bands = [];
  for (let k = 0; k < n; k++) {
    const i0 = Math.round((k * segs) / n);
    const i1 = Math.round(((k + 1) * segs) / n);
    const d0 = i0 * t.step;
    const d1 = i1 * t.step;
    bands.push({ i0, i1, d0, d1, e0: t.ele[i0], e1: t.ele[i1], grade: gradeAt(t, (d0 + d1) / 2, (d1 - d0) / 2) });
  }
  return bands;
}

/** Top view points scaled into w x h (y flipped, aspect kept, `pad` margin), centred; [[px, py], ...]. */
export function fitTopView(t, w, h, pad = 8) {
  const n = t.x.length;
  if (n === 0) return [];
  let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, t.x[i]); x1 = Math.max(x1, t.x[i]);
    y0 = Math.min(y0, t.y[i]); y1 = Math.max(y1, t.y[i]);
  }
  const span = Math.max(x1 - x0, y1 - y0, 1);
  const s = Math.min(w - 2 * pad, h - 2 * pad) / span;
  const ox = (w - (x1 - x0) * s) / 2;
  const oy = (h - (y1 - y0) * s) / 2;
  const pts = [];
  for (let i = 0; i < n; i++) pts.push([ox + (t.x[i] - x0) * s, h - (oy + (t.y[i] - y0) * s)]);
  return pts;
}

/** "22,5 km · 1255 Hm · 9 Punkte bereinigt" (the last part only when points were dropped). */
export function savedText(statsText, dropped) {
  return dropped > 0 ? `${statsText} · ${dropped} ${dropped === 1 ? 'Punkt' : 'Punkte'} bereinigt` : statsText;
}

/** "Schwierigkeit 100 % · Kurven bis 70°" / "… · Kurven aus". */
export function settingsText(route) {
  return `Schwierigkeit ${route.difficulty_pct} % · ${route.curve_max_deg ? `Kurven bis ${route.curve_max_deg}°` : 'Kurven aus'}`;
}
