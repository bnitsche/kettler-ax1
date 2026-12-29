// Ride view "Höhengitter" (spec 4.3): a perspective wire grid with the road in the middle running towards the
// rider, the road coloured by the target relative to the flat watts. Depth is time (1 s = 7 m), the road's
// height the program preview shifted onto the current height, times 2. Drawn on a canvas with
// requestAnimationFrame only while the view is active, the page visible and the picture still changing; between
// the live values (a new ride time once a second) the ride time is counted on so the grid moves smoothly.
// On route rides (spec 4.1) depth is distance along the route instead: real heights, the road coloured by its grade
// and laid along the route's heading (turns softly limited by the program's "Kurven höchstens"); between live
// values the position is counted on with the speed.

import { el } from '../lib/dom.js';
import { attachTap } from '../lib/chart-dom.js';
import { duration, whole, decimal1 } from '../lib/format.js';
import { bandValues } from '../lib/big-view.js';
import { heightText, gainText } from '../lib/elevation.js';
import { heightAt, shiftedPreview, LEVEL_COLORS, gradeLevel, levelAt, nextHarder } from '../lib/profile-view.js';
import {
  SECS_TO_M, EXAG, ROAD_M, terrainHeight, shownAt, newAnchor, gridStill, smoothPos, roadFrame, ROUTE_XS,
} from '../lib/grid-view.js';
import { heightAt as trackHeightAt, headAt, gradeAt, gradeTextColor, climbText, nextClimb, gearText } from '../lib/route.js';
import { programOverview } from './ride-profile.js';

// A row every 25 m up to 1500 m ahead; the camera 40 m behind and 10 m above the rider.
const ROW_M = 25;
const VIEW_M = 1500;
const CAM_BACK = 40;
const CAM_UP = 10;
// The nearest row drawn: closer to the camera than this, the projection explodes.
const NEAR_M = 12;
// A narrow road in the middle, beside it an ever coarser grid.
const XS = [-640, -560, -480, -400, -320, -240, -180, -130, -90, -60, -35, -15, -ROAD_M,
  ROAD_M, 15, 35, 60, 90, 130, 180, 240, 320, 400, 480, 560, 640];
const NX = XS.length;
const ROAD_CELL = XS.indexOf(-ROAD_M);
// One extra row just in front of the camera carries the lines of the nearest row down out of the picture.
const LEAD_Z = 3;
const MAX_ROWS = Math.ceil((VIEW_M + CAM_BACK) / ROW_M) + 3;
// The horizon sits at 36 % of the height, but at least below the target in the corner and at most at 60 %.
const HORIZON = 0.36;
const HORIZON_MAX = 0.6;
// The camera tilts with the height change of the next 120 m (about 17 s), softened over this time.
const PITCH_AHEAD_M = 120;
const PITCH_FACTOR = 0.8;
const PITCH_TAU_SECS = 0.4;
// Minute labels only in the nearer 40 % of the view (about 85 s); farther they crowd at the horizon.
const MARK_LABEL_FOG = 0.6;
// A new live value rarely matches the time counted on exactly; the difference fades (shownAt) instead of making
// the grid jump back. Larger differences (another ride, a reload) are taken at once.
const MAX_CATCH_UP = 2;

// Route rides: a row every 20 m up to 1200 m ahead, heights times 1.5, columns out to 360 m beside the road.
const R_ROW_M = 20;
const R_VIEW_M = 1200;
const R_EXAG = 1.5;
const R_NX = ROUTE_XS.length;
const R_ROAD_CELL = ROUTE_XS.indexOf(-ROAD_M);
const R_MAX_ROWS = Math.ceil((R_VIEW_M + CAM_BACK) / R_ROW_M) + 3;
// The camera looks along the route's heading this far ahead of the rider and turns towards it over this time.
const YAW_AHEAD_M = 25;
const YAW_TAU_SECS = 0.3;
// Points closer to the camera than this are clipped off (a curve can bring the grid beside or behind it).
const CLIP_Z = 1;
// The road is drawn in 5 m pieces (a row in four), so a hairpin is a curve, not a corner.
const ROAD_SUB = 4;
// More than 40 m along the route ahead of the rider, terrain beside the road that lies at less than half its route
// distance in front of the camera belongs to a stretch the route swings back over (serpentines): drawn, it would rise
// as a wall over the picture, so those cells are left out (the road itself always stays).
const SIDE_NEAR_M = 40;
const SIDE_MIN_SHARE = 0.5;
// A position difference larger than this (another ride, a reload) is taken at once.
const MAX_CATCH_UP_M = 30;
const KM_M = 1000;

