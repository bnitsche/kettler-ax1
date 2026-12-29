import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareTrack, heightAt, gradeAt, headAt, GRADE_COLORS, gradeColor, gradeTextColor, nextClimb, climbText, displayHead, bearingAhead, turnToward, angleGap, latLngAt, mercatorShares, shareAt, routeStatsText, gearText, progressText } from './route.js';
import { LEVEL_COLORS } from './profile-view.js';

const M_PER_DEG = (6371000 * Math.PI) / 180;

// A straight track heading north from 47N 11E with a constant grade, one point per step metres.
function ramp({ n = 101, step = 10, grade = 0.05, base = 500 } = {}) {
  const lat = [], lon = [], ele = [], head = [];
  for (let i = 0; i < n; i++) {
    lat.push(47 + (i * step) / M_PER_DEG);
    lon.push(11);
    ele.push(base + grade * i * step);
    head.push(Math.PI / 2);
  }
  return { step_m: step, lat, lon, ele, head, safe_kmh: ele.map(() => 30), gain: ele.map(() => 0) };
}

// Flat, then a climb of the given grade from startM on, for lengthM, then flat again.
function climbTrack(startM, lengthM, grade, totalM = 4000) {
  const t = ramp({ n: totalM / 10 + 1, grade: 0 });
  t.ele = t.ele.map((_, i) => {
    const d = i * 10;
    return 500 + grade * Math.min(Math.max(d - startM, 0), lengthM);
  });
  return prepareTrack(t);
}

test('prepareTrack converts lat/lon to local metres', () => {
  const t = prepareTrack({ ...ramp(), lon: Array.from({ length: 101 }, (_, i) => 11 + (i * 10) / (M_PER_DEG * Math.cos((47 * Math.PI) / 180))) });
  assert.equal(t.step, 10);
  assert.equal(t.length, 1000);
  assert.ok(t.ele instanceof Float64Array);
  assert.equal(t.x[0], 0);
  assert.equal(t.y[0], 0);
  assert.ok(Math.abs(t.x[100] - 1000) < 10, `x ${t.x[100]}`);
  assert.ok(Math.abs(t.y[100] - 1000) < 10, `y ${t.y[100]}`);
});

test('prepareTrack north-only track has x = 0 and y in metres', () => {
  const t = prepareTrack(ramp());
  assert.ok(Math.abs(t.x[100]) < 1e-6);
  assert.ok(Math.abs(t.y[100] - 1000) < 10);
});

test('heightAt interpolates and clamps', () => {
  const t = prepareTrack(ramp());
  assert.equal(heightAt(t, 0), 500);
  assert.ok(Math.abs(heightAt(t, 505) - 525.25) < 1e-9);
  assert.equal(heightAt(t, -50), 500);
  assert.equal(heightAt(t, 5000), 550);
});

test('gradeAt on a 5 % ramp, also at the ends', () => {
  const t = prepareTrack(ramp());
  for (const d of [0, 10, 500, 990, 1000]) assert.ok(Math.abs(gradeAt(t, d) - 0.05) < 1e-9, `d ${d}`);
});

test('headAt interpolates', () => {
  const t = prepareTrack({ ...ramp({ n: 3 }), head: [0, 1, 2] });
  assert.ok(Math.abs(headAt(t, 5) - 0.5) < 1e-9);
  assert.equal(headAt(t, 100), 2);
});

test('grade colours use the profile view order', () => {
  assert.deepEqual(GRADE_COLORS, LEVEL_COLORS);
  assert.equal(gradeColor(-0.05), 'var(--level-0)');
  assert.equal(gradeColor(0), 'var(--level-1)');
  assert.equal(gradeColor(0.03), 'var(--level-2)');
  assert.equal(gradeColor(0.059), 'var(--level-2)');
  assert.equal(gradeColor(0.06), 'var(--level-3)');
  assert.equal(gradeColor(0.09), 'var(--level-4)');
  assert.equal(gradeTextColor(0.09), 'var(--level-4-text)');
});

test('nextClimb finds a climb ahead', () => {
  const t = climbTrack(1000, 1000, 0.06);
  const c = nextClimb(t, 600);
  assert.ok(c);
  assert.ok(Math.abs(c.at - 400) <= 30, `at ${c.at}`);
  assert.ok(c.len >= 800 && c.len <= 1200, `len ${c.len}`);
  assert.ok(Math.abs(c.grade - 0.06) < 0.01, `grade ${c.grade}`);
  assert.ok(!c.open);
});

test('nextClimb: none on the flat, none shorter than 200 m', () => {
  assert.equal(nextClimb(climbTrack(0, 0, 0), 0), null);
  assert.equal(nextClimb(climbTrack(1000, 100, 0.08), 0), null);
});

