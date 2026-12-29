import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VIEWS, ROUTE_VIEWS, viewsFor, VIEW_TITLES, nextView, loadView, saveView, loadFollowKeys, saveFollowKeys, leftStep, MAP_ZOOMS, loadMapZoom, saveMapZoom, mapZoomLevel } from './views.js';

const memory = (key, value) => {
  const data = new Map(key ? [[key, value]] : []);
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, v), data };
};
const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };

test('nextView cycles and falls back to the cockpit', () => {
  assert.deepEqual(VIEWS, ['cockpit', 'big', 'profile', 'grid']);
  assert.equal(nextView('cockpit'), 'big');
  assert.equal(nextView('grid'), 'cockpit');
  assert.equal(nextView('x'), 'cockpit');
});

test('loadView and saveView', () => {
  const m = memory();
  assert.equal(loadView(m), 'cockpit');
  saveView('grid', m);
  assert.equal(loadView(m), 'grid');
  assert.equal(loadView(memory('kettler.ride_view', 'quatsch')), 'cockpit');
  assert.equal(loadView(broken), 'cockpit');
  assert.doesNotThrow(() => saveView('big', broken));
});

test('loadFollowKeys and saveFollowKeys', () => {
  const m = memory();
  assert.equal(loadFollowKeys(m), true);
  saveFollowKeys(false, m);
  assert.equal(loadFollowKeys(m), false);
  assert.equal(loadFollowKeys(memory('kettler.follow_left', 'kaputt')), true);
  assert.equal(loadFollowKeys(broken), true);
  assert.doesNotThrow(() => saveFollowKeys(false, broken));
});

test('leftStep detects exactly one step per change', () => {
  assert.deepEqual(leftStep(null, 5), { seen: 5, step: false });
  assert.deepEqual(leftStep(5, 5), { seen: 5, step: false });
  assert.deepEqual(leftStep(5, 6), { seen: 6, step: true });
  assert.deepEqual(leftStep(5, 8), { seen: 8, step: true });
  assert.deepEqual(leftStep(5, 0), { seen: 0, step: false });
});

test('VIEW_TITLES names every view', () => {
  assert.deepEqual(VIEW_TITLES, { cockpit: 'Cockpit', big: 'Verlauf groß', profile: 'Profil', grid: 'Höhengitter', map: 'Karte', map3d: 'Karte 3D' });
});

test('route rides get the map and the 3D map after the grid', () => {
  assert.deepEqual(ROUTE_VIEWS, ['cockpit', 'big', 'profile', 'grid', 'map', 'map3d']);
  assert.deepEqual(viewsFor(true), ROUTE_VIEWS);
  assert.deepEqual(viewsFor(false), VIEWS);
  assert.equal(VIEW_TITLES.map, 'Karte');
  assert.equal(nextView('grid', true), 'map');
  assert.equal(nextView('map', true), 'map3d');
  assert.equal(nextView('map3d', true), 'cockpit');
  assert.equal(nextView('map3d'), 'cockpit');
  assert.equal(nextView('grid'), 'cockpit');
  assert.equal(nextView('map'), 'cockpit');
  assert.equal(loadView(memory('kettler.ride_view', 'map')), 'map');
  assert.equal(loadView(memory('kettler.ride_view', 'map3d')), 'map3d');
});

test('3D map zoom step: 1 to 5, default 3, remembered per device', () => {
  assert.deepEqual(MAP_ZOOMS, [1, 2, 3, 4, 5]);
  assert.equal(loadMapZoom(memory()), 3);
  assert.equal(loadMapZoom(memory('kettler.map3d_zoom', '5')), 5);
  assert.equal(loadMapZoom(memory('kettler.map3d_zoom', '9')), 3);
  assert.equal(loadMapZoom(memory('kettler.map3d_zoom', 'x')), 3);
  assert.equal(loadMapZoom(undefined), 3);
  const m = memory();
  saveMapZoom(4, m);
  assert.equal(loadMapZoom(m), 4);
});

test('3D map zoom step to MapLibre zoom: whole levels around 16', () => {
  assert.equal(mapZoomLevel(1), 14);
  assert.equal(mapZoomLevel(3), 16);
  assert.equal(mapZoomLevel(5), 18);
});
