process.env.TZ = 'Europe/Berlin';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  periodStart, shift, isoWeek, totals, buildWindow, comparison,
  hoursMinutes, signed, signedDuration, bucketTitle, axisScale, windowLabel, axisLabel, parseView, loadView, saveView,
} from './stats.js';

const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const ride = (date, extra = {}) => ({
  id: 1, started_at: date.getTime() / 1000, ride_secs: 600, energy_kj: 100, distance_m: 5000, finished: true, ...extra,
});

test('periodStart', () => {
  assert.deepEqual(periodStart(at(2026, 10, 30, 18, 5), 'day'), at(2026, 10, 30, 0));
  assert.deepEqual(periodStart(at(2026, 10, 30), 'week'), at(2026, 10, 26, 0)); // Friday -> Monday
  assert.deepEqual(periodStart(at(2026, 11, 1), 'week'), at(2026, 10, 26, 0)); // Sunday belongs to the week before
  assert.deepEqual(periodStart(at(2026, 10, 30), 'month'), at(2026, 10, 1, 0));
});

test('shift keeps local midnight across DST', () => {
  assert.deepEqual(shift(at(2026, 10, 24, 0), 'day', 1), at(2026, 10, 25, 0));
  assert.deepEqual(shift(at(2026, 10, 25, 0), 'day', 1), at(2026, 10, 26, 0));
  assert.deepEqual(shift(at(2026, 1, 1, 0), 'month', -2), at(2025, 11, 1, 0));
});

test('isoWeek at the year change', () => {
  assert.deepEqual(isoWeek(at(2025, 12, 29)), { year: 2026, week: 1 });
  assert.deepEqual(isoWeek(at(2027, 1, 1)), { year: 2026, week: 53 });
  assert.deepEqual(isoWeek(at(2026, 10, 30)), { year: 2026, week: 44 });
});

test('buildWindow: 30 consecutive days over the DST change, evening ride on its own day', () => {
  const now = at(2026, 10, 30, 9);
  const rides = [ride(at(2026, 10, 21, 23, 30)), ride(at(2026, 10, 25, 12)), ride(at(2026, 10, 29), { finished: false })];
  const w = buildWindow(rides, 'day', now, 0);
  assert.equal(w.length, 30);
  assert.deepEqual(w[0].start, at(2026, 10, 1, 0));
  assert.deepEqual(w[29].start, at(2026, 10, 30, 0));
  assert.equal(new Set(w.map((b) => b.start.getDate())).size, 30);
  assert.equal(w[29].current, true);
  assert.equal(w[28].current, false);
  assert.equal(w[20].totals.count, 1); // 21 Oct
  assert.equal(w[24].totals.count, 1); // 25 Oct
  assert.equal(w[28].totals.count, 0); // unfinished ride left out
});

test('buildWindow paging', () => {
  const now = at(2026, 10, 30);
  assert.deepEqual(buildWindow([], 'day', now, 1)[29].start, at(2026, 9, 30, 0));
  assert.deepEqual(buildWindow([], 'week', now, 0)[0].start, at(2026, 8, 10, 0)); // KW33
  assert.deepEqual(buildWindow([], 'month', now, 0)[0].start, at(2025, 11, 1, 0));
  assert.deepEqual(buildWindow([], 'month', now, -3)[11].start, at(2026, 10, 1, 0));
});

test('totals', () => {
  assert.deepEqual(totals([ride(at(2026, 10, 1)), ride(at(2026, 10, 2))]), { secs: 1200, kj: 200, meters: 10000, count: 2 });
  assert.deepEqual(totals([]), { secs: 0, kj: 0, meters: 0, count: 0 });
});

test('comparison: running week compares up to the same weekday and time', () => {
  const now = at(2026, 10, 29, 8); // Thursday 08:00
  const rides = [ride(at(2026, 10, 27)), ride(at(2026, 10, 20)), ride(at(2026, 10, 22, 18))];
  const cur = buildWindow(rides, 'week', now, 0)[11];
  // 1 against 1: last Thursday's 18:00 ride does not count yet
  assert.deepEqual(comparison(rides, cur, 'week', now), { secs: 0, kj: 0, meters: 0, count: 0 });
});

