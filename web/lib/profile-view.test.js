import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heightAt, shiftedPreview, loadLevel, LEVEL_COLORS, targetAt, nextHarder, profileWindow, levelAt, colorPieces, curveSlice, windowRange, segmentWatts, labelHasWatts, gradeSegments, gradeLevel } from './profile-view.js';

const segs = [
  { label: 'Einfahren', start_secs: 0, duration_secs: 300, start_watts: 100, end_watts: 100 },
  { label: 'Intervall 1/2', start_secs: 300, duration_secs: 180, start_watts: 170, end_watts: 170 },
  { label: 'Erholung', start_secs: 480, duration_secs: 120, start_watts: 90, end_watts: 90 },
];
const ramp = { label: 'Rampe', start_secs: 600, duration_secs: 60, start_watts: 100, end_watts: 200 };

test('heightAt interpolates, clamps and handles no points', () => {
  assert.equal(heightAt([[0, 0], [10, 5]], 5), 2.5);
  assert.equal(heightAt([[0, 0], [10, 5]], 99), 5);
  assert.equal(heightAt([[0, 0], [10, 5]], -4), 0);
  assert.equal(heightAt([], 3), 0);
});

test('shiftedPreview starts at now and moves to the current height', () => {
  assert.deepEqual(shiftedPreview([[0, 0], [10, 10], [20, 10]], 10, 4), [[10, 4], [20, 4]]);
  assert.deepEqual(shiftedPreview([[0, 0], [10, 10]], 15, 7), [[15, 7]]);
});

test('loadLevel picks the colour step by watts relative to flat watts', () => {
  assert.equal(loadLevel(60, 70), 0);
  assert.equal(loadLevel(70, 70), 1);
  assert.equal(loadLevel(105, 70), 2);
  assert.equal(loadLevel(140, 70), 3);
  assert.equal(loadLevel(175, 70), 4);
  assert.equal(loadLevel(100, 0), 1);
  assert.deepEqual(LEVEL_COLORS, ['var(--level-0)', 'var(--level-1)', 'var(--level-2)', 'var(--level-3)', 'var(--level-4)']);
});

test('targetAt follows steps and ramps', () => {
  assert.equal(targetAt(segs, 10), 100);
  assert.equal(targetAt(segs, 300), 170);
  assert.equal(targetAt(segs, 600), null);
  assert.equal(targetAt(null, 1), null);
  assert.equal(targetAt([ramp], 630), 150);
});

test('nextHarder names the next harder segment', () => {
  assert.equal(nextHarder(segs, 220), 'in 1:20: Intervall 1/2 170 W, 3:00');
  assert.equal(nextHarder(segs, 400), 'Ende in 3:20');
  assert.equal(nextHarder(segs, 600), '');
  assert.equal(nextHarder(null, 10), '');
  assert.equal(nextHarder([...segs, ramp], 500), 'in 1:40: Rampe 100–200 W, 1:00');
});

test('profileWindow shows a minute back and eight ahead', () => {
  assert.deepEqual(profileWindow(100), [40, 580]);
});

test('levelAt colours by the target and falls back to green outside the program', () => {
  assert.equal(levelAt(segs, 100, 70), 1);
  assert.equal(levelAt(segs, 300, 70), 3);
  assert.equal(levelAt(segs, 9999, 70), 1);
  assert.equal(levelAt(null, 10, 70), 1);
});

test('colorPieces splits at segment bounds and merges equal levels', () => {
  assert.deepEqual(colorPieces(segs, 0, 600, 70), [
    { from: 0, to: 300, level: 1 },
    { from: 300, to: 480, level: 3 },
    { from: 480, to: 600, level: 1 },
  ]);
  // Cut at the window ends; no segments: one green piece.
  assert.deepEqual(colorPieces(segs, 250, 320, 100), [{ from: 250, to: 300, level: 1 }, { from: 300, to: 320, level: 2 }]);
  assert.deepEqual(colorPieces(null, 0, 50, 70), [{ from: 0, to: 50, level: 1 }]);
  assert.deepEqual(colorPieces(segs, 50, 50, 70), []);
});

