import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECS_TO_M, EXAG, terrainHeight, smoothNow, shownAt, newAnchor, gridStill, smoothPos, roadFrame, ROUTE_XS } from './grid-view.js';
import { headAt } from './route.js';

test('fixed depth scale and exaggeration', () => {
  assert.equal(SECS_TO_M, 7);
  assert.equal(EXAG, 2);
});

test('terrainHeight is zero on the road', () => {
  assert.equal(terrainHeight(123, 0), 0);
  assert.equal(terrainHeight(123, 4), 0);
  assert.equal(terrainHeight(123, -4), 0);
});

test('terrainHeight is deterministic and varies with depth', () => {
  assert.equal(terrainHeight(500, 200), terrainHeight(500, 200));
  assert.notEqual(terrainHeight(500, 200), terrainHeight(900, 200));
});

test('terrainHeight stays within 60 m at the outer columns', () => {
  for (let d = 0; d < 20000; d += 37) {
    for (const x of [-640, 640]) assert.ok(Math.abs(terrainHeight(d, x)) <= 60, `d=${d} x=${x}`);
  }
});

test('smoothNow counts on between live values, at most 1.5 s', () => {
  assert.equal(smoothNow(100, 0, 700, true), 100.7);
  assert.equal(smoothNow(100, 0, 5000, true), 101.5);
  assert.equal(smoothNow(100, 1000, 500, true), 100);
});

test('smoothNow stands still when the ride is not active', () => {
  assert.equal(smoothNow(100, 0, 700, false), 100);
});

test('newAnchor only for a new ride time or a phase change', () => {
  assert.equal(newAnchor(null, 10, true), true);
  assert.equal(newAnchor({ rideSecs: 10, active: true }, 10, true), false);
  assert.equal(newAnchor({ rideSecs: 10, active: true }, 11, true), true);
  assert.equal(newAnchor({ rideSecs: 10, active: true }, 10, false), true);
  assert.equal(newAnchor({ rideSecs: 10, active: false }, 10, false), false);
});