test('comparison: running month on the 31st against a 30-day month', () => {
  const now = at(2026, 10, 31, 10);
  const rides = [ride(at(2026, 10, 5)), ride(at(2026, 9, 30, 20))];
  const cur = buildWindow(rides, 'month', now, 0)[11];
  // all of September counts
  assert.deepEqual(comparison(rides, cur, 'month', now), { secs: 0, kj: 0, meters: 0, count: 0 });
});

test('comparison: finished month against the whole previous one; null cases', () => {
  const now = at(2026, 10, 30);
  const rides = [ride(at(2026, 9, 3)), ride(at(2026, 9, 28)), ride(at(2026, 8, 31, 22))];
  const sep = buildWindow(rides, 'month', now, 0)[10];
  assert.deepEqual(comparison(rides, sep, 'month', now), { secs: 600, kj: 100, meters: 5000, count: 1 });
  const aug = buildWindow(rides, 'month', now, 0)[9];
  assert.equal(comparison(rides, aug, 'month', now), null); // July empty
  const day = buildWindow(rides, 'day', now, 0)[29];
  assert.equal(comparison(rides, day, 'day', now), null);
});

test('hoursMinutes and signed', () => {
  assert.equal(hoursMinutes(8100), '2:15');
  assert.equal(hoursMinutes(2759), '0:45');
  assert.equal(signed(185 * 60, hoursMinutes), '+3:05');
  assert.equal(signed(-210, String), '−210');
  assert.equal(signed(0, String), '±0');
});

test('bucketTitle', () => {
  const now = at(2026, 10, 30);
  assert.equal(bucketTitle(buildWindow([], 'day', now, 0)[20], 'day', now), 'Mi, 21. Oktober');
  assert.equal(bucketTitle(buildWindow([], 'week', now, 0)[11], 'week', now), 'KW44 · 26. Okt – 1. Nov');
  assert.equal(bucketTitle(buildWindow([], 'month', now, 0)[11], 'month', now), 'Oktober 2026');
});

test('windowLabel', () => {
  assert.equal(windowLabel(buildWindow([], 'day', at(2026, 10, 30), 0), 'day', at(2026, 10, 30)), '1.–30. Oktober');
  assert.equal(windowLabel(buildWindow([], 'day', at(2026, 10, 15), 0), 'day', at(2026, 10, 15)), '16. Sep – 15. Okt');
  assert.equal(windowLabel(buildWindow([], 'day', at(2026, 1, 18), 0), 'day', at(2026, 1, 18)), '20. Dez 2025 – 18. Jan 2026');
  assert.equal(windowLabel(buildWindow([], 'week', at(2026, 10, 30), 0), 'week', at(2026, 10, 30)), 'KW33–KW44');
  assert.equal(windowLabel(buildWindow([], 'month', at(2026, 10, 30), 0), 'month', at(2026, 10, 30)), 'Nov 2025 – Okt 2026');
});

test('axisLabel thins day and week labels from the right', () => {
  const days = buildWindow([], 'day', at(2026, 10, 30), 0);
  assert.equal(axisLabel(days, 29, 'day'), '30.');
  assert.equal(axisLabel(days, 27, 'day'), '28.');
  assert.equal(axisLabel(days, 28, 'day'), '');
  assert.equal(axisLabel(days, 0, 'day'), '');
  const weeks = buildWindow([], 'week', at(2026, 10, 30), 0);
  assert.equal(axisLabel(weeks, 11, 'week'), '44');
  assert.equal(axisLabel(weeks, 10, 'week'), '');
  assert.equal(axisLabel(buildWindow([], 'month', at(2026, 10, 30), 0), 0, 'month'), 'Nov');
});