test('colorPieces follows a ramp in steps', () => {
  // 100 → 200 W over 60 s at 70 W flat, taken mid-step (108 … 192 W): yellow, orange, red.
  const levels = colorPieces([ramp], 600, 660, 70).map((p) => p.level);
  assert.deepEqual(levels, [2, 3, 4]);
});

test('curveSlice cuts a curve with interpolated ends', () => {
  const c = [[0, 0], [10, 10], [20, 0]];
  assert.deepEqual(curveSlice(c, 5, 15), [[5, 5], [10, 10], [15, 5]]);
  assert.deepEqual(curveSlice(c, -10, 5), [[0, 0], [5, 5]]);
  assert.deepEqual(curveSlice(c, 25, 30), []);
  assert.deepEqual(curveSlice([], 0, 10), []);
});

test('windowRange spans at least 10 m around the heights with a margin', () => {
  assert.deepEqual(windowRange([50, 52]), { min: 45, max: 57 });
  assert.deepEqual(windowRange([0, 100]), { min: -10, max: 110 });
  assert.deepEqual(windowRange([]), { min: -6, max: 6 });
  assert.deepEqual(windowRange([NaN, null, 3]), { min: -3, max: 9 });
});

test('segmentWatts names a ramp with both ends', () => {
  assert.equal(segmentWatts(segs[1]), '170 W');
  assert.equal(segmentWatts(ramp), '100–200 W');
});

test('nextHarder does not repeat watts the label already names', () => {
  const steps = [
    { label: 'Stufe 90 W', start_secs: 0, duration_secs: 120, start_watts: 90, end_watts: 90 },
    { label: 'Stufe 110 W', start_secs: 120, duration_secs: 120, start_watts: 110, end_watts: 110 },
  ];
  assert.equal(nextHarder(steps, 36), 'in 1:24: Stufe 110 W, 2:00');
});

test('labelHasWatts finds watts in a label', () => {
  assert.equal(labelHasWatts('Stufe 110 W'), true);
  assert.equal(labelHasWatts('Rampe 60–100 W'), true);
  assert.equal(labelHasWatts('110W hart'), true);
  assert.equal(labelHasWatts('Intervall 1/2'), false);
  assert.equal(labelHasWatts('Wiege'), false);
  assert.equal(labelHasWatts(null), false);
});

// 10 m steps: flat for 100 m, then 5 % for 100 m, then 10 % for 100 m (ele in metres).
const ele = [];
for (let i = 0; i <= 30; i++) ele.push(i <= 10 ? 100 : i <= 20 ? 100 + (i - 10) * 0.5 : 105 + (i - 20) * 1);
const track = { step: 10, length: 300, ele: Float64Array.from(ele) };

test('gradeSegments cuts the stretch into pieces on the step grid with their mean grade', () => {
  const pieces = gradeSegments(track, 0, 300, 100);
  assert.deepEqual(pieces.map((p) => p.d), [0, 100, 200]);
  assert.deepEqual(pieces.map((p) => Math.round(p.grade * 1000) / 1000), [0, 0.05, 0.1]);
});

test('gradeSegments starts at the piece containing d1 and stops before d2', () => {
  assert.deepEqual(gradeSegments(track, 150, 250, 100).map((p) => p.d), [100, 200]);
  assert.deepEqual(gradeSegments(track, 100, 200, 100).map((p) => p.d), [100]);
});

test('gradeSegments clips at the end of the route and handles empty stretches', () => {
  const pieces = gradeSegments(track, 250, 900, 100);
  assert.deepEqual(pieces.map((p) => p.d), [200]);
  assert.deepEqual(gradeSegments(track, 50, 50, 100), []);
  assert.deepEqual(gradeSegments(track, 400, 500, 100), []);
});

test('gradeLevel maps a grade to the colour step of the load levels', () => {
  assert.equal(gradeLevel(-0.05), 0);
  assert.equal(gradeLevel(0), 1);
  assert.equal(gradeLevel(0.04), 2);
  assert.equal(gradeLevel(0.07), 3);
  assert.equal(gradeLevel(0.12), 4);
});