// Plays live frames `[ms, rideSecs]` into anchors like the grid does (frames drawn every 16 ms, frames arriving in
// between) and returns the lowest and highest speed of the shown ride time, in ride seconds per second.
function speeds(updates, untilMs) {
  let anchor = null;
  let ui = 0;
  let prev = null;
  let min = Infinity;
  let max = -Infinity;
  for (let t = 0; t < untilMs; t += 16) {
    while (ui < updates.length && updates[ui][0] <= t) {
      const [at, secs] = updates[ui++];
      if (newAnchor(anchor, secs, true)) {
        const offset = anchor ? shownAt(anchor, at) - secs : 0;
        anchor = { rideSecs: secs, active: true, receivedAt: at, offset };
      }
    }
    if (!anchor) continue;
    const now = shownAt(anchor, t);
    if (prev != null && t > 1000) {
      const v = (now - prev) / 0.016;
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    prev = now;
  }
  return { min, max };
}

test('repeated frames with the same ride time keep the clock running forward at 1x', () => {
  // A new ride time every 1000 ms (arriving between two drawn frames), repeats of it 300 and 700 ms later.
  const updates = [];
  for (let s = 0; s < 10; s++) updates.push([s * 1000 + 5, s], [s * 1000 + 305, s], [s * 1000 + 705, s]);
  const { min, max } = speeds(updates, 9000);
  assert.ok(min > 0.99 && max < 1.01, `speed ${min} … ${max}`);
});

test('a new ride time 80 ms early or late only bends the speed a little and never backwards', () => {
  const updates = [];
  for (let s = 0; s < 10; s++) updates.push([s * 1000 + (s % 2 ? 80 : -80) + 100, s]);
  const { min, max } = speeds(updates, 9000);
  assert.ok(min > 0.4 && max < 1.6, `speed ${min} … ${max}`);
});

test('shownAt is continuous when a new anchor arrives and fades the offset out', () => {
  const a = { rideSecs: 10, receivedAt: 0, active: true, offset: 0 };
  const at = 1013;
  const b = { rideSecs: 11, receivedAt: at, active: true, offset: shownAt(a, at) - 11 };
  assert.ok(Math.abs(shownAt(b, at) - shownAt(a, at)) < 1e-9);
  assert.equal(shownAt(b, at + 2100), 11 + 1.5);
});

test('gridStill: paused and settled is still, waiting data or a moving camera is not', () => {
  const base = { active: false, sinceMs: 0, settled: true, offset: 0, dirty: false };
  assert.equal(gridStill(base), true);
  assert.equal(gridStill({ ...base, dirty: true }), false);
  assert.equal(gridStill({ ...base, settled: false }), false);
  assert.equal(gridStill({ ...base, offset: 0.2 }), false);
});

test('gridStill: an offset still fading keeps drawing, a faded one does not', () => {
  const base = { active: false, settled: true, offset: 0.2, dirty: false };
  assert.equal(gridStill({ ...base, sinceMs: 1000 }), false);
  assert.equal(gridStill({ ...base, sinceMs: 2100 }), true);
});

test('gridStill: active only once the clock has run into its lead cap', () => {
  const base = { active: true, settled: true, offset: 0, dirty: false };
  assert.equal(gridStill({ ...base, sinceMs: 900 }), false);
  assert.equal(gridStill({ ...base, sinceMs: 1499 }), false);
  assert.equal(gridStill({ ...base, sinceMs: 1500 }), true);
  assert.equal(gridStill({ ...base, sinceMs: 60000 }), true);
});

test('smoothPos stands still when the ride is not active', () => {
  const a = { pos: 100, mps: 7, receivedAt: 0, active: false, offset: 0 };
  assert.equal(smoothPos(a, 0), 100);
  assert.equal(smoothPos(a, 1000), 100);
});

test('smoothPos runs on with the speed, at most 1.5 s ahead', () => {
  const a = { pos: 100, mps: 7, receivedAt: 1000, active: true, offset: 0 };
  assert.equal(smoothPos(a, 1000), 100);
  assert.ok(Math.abs(smoothPos(a, 1700) - 104.9) < 1e-9);
  assert.ok(Math.abs(smoothPos(a, 6000) - 110.5) < 1e-9);
  assert.equal(smoothPos(a, 500), 100);
});

test('smoothPos fades a jump of a new anchor instead of jumping', () => {
  const a = { pos: 100, mps: 7, receivedAt: 0, active: true, offset: 0 };
  const at = 1013;
  const b = { pos: 106, mps: 7, receivedAt: at, active: true, offset: smoothPos(a, at) - 106 };
  assert.ok(Math.abs(smoothPos(b, at) - smoothPos(a, at)) < 1e-9);
  // Half-way through the fade it lies between the two, then the offset is gone.
  const mid = smoothPos(b, at + 200);
  assert.ok(mid > 106 + 0.2 * 7 && mid < smoothPos(a, at + 200), `mid ${mid}`);
  assert.equal(smoothPos(b, at + 2100), 106 + 1.5 * 7);
});

// A prepared track of a climb with hairpins: 150 m east, then `n` hairpins of radius r (alternating left and
// right) joined by 80 m straights, 8 % up; heading computed like the server (over +-20 m, unwrapped, 40 m box).
function serpentine({ n = 6, r = 15 } = {}) {
  const pts = [];
  let x = 0, y = 0, h = 0;
  const go = (len, turn) => {
    for (let i = 0; i < len; i++) {
      h += turn / len;
      x += Math.cos(h);
      y += Math.sin(h);
      pts.push([x, y]);
    }
  };
  pts.push([0, 0]);
  go(150, 0);
  for (let k = 0; k < n; k++) {
    go(Math.round(Math.PI * r), k % 2 ? -Math.PI : Math.PI);
    go(80, 0);
  }
  go(300, 0);
  const step = 10;
  const xs = [], ys = [];
  for (let i = 0; i < pts.length; i += step) { xs.push(pts[i][0]); ys.push(pts[i][1]); }
  const count = xs.length;
  const raw = [];
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - 2), b = Math.min(count - 1, i + 2);
    let v = Math.atan2(ys[b] - ys[a], xs[b] - xs[a]);
    if (i > 0) {
      while (v - raw[i - 1] > Math.PI) v -= 2 * Math.PI;
      while (v - raw[i - 1] < -Math.PI) v += 2 * Math.PI;
    }
    raw.push(v);
  }
  const head = raw.map((_, i) => {
    let s = 0, c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(count - 1, i + 2); k++) { s += raw[k]; c++; }
    return s / c;
  });
  return {
    step, length: (count - 1) * step, ele: Float64Array.from(xs, (_, i) => 1000 + 0.08 * i * step),
    x: Float64Array.from(xs), y: Float64Array.from(ys), head: Float64Array.from(head),
  };
}