test('view storage', () => {
  assert.deepEqual(parseView('{"unit":"month","metric":"kj"}'), { unit: 'month', metric: 'kj' });
  assert.deepEqual(parseView('{"unit":"year","metric":7}'), { unit: 'day', metric: 'secs' });
  assert.deepEqual(parseView('kaputt'), { unit: 'day', metric: 'secs' });
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  saveView({ unit: 'week', metric: 'km' }, storage);
  assert.deepEqual(loadView(storage), { unit: 'week', metric: 'km' });
  assert.deepEqual(loadView({ getItem: () => { throw new Error('blocked'); } }), { unit: 'day', metric: 'secs' });
});

test('buckets touch without overlap where DST starts at midnight', async () => {
  const { execFileSync } = await import('node:child_process');
  // Separate process: the zone is fixed per process.
  // TZ set inside the child: on Windows Node ignores it in the environment.
  const code = `
    process.env.TZ = 'America/Santiago';
    const { buildWindow } = await import('${new URL('./stats.js', import.meta.url).href}');
    const w = buildWindow([{ id: 1, started_at: new Date(2026, 8, 7, 0, 30).getTime() / 1000, ride_secs: 60, energy_kj: 1, distance_m: 1, finished: true }], 'day', new Date(2026, 8, 10, 12), 0);
    const gaps = w.slice(1).filter((b, i) => b.start.getTime() !== w[i].end.getTime()).length;
    console.log(JSON.stringify({ gaps, count: w.reduce((s, b) => s + b.totals.count, 0) }));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out), { gaps: 0, count: 1 });
});

test('titles and window labels name the year when it is not the current one', () => {
  const now = at(2026, 10, 30);
  const old = buildWindow([], 'day', at(2025, 10, 30), 0);
  assert.equal(bucketTitle(old[20], 'day', now), 'Di, 21. Oktober 2025');
  assert.equal(bucketTitle(buildWindow([], 'week', at(2025, 10, 30), 0)[11], 'week', now), 'KW44 2025 · 27. Okt – 2. Nov');
  assert.equal(bucketTitle(buildWindow([], 'day', now, 0)[20], 'day', now), 'Mi, 21. Oktober');
  assert.equal(windowLabel(old, 'day', now), '1.–30. Oktober 2025');
  assert.equal(windowLabel(buildWindow([], 'week', at(2025, 10, 30), 0), 'week', now), 'KW33–KW44 2025');
  assert.equal(windowLabel(buildWindow([], 'week', at(2026, 1, 15), 0), 'week', now), 'KW44 2025 – KW3 2026');
});

test('signedDuration rounds to whole minutes before the sign', () => {
  assert.equal(signedDuration(45), '±0:00');
  assert.equal(signedDuration(-59), '±0:00');
  assert.equal(signedDuration(-125), '−0:02');
  assert.equal(signedDuration(185 * 60), '+3:05');
});

test('axisScale: round steps per metric, at most four lines', () => {
  // time: 43 min -> 15-min steps up to 0:45
  assert.deepEqual(axisScale(43 * 60, 'secs'), { top: 2700, steps: [900, 1800, 2700], labels: ['0:15', '0:30', '0:45 h'] });
  // 1:37 -> 30-min steps up to 2:00
  assert.deepEqual(axisScale(97 * 60, 'secs').labels, ['0:30', '1:00', '1:30', '2:00 h']);
  assert.deepEqual(axisScale(293, 'kj'), { top: 300, steps: [100, 200, 300], labels: ['100', '200', '300 kJ'] });
  assert.deepEqual(axisScale(5210, 'kj').labels, ['2000', '4000', '6000 kJ']);
  assert.deepEqual(axisScale(22.3, 'km').labels, ['10', '20', '30 km']);
  assert.deepEqual(axisScale(3.2, 'km').labels, ['1', '2', '3', '4 km']);
  assert.deepEqual(axisScale(1, 'count'), { top: 1, steps: [1], labels: ['1 Fahrt'] });
  assert.deepEqual(axisScale(3, 'count').labels, ['1', '2', '3 Fahrten']);
  assert.deepEqual(axisScale(12, 'count').labels, ['5', '10', '15 Fahrten']);
  assert.deepEqual(axisScale(0, 'kj'), { top: 0, steps: [], labels: [] });
});
