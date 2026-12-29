import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rideState, loadFinished, backTarget, routeSummary } from './history.js';

test('rideState', () => {
  assert.equal(rideState({ id: 3, finished: true }, null, false), 'finished');
  assert.equal(rideState({ id: 3, finished: true }, 3, true), 'finished');
  assert.equal(rideState({ id: 3, finished: false }, null, false), 'unknown');
  assert.equal(rideState({ id: 3, finished: false }, 3, true), 'running');
  assert.equal(rideState({ id: 3, finished: false }, null, true), 'aborted');
  assert.equal(rideState({ id: 3, finished: false }, 4, true), 'aborted');
});

test('loadFinished retries until the summary is finished', async () => {
  const states = [false, false, true, true];
  let calls = 0;
  const sleeps = [];
  const load = async () => ({ summary: { finished: states[calls++] } });
  const detail = await loadFinished(load, { sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(detail.summary.finished, true);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [300, 300]);
});

test('loadFinished gives up after five retries and returns the last detail', async () => {
  let calls = 0;
  const load = async () => ({ n: ++calls, summary: { finished: false } });
  const detail = await loadFinished(load, { sleep: async () => {} });
  assert.equal(calls, 6);
  assert.equal(detail.n, 6);
});

test('loadFinished passes errors on', async () => {
  const load = async () => { throw new Error('weg'); };
  await assert.rejects(loadFinished(load, { sleep: async () => {} }), /weg/);
});

test('backTarget leads back to where the ride was opened', () => {
  assert.deepEqual(backTarget('#/history/7'), { href: '#/history', text: 'Zurück zum Verlauf' });
  assert.deepEqual(backTarget('#/history/compare/1/2'), { href: '#/history', text: 'Zurück zum Verlauf' });
  assert.deepEqual(backTarget('#/stats/ride/7'), { href: '#/stats', text: 'Zurück zur Statistik' });
});

const routeDetail = (distance_m, ride_secs, reached_m, length_m = 22500) => ({
  summary: { distance_m, ride_secs, elevation_gain_m: 410.4 },
  route: { length_m, reached_m, step_m: 10, ele: [] },
});

test('routeSummary of a finished route ride', () => {
  assert.deepEqual(routeSummary(routeDetail(22500, 3600, 22495)),
    { km: 22.5, of: 22.5, gain: 410.4, avgKmh: 22.5, complete: true });
});

test('routeSummary of an aborted route ride shows the progress', () => {
  const r = routeSummary(routeDetail(12400, 2000, 12400));
  assert.equal(r.km, 12.4);
  assert.equal(r.of, 22.5);
  assert.equal(r.complete, false);
});

test('routeSummary rounds the average speed to one decimal', () => {
  assert.equal(routeSummary(routeDetail(10000, 2000, 10000)).avgKmh, 18);
  assert.equal(routeSummary(routeDetail(10000, 3000, 10000)).avgKmh, 12);
  assert.equal(routeSummary(routeDetail(7777, 1999, 7777)).avgKmh, 14);
  assert.equal(routeSummary(routeDetail(7000, 1999, 7000)).avgKmh, 12.6);
});

test('routeSummary without time or route', () => {
  assert.equal(routeSummary(routeDetail(0, 0, 0)).avgKmh, 0);
  assert.equal(routeSummary({ summary: {}, route: null }), null);
});
