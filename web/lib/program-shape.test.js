import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sharedMax, programShape, heightShape, freeShape, lastChoice } from './program-shape.js';

const program = (id, ...watts) => ({ id, blocks: [{ repeat: 1, steps: watts.map((w) => ({ duration_secs: 60, start_watts: w, end_watts: w })) }] });

test('sharedMax: the highest watts of all programs, at least 200', () => {
  assert.equal(sharedMax([program(1, 100, 150)]), 200);
  assert.equal(sharedMax([program(1, 100), program(2, 320, 90), { id: 3, blocks: [], route: {} }]), 320);
  assert.equal(sharedMax([]), 200);
});

test('programShape: same scale for all, repeats unrolled', () => {
  assert.equal(programShape(program(1, 100, 200), 100, 40, 200), 'M0,40 L0,20 50,20 50,0 100,0 100,40 Z');
  const repeated = { blocks: [{ repeat: 2, steps: [{ duration_secs: 30, start_watts: 0, end_watts: 200 }] }] };
  assert.equal(programShape(repeated, 100, 40, 200), 'M0,40 L0,40 50,0 50,40 100,0 100,40 Z');
  assert.equal(programShape({ blocks: [] }, 100, 40, 200), '');
});

test('heightShape: uses its own range, a flat route is a low bar', () => {
  // The lowest point keeps a little height, so the shape never vanishes.
  assert.equal(heightShape([100, 300, 200], 100, 40), 'M0,40 L0,34 50,0 100,17 100,40 Z');
  const flat = heightShape([210, 212, 211], 100, 40);
  assert.match(flat, /^M0,40 L0,3\d/);
  assert.ok(!/,0 /.test(flat), flat);
  assert.equal(heightShape([], 100, 40), '');
  assert.equal(heightShape([5], 100, 40), '');
  assert.equal(heightShape(undefined, 100, 40), '');
});

test('freeShape is a flat bar over the whole width', () => {
  assert.equal(freeShape(100, 40), 'M0,40 L0,28 100,28 100,40 Z');
});

test('lastChoice: program of the newest finished ride that still exists, else free', () => {
  const programs = [{ id: 3 }, { id: 5 }];
  const ride = (program_id, finished = true) => ({ program_id, finished });
  assert.equal(lastChoice([ride(5), ride(3)], programs), 5);
  assert.equal(lastChoice([ride(5, false), ride(3)], programs), 3);
  assert.equal(lastChoice([ride(null), ride(3)], programs), null);
  assert.equal(lastChoice([ride(9), ride(3)], programs), null);
  assert.equal(lastChoice([], programs), null);
  assert.equal(lastChoice(null, programs), null);
});