/** The grid view: `{ node, hintsHome, update(ctx), setTrack(track), setActive(on) }`; a tap anywhere calls `onTap()`. */
export function gridView({ onTap }) {
  const canvas = el('canvas', { class: 'gv-canvas', 'aria-hidden': 'true' });
  const target = el('span', { class: 'gv-target-num' }, '–');
  // Route rides show the grade here (coloured by it) instead of the target.
  const targetLabel = el('span', { class: 'lbl' }, 'Ziel');
  const targetUnit = el('span', { class: 'gv-target-unit' }, 'W');
  const targetBox = el('div', { class: 'gv-target' }, targetLabel, el('span', { class: 'gv-target-val' }, target, targetUnit));
  const nextText = el('span', { class: 'gv-next-text' });
  // Route rides: gear, watts and speed under the next climb.
  const nextSub = el('span', { class: 'gv-next-sub', hidden: true });
  const next = el('div', { class: 'gv-next' }, nextText, nextSub);
  const stage = el('div', { class: 'tile gv-stage' }, canvas, el('div', { class: 'gv-head' }, targetBox, next));
  const overview = programOverview({ className: 'gv-strip' });

  const bandNum = (cls) => el('span', { class: `band-num ${cls}` }, '–');
  const watts = bandNum('b-watts');
  const height = bandNum('gv-height-num');
  const heightUnit = el('span', { class: 'gv-height-unit' }, 'm');
  const gain = el('span', { class: 'band-sub gv-gain' }, '–');
  const pulse = bandNum('hr');
  const rpm = bandNum('cad');
  // The hints rise over the strip and the grid from the top of the tiles, like in the profile view.
  const hintsHome = el('div', { class: 'gv-hints' });

  const node = el('div', { class: 'alt-view grid-view' },
    stage,
    overview.node,
    hintsHome,
    el('div', { class: 'tile band-tile gv-watts' }, el('span', { class: 'lbl' }, 'Watt'), watts),
    el('div', { class: 'tile band-tile gv-height' }, el('span', { class: 'lbl' }, 'Höhe'), el('span', { class: 'gv-height-val' }, height, heightUnit), gain),
    el('div', { class: 'tile band-tile gv-pulse' }, el('span', { class: 'lbl' }, 'Puls'), pulse),
    el('div', { class: 'tile band-tile gv-rpm' }, el('span', { class: 'lbl' }, 'U/min'), rpm));
  attachTap(node, onTap);

  const ctx = canvas.getContext('2d');
  // Canvas size in CSS pixels; 0 while the view is hidden.
  let cssW = 0;
  let cssH = 0;
  let colors = null;
  let font = 'sans-serif';
  let headBottom = 0;

  // The clock's anchor { mode: 'time', rideSecs, receivedAt, active, offset } and the road { future, segments,
  // flatWatts }; offset is the difference of the clock counted on to the newest ride time when that arrived. On route
  // rides { mode: 'route', pos, mps, receivedAt, active, offset, curveMax }, offset in metres.
  let data = null;
  // The prepared track of a route ride (from ride.js), null before it is loaded.
  let track = null;
  // Something changed that a still grid has not drawn yet.
  let dirty = true;
  let settled = false;
  // What the road was drawn from, to tell a repeated frame from a changed road.
  let drawnRoad = null;
  // How long after the anchor the last picture was drawn.
  let drawnSince = 0;

  // Sizes are watched only while the view is active; the first callback after observing sets them.
  const observer = new ResizeObserver(() => resize());

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    cssW = stage.clientWidth;
    cssH = stage.clientHeight;
    headBottom = targetBox.offsetTop + targetBox.offsetHeight;
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    dirty = true;
    // A still grid has stopped its loop; a rotation or a new size must draw again.
    start();
  }

  // ---- Data from the live view (once a second) ---------------------------
  function setTrack(t) {
    track = t;
    overview.setTrack(t);
    camYaw = null;
    dirty = true;
    start();
  }

  function updateRoute({ ride, view, points, total, now }) {
    const s = ride.session;
    const r = s.route;
    const rideActive = s.phase === 'Active';
    // Only a new position or phase moves the anchor; repeated frames leave the position counted on alone.
    if (data?.mode !== 'route' || data.pos !== r.pos_m || data.active !== rideActive) {
      const receivedAt = performance.now();
      let offset = data?.mode === 'route' ? smoothPos(data, receivedAt) - r.pos_m : 0;
      if (Math.abs(offset) > MAX_CATCH_UP_M) offset = 0;
      data = { mode: 'route', pos: r.pos_m, receivedAt, active: rideActive, offset };
      dirty = true;
    }
    data.mps = Math.max(0, r.speed_kmh / 3.6);
    if (data.curveMax !== r.curve_max_deg) dirty = true;
    data.curveMax = r.curve_max_deg;

    targetLabel.textContent = 'Steigung';
    targetUnit.textContent = '%';
    target.textContent = decimal1(r.grade_pct);
    targetBox.classList.remove('overridden');
    targetBox.style.color = gradeTextColor(r.grade_pct / 100);
    nextText.textContent = track ? climbText(nextClimb(track, r.pos_m)) : '';
    const b = bandValues(view);
    nextSub.textContent = `${gearText(r)} · ${b.watts} W · ${decimal1(r.speed_kmh)} km/h`;
    nextSub.hidden = false;
    next.hidden = false;
    overview.update({ ride, points, total, now });

    watts.textContent = b.watts;
    pulse.textContent = b.pulse;
    rpm.textContent = b.rpm;
    const h = heightText(r.height_m);
    height.textContent = h.split(' ')[0];
    heightUnit.hidden = h === '–';
    gain.textContent = gainText(r.gain_m);
    if (dirty) start();
  }

  function update(c) {
    if (c.ride.session.route) {
      updateRoute(c);
      return;
    }
    const { ride, view, points, total, now } = c;
    const s = ride.session;
    const program = Boolean(ride.segments);
    const heightNow = ride.elevation_m ?? 0;
    // After the program's end and in a free ride the road runs on flat at the last height.
    const future = program && ride.elevation_preview ? shiftedPreview(ride.elevation_preview.points, now, heightNow) : [[now, heightNow]];
    const rideActive = s.phase === 'Active';
    // Only a new ride time or phase moves the clock's anchor; the frames in between (status poll, strap
    // changes) repeat the ride time and only refresh what is drawn along the road.
    if (data?.mode !== 'time' || newAnchor(data, now, rideActive)) {
      // The previous clock at this very moment, not the last frame drawn (up to a frame older): the grid runs on
      // without a hitch.
      const receivedAt = performance.now();
      let offset = data?.mode === 'time' ? shownAt(data, receivedAt) - now : 0;
      if (Math.abs(offset) > MAX_CATCH_UP) offset = 0;
      data = { mode: 'time', rideSecs: now, receivedAt, active: rideActive, offset };
      dirty = true;
    }
    // Something along the road changed (target overridden, another flat value, height): draw it once.
    const roadKey = JSON.stringify([heightNow, ride.flat_watts, ride.segments, ride.elevation_preview?.points?.length]);
    if (roadKey !== drawnRoad) dirty = true;
    drawnRoad = roadKey;
    data.future = future;
    data.segments = ride.segments;
    data.flatWatts = ride.flat_watts;

    targetLabel.textContent = 'Ziel';
    targetUnit.textContent = 'W';
    targetBox.style.color = '';
    target.textContent = whole(s.target_watts);
    targetBox.classList.toggle('overridden', Boolean(s.overridden));
    const harder = program ? nextHarder(ride.segments, now) : '';
    nextText.textContent = harder;
    nextSub.hidden = true;
    next.hidden = !harder;
    overview.update({ ride, points, total, now });

    const b = bandValues(view);
    watts.textContent = b.watts;
    pulse.textContent = b.pulse;
    rpm.textContent = b.rpm;
    const h = heightText(ride.elevation_m);
    height.textContent = h.split(' ')[0];
    heightUnit.hidden = h === '–';
    gain.textContent = gainText(ride.elevation_gain_m);
    // A repeated frame leaves a still grid alone.
    if (dirty) start();
  }

  // ---- Loop ---------------------------------------------------------------
  let active = false;
  let raf = 0;
  let lastFrame = 0;
  const visible = () => document.visibilityState === 'visible';

  function start() {
    if (raf || !active || !data || !visible() || !node.isConnected) return;
    lastFrame = 0;
    raf = requestAnimationFrame(frame);
  }

  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  function frame(ts) {
    raf = 0;
    // Left the ride screen (summary, other page) or went to the background: stop until started again.
    if (!active || !visible() || !node.isConnected) return;
    // Hidden inside the page (no size yet): the resize observer starts the loop again.
    if (cssW <= 0 || cssH <= 0) return;
    const dt = lastFrame ? Math.min(0.1, (ts - lastFrame) / 1000) : 0;
    lastFrame = ts;
    draw(dt);
    // Paused and settled, or no new ride time for longer than the clock runs on (ergometer or server gone): the
    // picture no longer changes, so stop until new data or a resize starts the loop again (battery).
    if (gridStill({ active: data.active, sinceMs: drawnSince, settled, offset: data.offset, dirty })) return;
    raf = requestAnimationFrame(frame);
  }

  const onVisibility = () => (visible() ? start() : stop());

  function setActive(on) {
    if (on === active) return;
    active = on;
    if (on) {
      document.addEventListener('visibilitychange', onVisibility);
      observer.observe(stage);
      observer.observe(targetBox);
      start();
    } else {
      document.removeEventListener('visibilitychange', onVisibility);
      observer.disconnect();
      stop();
    }
  }

  // ---- Drawing ------------------------------------------------------------
  // Projected points of all rows, reused every frame: row r, column j at [r * NX + j].
  const px = new Float32Array(MAX_ROWS * NX);
  const py = new Float32Array(MAX_ROWS * NX);
  const rowD = new Float64Array(MAX_ROWS);
  const rowZ = new Float64Array(MAX_ROWS);
  // Side terrain per row (metres relative to the road), keyed by the row's absolute depth index.
  const terrainRows = new Map();
  let pitch = null;

  function terrainRow(k) {
    let row = terrainRows.get(k);
    if (!row) {
      row = new Float32Array(NX);
      for (let j = 0; j < NX; j++) row[j] = terrainHeight(k * ROW_M, XS[j]);
      terrainRows.set(k, row);
    }
    return row;
  }

  function draw(dt) {
    if (!colors) {
      const css = getComputedStyle(document.documentElement);
      const v = (name) => css.getPropertyValue(name).trim();
      colors = {
        bg: v('--bg'), grid: v('--elevation'), text: v('--text'), now: v('--target'), sky: v('--sky'), skyLow: v('--sky-low'),
        levels: LEVEL_COLORS.map((_, i) => v(`--level-${i}`)),
      };
      font = getComputedStyle(node).fontFamily || font;
    }
    if (data.mode === 'route') {
      drawRoute(dt);
      return;
    }
    const W = cssW;
    const H = cssH;
    const clock = performance.now();
    drawnSince = clock - data.receivedAt;
    const now = shownAt(data, clock);
    dirty = false;
    const dNow = now * SECS_TO_M;
    // Road height (exaggerated) at `d` metres ahead of the rider.
    const road = (d) => heightAt(data.future, now + d / SECS_TO_M) * EXAG;
    const roadNow = road(0);
    const camH = roadNow + CAM_UP;

    // Soft tilt with the climb ahead, so a climb does not look like a wall.
    const pitchTarget = ((road(PITCH_AHEAD_M) - roadNow) / PITCH_AHEAD_M) * PITCH_FACTOR;
    pitch = pitch == null ? pitchTarget : pitch + (pitchTarget - pitch) * (1 - Math.exp(-dt / PITCH_TAU_SECS));
    settled = Math.abs(pitchTarget - pitch) < 1e-5;

    const f = Math.max(H * 0.95, W * 0.75);
    const cx = W / 2;
    const horizon = Math.min(H * HORIZON_MAX, Math.max(H * HORIZON, headBottom + 8)) + f * pitch;
    paintSky(W, H, horizon);

    // Rows at fixed absolute depths, so the grid runs towards the rider.
    const kFirst = Math.ceil((dNow - CAM_BACK + NEAR_M) / ROW_M);
    const kLast = Math.floor((dNow + VIEW_M) / ROW_M);
    let n = 1;
    for (let k = kFirst; k <= kLast && n < MAX_ROWS; k++, n++) {
      const d = k * ROW_M - dNow;
      const z = d + CAM_BACK;
      const base = road(d);
      const terrain = terrainRow(k);
      rowD[n] = d;
      rowZ[n] = z;
      for (let j = 0; j < NX; j++) {
        px[n * NX + j] = cx + (f * XS[j]) / z;
        py[n * NX + j] = horizon - (f * (base + terrain[j] * EXAG - camH)) / z;
      }
    }
    for (const k of terrainRows.keys()) if (k < kFirst || k > kLast) terrainRows.delete(k);
    // Row 0: the nearest row's columns continued to just before the camera.
    rowD[0] = LEAD_Z - CAM_BACK;
    rowZ[0] = LEAD_Z;
    const near = terrainRow(kFirst);
    for (let j = 0; j < NX; j++) {
      px[j] = cx + (f * XS[j]) / LEAD_Z;
      py[j] = horizon - (f * (roadNow + near[j] * EXAG - camH)) / LEAD_Z;
    }

    // Minute marks on the road, far to near.
    const marks = [];
    for (let m = Math.floor((dNow + VIEW_M) / SECS_TO_M / 60); m * 60 > now; m--) marks.push(m * 60);
    let mi = 0;

    // Back to front: each cell covers what lies behind it.
    ctx.lineWidth = 1;
    for (let r = n - 2; r >= 0; r--) {
      const a = r * NX;
      const b = (r + 1) * NX;
      const fog = Math.max(0, 1 - rowZ[r + 1] / (VIEW_M + CAM_BACK));

      ctx.beginPath();
      for (let j = 0; j < NX - 1; j++) {
        ctx.moveTo(px[a + j], py[a + j]);
        ctx.lineTo(px[a + j + 1], py[a + j + 1]);
        ctx.lineTo(px[b + j + 1], py[b + j + 1]);
        ctx.lineTo(px[b + j], py[b + j]);
        ctx.closePath();
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.bg;
      ctx.fill();

      // The far line of the row and the lines along it; the near line is the next row's far line.
      ctx.beginPath();
      ctx.moveTo(px[b], py[b]);
      for (let j = 1; j < NX; j++) ctx.lineTo(px[b + j], py[b + j]);
      for (let j = 0; j < NX; j++) {
        ctx.moveTo(px[a + j], py[a + j]);
        ctx.lineTo(px[b + j], py[b + j]);
      }
      ctx.globalAlpha = 0.08 + 0.5 * fog;
      ctx.strokeStyle = colors.grid;
      ctx.stroke();

      // The road cell, coloured by the target in its middle.
      const tMid = now + (rowD[r] + ROW_M / 2) / SECS_TO_M;
      const c = ROAD_CELL;
      ctx.beginPath();
      ctx.moveTo(px[a + c], py[a + c]);
      ctx.lineTo(px[a + c + 1], py[a + c + 1]);
      ctx.lineTo(px[b + c + 1], py[b + c + 1]);
      ctx.lineTo(px[b + c], py[b + c]);
      ctx.closePath();
      ctx.globalAlpha = 0.25 + 0.55 * fog;
      ctx.fillStyle = colors.levels[levelAt(data.segments, tMid, data.flatWatts)];
      ctx.fill();
      ctx.globalAlpha = 0.5 * fog;
      ctx.strokeStyle = colors.text;
      ctx.stroke();

      // Minute marks lying in this cell: a line across the road and the ride time beside it.
      while (mi < marks.length && marks[mi] * SECS_TO_M - dNow >= rowD[r]) {
        const t = marks[mi++];
        const d = t * SECS_TO_M - dNow;
        if (d >= rowD[r + 1]) continue;
        const z = d + CAM_BACK;
        const y = horizon - (f * (road(d) - camH)) / z;
        const x0 = cx - (f * ROAD_M * 2) / z;
        const x1 = cx + (f * ROAD_M * 2) / z;
        ctx.globalAlpha = 0.3 + 0.7 * fog;
        ctx.strokeStyle = colors.text;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(x1, y);
        ctx.stroke();
        ctx.lineWidth = 1;
        // Far away the labels crowd at the horizon; there the line alone marks the minute.
        if (fog < MARK_LABEL_FOG) continue;
        ctx.fillStyle = colors.text;
        ctx.font = `600 ${Math.round(Math.max(12, 26 * fog))}px ${font}`;
        ctx.fillText(duration(t), x1 + 8, y - 4);
      }
    }

    drawRider(cx, horizon - (f * (roadNow - camH)) / CAM_BACK);
  }

  // ---- Drawing a route ----------------------------------------------------
  const roadLayout = roadFrame();
  // Per point of row r, column j at [r * R_NX + j]: camera space (x right, z ahead, h up, metres) and, when at least
  // CLIP_Z ahead, the projection. Behind the rows, the left and right edge of the road cell being drawn, finer.
  const SUB = R_MAX_ROWS * R_NX;
  const qx = new Float64Array(SUB + 2 * (ROAD_SUB + 1));
  const qz = new Float64Array(qx.length);
  const qh = new Float64Array(qx.length);
  const sx = new Float64Array(qx.length);
  const sy = new Float64Array(qx.length);
  const qRowD = new Float64Array(R_MAX_ROWS);
  const qRowK = new Int32Array(R_MAX_ROWS);
  const routeTerrain = new Map();
  const order = [];
  const pt = [0, 0, 0];
  let camYaw = null;
  // Camera and projection of the frame being drawn.
  let pf = 1;
  let pcx = 0;
  let phor = 0;
  let camX = 0;
  let camY = 0;
  let camH = 0;
  let fx = 1;
  let fy = 0;

  /** Point i at world position (wx, wy) and height h (exaggerated) in camera space, projected when visible. */
  function place(i, wx, wy, h) {
    const rx = wx - camX;
    const ry = wy - camY;
    qz[i] = rx * fx + ry * fy;
    qx[i] = rx * fy - ry * fx;
    qh[i] = h - camH;
    if (qz[i] >= CLIP_Z) {
      sx[i] = pcx + (pf * qx[i]) / qz[i];
      sy[i] = phor - (pf * qh[i]) / qz[i];
    }
  }

  function routeTerrainRow(k) {
    let row = routeTerrain.get(k);
    if (!row) {
      row = new Float32Array(R_NX);
      for (let j = 0; j < R_NX; j++) row[j] = terrainHeight(k * R_ROW_M, ROUTE_XS[j]);
      routeTerrain.set(k, row);
    }
    return row;
  }

  const visibleAt = (i) => qz[i] >= CLIP_Z;
  // The screen point where the line from point a to point b crosses CLIP_Z.
  function cutX(a, b) {
    const t = (CLIP_Z - qz[a]) / (qz[b] - qz[a]);
    return pcx + (pf * (qx[a] + t * (qx[b] - qx[a]))) / CLIP_Z;
  }
  function cutY(a, b) {
    const t = (CLIP_Z - qz[a]) / (qz[b] - qz[a]);
    return phor - (pf * (qh[a] + t * (qh[b] - qh[a]))) / CLIP_Z;
  }

  /** Adds the line from point p to point q, cut where it runs behind the camera. */
  function segment(p, q) {
    const inP = visibleAt(p);
    const inQ = visibleAt(q);
    if (!inP && !inQ) return;
    if (inP) ctx.moveTo(sx[p], sy[p]);
    else ctx.moveTo(cutX(p, q), cutY(p, q));
    if (inQ) ctx.lineTo(sx[q], sy[q]);
    else ctx.lineTo(cutX(p, q), cutY(p, q));
  }

  /** Adds the quad a b c d, cut at CLIP_Z where part of it lies behind the camera. */
  function quad(a, b, c, d) {
    if (visibleAt(a) && visibleAt(b) && visibleAt(c) && visibleAt(d)) {
      ctx.moveTo(sx[a], sy[a]);
      ctx.lineTo(sx[b], sy[b]);
      ctx.lineTo(sx[c], sy[c]);
      ctx.lineTo(sx[d], sy[d]);
      ctx.closePath();
      return;
    }
    const ps = [a, b, c, d];
    let started = false;
    const add = (x, y) => {
      if (started) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      started = true;
    };
    for (let e = 0; e < 4; e++) {
      const p = ps[e];
      const q = ps[(e + 1) % 4];
      if (visibleAt(p)) add(sx[p], sy[p]);
      if (visibleAt(p) !== visibleAt(q)) add(cutX(p, q), cutY(p, q));
    }
    if (started) ctx.closePath();
  }

  function drawRoute(dt) {
    const W = cssW;
    const H = cssH;
    const clock = performance.now();
    drawnSince = clock - data.receivedAt;
    dirty = false;
    const f = Math.max(H * 0.95, W * 0.75);
    const cx = W / 2;
    const top = Math.min(H * HORIZON_MAX, Math.max(H * HORIZON, headBottom + 8));
    if (!track) {
      // The track is still loading: sky and ground only.
      paintSky(W, H, top);
      settled = true;
      return;
    }
    const pos = Math.min(track.length, Math.max(0, smoothPos(data, clock)));
    const road = (d) => trackHeightAt(track, pos + d) * R_EXAG;
    const roadNow = road(0);
    camH = roadNow + CAM_UP;

    const pitchTarget = ((road(PITCH_AHEAD_M) - roadNow) / PITCH_AHEAD_M) * PITCH_FACTOR;
    pitch = pitch == null ? pitchTarget : pitch + (pitchTarget - pitch) * (1 - Math.exp(-dt / PITCH_TAU_SECS));
    // The camera looks along the heading a little ahead and turns towards it softly.
    const yawTarget = headAt(track, pos + YAW_AHEAD_M);
    camYaw = camYaw == null ? yawTarget : camYaw + (yawTarget - camYaw) * (1 - Math.exp(-dt / YAW_TAU_SECS));
    settled = Math.abs(pitchTarget - pitch) < 1e-5 && Math.abs(yawTarget - camYaw) < 1e-4;

    const horizon = top + f * pitch;
    paintSky(W, H, horizon);
    pf = f;
    pcx = cx;
    phor = horizon;

    roadLayout.build({ track, pos, camYaw, maxDeg: data.curveMax, back: CAM_BACK, ahead: R_VIEW_M + R_ROW_M });
    fx = Math.cos(camYaw);
    fy = Math.sin(camYaw);
    // The camera stands CAM_BACK behind the rider (the origin) along its own yaw.
    camX = -CAM_BACK * fx;
    camY = -CAM_BACK * fy;

    // Rows at fixed distances along the route, so the grid runs towards the rider.
    const kFirst = Math.ceil((pos - CAM_BACK + NEAR_M) / R_ROW_M);
    const kLast = Math.floor((pos + R_VIEW_M) / R_ROW_M);
    let n = 1;
    for (let k = kFirst; k <= kLast && n < R_MAX_ROWS; k++, n++) {
      const d = k * R_ROW_M - pos;
      const base = road(d);
      const terrain = routeTerrainRow(k);
      qRowD[n] = d;
      qRowK[n] = k;
      for (let j = 0; j < R_NX; j++) {
        roadLayout.point(d, ROUTE_XS[j], pt);
        // A column pulled in on the inside of a curve takes the terrain of where it lies, not a far hill.
        const side = pt[2] === ROUTE_XS[j] ? terrain[j] : terrainHeight(k * R_ROW_M, pt[2]);
        place(n * R_NX + j, pt[0], pt[1], base + side * R_EXAG);
      }
    }
    for (const k of routeTerrain.keys()) if (k < kFirst || k > kLast) routeTerrain.delete(k);
    // Row 0: the nearest row's columns carried on to just before the camera, so no terrain is missing at the bottom.
    qRowD[0] = LEAD_Z - CAM_BACK;
    qRowK[0] = kFirst - 1;
    for (let j = 0; j < R_NX; j++) {
      qx[j] = qx[R_NX + j];
      qz[j] = LEAD_Z;
      qh[j] = qh[R_NX + j];
      sx[j] = cx + (f * qx[j]) / LEAD_Z;
      sy[j] = horizon - (f * qh[j]) / LEAD_Z;
    }

    // Cells far to near by their depth at the road, so a road coming back in a hairpin covers what lies behind it.
    order.length = 0;
    for (let r = 0; r < n - 1; r++) order.push(r);
    const depth = (r) => qz[r * R_NX + R_ROAD_CELL] + qz[(r + 1) * R_NX + R_ROAD_CELL];
    order.sort((p, q) => depth(q) - depth(p));

    const c = R_ROAD_CELL;
    ctx.lineWidth = 1;
    for (const r of order) {
      const a = r * R_NX;
      const b = (r + 1) * R_NX;
      const fog = Math.max(0, 1 - (qRowD[r + 1] + CAM_BACK) / (R_VIEW_M + CAM_BACK));
      // Farther along the route, the terrain beside the road that a curve swings close to the camera is left out:
      // it would tower over the picture (see SIDE_MIN_SHARE).
      const far = qRowD[r] > SIDE_NEAR_M;
      const minZ = SIDE_MIN_SHARE * (qRowD[r] + CAM_BACK);
      const shown = (i) => !far || qz[i] >= minZ;
      const isRoad = (j) => j === c || j === c + 1;

      ctx.beginPath();
      for (let j = 0; j < R_NX - 1; j++) {
        if (j !== c && !(shown(a + j) && shown(a + j + 1) && shown(b + j + 1) && shown(b + j))) continue;
        quad(a + j, a + j + 1, b + j + 1, b + j);
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.bg;
      ctx.fill();

      // The far line of the row and the lines along it; the near line is the next row's far line.
      ctx.beginPath();
      for (let j = 0; j < R_NX - 1; j++) {
        if (j === c || (shown(b + j) && shown(b + j + 1))) segment(b + j, b + j + 1);
      }
      // The road's edges are drawn with the road (finer, except before the camera in row 0).
      for (let j = 0; j < R_NX; j++) {
        if (isRoad(j) ? r === 0 : shown(a + j) && shown(b + j)) segment(a + j, b + j);
      }
      ctx.globalAlpha = 0.08 + 0.5 * fog;
      ctx.strokeStyle = colors.grid;
      ctx.stroke();

      // The road cell, coloured by the grade in its middle; in ROAD_SUB pieces so curves come out round.
      const steps = r === 0 ? 1 : ROAD_SUB;
      const left = (s) => (s === 0 ? a + c : s === steps ? b + c : SUB + 2 * s);
      const right = (s) => (s === 0 ? a + c + 1 : s === steps ? b + c + 1 : SUB + 2 * s + 1);
      for (let s = 1; s < steps; s++) {
        const d = qRowD[r] + (s * R_ROW_M) / steps;
        const h = road(d);
        roadLayout.point(d, -ROAD_M, pt);
        place(left(s), pt[0], pt[1], h);
        roadLayout.point(d, ROAD_M, pt);
        place(right(s), pt[0], pt[1], h);
      }
      ctx.beginPath();
      for (let s = 0; s < steps; s++) quad(left(s), right(s), right(s + 1), left(s + 1));
      ctx.globalAlpha = 0.3 + 0.55 * fog;
      ctx.fillStyle = colors.levels[gradeLevel(gradeAt(track, pos + qRowD[r] + R_ROW_M / 2, R_ROW_M))];
      ctx.fill();
      ctx.beginPath();
      for (let s = 0; s < steps; s++) {
        segment(left(s), left(s + 1));
        segment(right(s), right(s + 1));
      }
      segment(b + c, b + c + 1);
      ctx.globalAlpha = 0.5 * fog;
      ctx.strokeStyle = colors.text;
      ctx.stroke();

      // A kilometre mark on the far line: a bold line across the road and, when near, the kilometre beside it.
      const dAbs = qRowK[r + 1] * R_ROW_M;
      if (dAbs % KM_M === 0 && dAbs > pos && dAbs < track.length && visibleAt(b + c) && visibleAt(b + c + 1)) {
        ctx.globalAlpha = 0.3 + 0.7 * fog;
        ctx.strokeStyle = colors.text;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(sx[b + c], sy[b + c]);
        ctx.lineTo(sx[b + c + 1], sy[b + c + 1]);
        ctx.stroke();
        ctx.lineWidth = 1;
        if (fog >= MARK_LABEL_FOG) {
          ctx.fillStyle = colors.text;
          ctx.font = `600 ${Math.round(Math.max(12, 26 * fog))}px ${font}`;
          ctx.fillText(`km ${dAbs / KM_M}`, sx[b + c + 1] + 8, sy[b + c + 1] - 4);
        }
      }
    }

    drawRider(cx, horizon - (f * (roadNow - camH)) / CAM_BACK);
  }

  function paintSky(W, H, horizon) {
    const sky = ctx.createLinearGradient(0, 0, 0, Math.max(1, horizon));
    sky.addColorStop(0, colors.sky);
    sky.addColorStop(1, colors.skyLow);
    ctx.globalAlpha = 1;
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, Math.max(0, Math.min(H, horizon)));
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, Math.max(0, horizon), W, H);
  }

  function drawRider(x, y) {
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.fillStyle = colors.now;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = colors.bg;
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  return { node, hintsHome, update, setTrack, setActive };
}