test('nextClimb: open climb at the horizon, and one under way', () => {
  const t = climbTrack(1000, 3000, 0.05, 6000);
  const c = nextClimb(t, 500);
  assert.ok(c.open);
  const now = nextClimb(t, 1500);
  assert.ok(now.at < 30);
});

test('climbText', () => {
  assert.equal(climbText(null), 'kein Anstieg in den nächsten 3 km');
  assert.equal(climbText({ at: 0, len: 1200, grade: 0.087 }), 'jetzt: 8,7 % auf 1,2 km');
  assert.equal(climbText({ at: 400, len: 800, grade: 0.06, open: true }), 'in 400 m: 6,0 % auf mind. 800 m');
  assert.equal(climbText({ at: 400, len: 800, grade: 0.06 }), 'in 400 m: 6,0 % auf 800 m');
});

test('displayHead', () => {
  assert.equal(displayHead(2.5, 1, 0), 1);
  const max = (70 * Math.PI) / 180;
  const r = displayHead(1 + Math.PI, 1, 70);
  assert.ok(Math.abs(r - 1) < max);
  assert.ok(r > 1);
  assert.ok(Math.abs(displayHead(1.01, 1, 70) - 1.01) < 1e-3);
});

test('routeStatsText', () => {
  assert.equal(routeStatsText({ length_m: 22500, gain_m: 1254.6, max_ele_m: 2474.2, min_ele_m: 900 }), '22,5 km · 1255 Hm · höchster Punkt 2474 m');
});

test('gearText and progressText', () => {
  assert.equal(gearText({ gear: 9, front: 50, rear: 21 }), 'Gang 9 · 50/21');
  assert.equal(progressText(12400, 22500), '12,4 / 22,5 km');
});

// The same straight track as `ramp`, but heading east along 47N.
function eastward(n = 101, step = 10) {
  const t = ramp({ n, step });
  const perDeg = M_PER_DEG * Math.cos((47 * Math.PI) / 180);
  return { ...t, lat: t.lat.map(() => 47), lon: t.lon.map((_, i) => 11 + (i * step) / perDeg), head: t.head.map(() => 0) };
}

test('bearingAhead points along the track, north = 0, east = 90', () => {
  assert.ok(Math.abs(bearingAhead(prepareTrack(ramp()), 100)) < 1e-6);
  assert.ok(Math.abs(bearingAhead(prepareTrack(eastward()), 100) - 90) < 1e-6);
});

test('bearingAhead at the end of the route falls back to the heading', () => {
  const t = prepareTrack(ramp()); // 1000 m, head = π/2 (north)
  assert.ok(Math.abs(bearingAhead(t, t.length)) < 1e-6);
  assert.ok(Math.abs(bearingAhead(t, t.length + 50)) < 1e-6);
  assert.ok(Math.abs(bearingAhead(prepareTrack(eastward()), 1000) - 90) < 1e-6);
});

test('turnToward takes the shorter way round', () => {
  assert.equal(turnToward(350, 10, 0.5), 0);
  assert.equal(turnToward(10, 350, 0.5), 0);
  assert.equal(turnToward(90, 180, 1), 180);
  assert.equal(turnToward(90, 180, 0), 90);
});

test('latLngAt interpolates between the steps and clamps to the route', () => {
  const t = prepareTrack(ramp()); // 47N 11E northwards, 10 m steps
  const [lat, lon] = latLngAt(t, 15);
  assert.ok(Math.abs(lat - (47 + 15 / M_PER_DEG)) < 1e-9);
  assert.equal(lon, 11);
  assert.deepEqual(latLngAt(t, -5), [47, 11]);
  assert.deepEqual(latLngAt(t, t.length + 100), [t.lat[100], 11]);
});

test('angleGap is the smaller angle between two bearings', () => {
  assert.ok(angleGap(359.9999999999968, 0) < 1e-6);
  assert.equal(angleGap(10, 350), 20);
  assert.equal(angleGap(90, 270), 180);
});

test('shareAt follows Web Mercator length, not metres, on a long north-south route', () => {
  // 100 km northwards from 47N in 100 m steps: line-progress in MapLibre grows with sec(latitude).
  const t = prepareTrack(ramp({ n: 1001, step: 100, grade: 0 }));
  const shares = mercatorShares(t);
  const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const [lat0] = latLngAt(t, 0);
  const [latEnd] = latLngAt(t, t.length);
  for (const d of [0, 25000, 50000, 73210, t.length]) {
    const [lat] = latLngAt(t, d);
    const expected = (merc(lat) - merc(lat0)) / (merc(latEnd) - merc(lat0));
    assert.ok(Math.abs(shareAt(t, shares, d) - expected) < 2e-5, `at ${d} m`);
  }
  assert.ok(Math.abs(shareAt(t, shares, 50000) - 0.5) > 1e-3, 'metres would put the stop off the dot');
  assert.equal(shareAt(t, shares, -10), 0);
  assert.equal(shareAt(t, shares, t.length + 10), 1);
});
