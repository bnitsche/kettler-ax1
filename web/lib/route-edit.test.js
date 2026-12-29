import test from 'node:test';
import assert from 'node:assert/strict';
import { nameFromFile, profileBands, fitTopView, savedText, settingsText } from './route-edit.js';
import { prepareTrack } from './route.js';

function track(n) {
  return prepareTrack({
    step_m: 10,
    lat: Array.from({ length: n }, (_, i) => 47 + i * 0.0001),
    lon: Array.from({ length: n }, (_, i) => 11 + Math.sin(i / 10) * 0.0005),
    ele: Array.from({ length: n }, (_, i) => 1000 + i * 0.5),
    head: Array.from({ length: n }, () => 1.5),
  });
}

test('nameFromFile strips the extension and caps the length', () => {
  assert.equal(nameFromFile('Alpe d\'Huez.GPX'), 'Alpe d\'Huez');
  assert.equal(nameFromFile('a.b.gpx'), 'a.b');
  assert.equal(nameFromFile('x'.repeat(80) + '.gpx', 60).length, 60);
});

test('profileBands cover the track with the grade of each band', () => {
  const t = track(101);
  const bands = profileBands(t, 10);
  assert.equal(bands.length, 10);
  assert.equal(bands[0].i0, 0);
  assert.equal(bands.at(-1).i1, 100);
  for (const b of bands) assert.ok(Math.abs(b.grade - 0.05) < 1e-9);
  assert.equal(profileBands(t, 500).length, 100);
  assert.deepEqual(profileBands(track(1)), []);
});

test('fitTopView stays inside the box and keeps the aspect', () => {
  const t = track(101);
  const pts = fitTopView(t, 200, 100, 8);
  assert.equal(pts.length, 101);
  for (const [x, y] of pts) {
    assert.ok(x >= 8 - 1e-9 && x <= 192 + 1e-9);
    assert.ok(y >= 8 - 1e-9 && y <= 92 + 1e-9);
  }
  // North is up: the last point (further north) has the smaller y.
  assert.ok(pts.at(-1)[1] < pts[0][1]);
});

test('texts', () => {
  assert.equal(savedText('22,5 km', 0), '22,5 km');
  assert.equal(savedText('22,5 km', 1), '22,5 km · 1 Punkt bereinigt');
  assert.equal(savedText('22,5 km', 9), '22,5 km · 9 Punkte bereinigt');
  assert.equal(settingsText({ difficulty_pct: 100, curve_max_deg: 70 }), 'Schwierigkeit 100 % · Kurven bis 70°');
  assert.equal(settingsText({ difficulty_pct: 50, curve_max_deg: 0 }), 'Schwierigkeit 50 % · Kurven aus');
});