test('roadFrame without curves is the straight grid along the camera', () => {
  const t = serpentine();
  const frame = roadFrame();
  const yaw = 0.3;
  frame.build({ track: t, pos: 400, camYaw: yaw, maxDeg: 0, back: 40, ahead: 1200 });
  const out = [0, 0];
  for (const [d, x] of [[0, 0], [100, 0], [-30, 0], [500, 4], [800, -360]]) {
    frame.point(d, x, out);
    const ex = d * Math.cos(yaw) + x * Math.sin(yaw);
    const ey = d * Math.sin(yaw) - x * Math.cos(yaw);
    assert.ok(Math.abs(out[0] - ex) < 1e-6 && Math.abs(out[1] - ey) < 1e-6, `d=${d} x=${x}: ${out}`);
  }
});

test('roadFrame keeps the road width and follows the heading near the rider', () => {
  const t = serpentine();
  const frame = roadFrame();
  const pos = 160;
  frame.build({ track: t, pos, camYaw: headAt(t, pos + 25), maxDeg: 160, back: 40, ahead: 1200 });
  const a = [0, 0], b = [0, 0];
  for (let d = -28; d <= 300; d += 20) {
    frame.point(d, -4, a);
    frame.point(d, 4, b);
    assert.ok(Math.abs(Math.hypot(b[0] - a[0], b[1] - a[1]) - 8) < 0.5, `width at ${d}`);
  }
  frame.point(0, 0, a);
  assert.ok(Math.hypot(a[0], a[1]) < 1e-9, 'rider at the origin');
});

// Signed area of the quad a, b, c, d (shoelace).
function area(p) {
  let s = 0;
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = p[i];
    const [x1, y1] = p[(i + 1) % 4];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
}

test('roadFrame: no grid cell folds over in the hairpins (70 and 160 degrees)', () => {
  const t = serpentine();
  const frame = roadFrame();
  for (const maxDeg of [70, 160]) {
    for (let pos = 100; pos < 900; pos += 37) {
      frame.build({ track: t, pos, camYaw: headAt(t, pos + 25), maxDeg, back: 40, ahead: 1200 });
      const rows = [];
      for (let d = -28; d <= 1200; d += 20) rows.push(ROUTE_XS.map((x) => frame.point(d, x, [0, 0])));
      for (let r = 0; r < rows.length - 1; r++) {
        for (let j = 0; j < ROUTE_XS.length - 1; j++) {
          const s = area([rows[r][j], rows[r][j + 1], rows[r + 1][j + 1], rows[r + 1][j]]);
          assert.ok(s > 0, `maxDeg ${maxDeg} pos ${pos} row ${r} col ${j}: area ${s}`);
        }
      }
    }
  }
});

test('roadFrame tells the offset actually used: x on a straight, pulled in on the inside of a hairpin', () => {
  const t = serpentine();
  const frame = roadFrame();
  const out = [0, 0, 0];
  frame.build({ track: t, pos: 20, camYaw: headAt(t, 45), maxDeg: 160, back: 40, ahead: 1200 });
  frame.point(40, -360, out);
  assert.equal(out[2], -360);
  // The first hairpin (a left turn) starts at 150 m: its inside is left of the road.
  frame.point(150 + 23 - 20, -360, out);
  assert.ok(out[2] < -4 && out[2] > -30, `inside ${out[2]}`);
  frame.point(150 + 23 - 20, 360, out);
  assert.equal(out[2], 360);
});
