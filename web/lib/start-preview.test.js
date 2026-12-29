import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeBlocks, historyText, figures, smallLines } from './start-preview.js';

const step = (name, secs, a, b = a) => ({ name, duration_secs: secs, start_watts: a, end_watts: b });

test('describeBlocks: ramp, flat and repeated blocks', () => {
  const program = {
    blocks: [
      { repeat: 1, steps: [step('Aufwärmen', 300, 60, 100)] },
      { repeat: 4, steps: [step('Intervall', 240, 170), step('Erholung', 180, 80)] },
      { repeat: 1, steps: [step('A', 60, 90), step('B', 3725, 100, 80)] },
    ],
  };
  assert.deepEqual(describeBlocks(program), [
    'Aufwärmen 5:00 · 60→100 W',
    '4 × (Intervall 4:00 · 170 W / Erholung 3:00 · 80 W)',
    'A 1:00 · 90 W / B 1:02:05 · 100→80 W',
  ]);
});

test('describeBlocks: empty or missing blocks', () => {
  assert.deepEqual(describeBlocks({}), []);
  assert.deepEqual(describeBlocks({ blocks: [{ repeat: 2, steps: [] }] }), []);
});

test('describeBlocks: long blocks are summarised', () => {
  const steps = [100, 120, 140, 160, 180].map((w) => step(`Stufe ${w} W`, 120, w));
  assert.deepEqual(describeBlocks({ blocks: [{ repeat: 1, steps }] }), ['5 Abschnitte 10:00 · 100–180 W ↗']);
  assert.deepEqual(describeBlocks({ blocks: [{ repeat: 2, steps }] }), ['2 × (5 Abschnitte 10:00 · 100–180 W ↗)']);
  const four = steps.slice(0, 4);
  assert.match(describeBlocks({ blocks: [{ repeat: 1, steps: four }] })[0], /^Stufe 100 W 2:00 · 100 W \//);
});

test('describeBlocks: pyramid shows rise and fall', () => {
  const steps = [110, 130, 150, 170, 150, 130, 110].map((w) => step(`S${w}`, 120, w));
  assert.deepEqual(describeBlocks({ blocks: [{ repeat: 1, steps }] }), ['7 Abschnitte 14:00 · 110–170 W ↗↘']);
});

const seg = (start, secs, a, b = a) => ({ start_secs: start, duration_secs: secs, start_watts: a, end_watts: b });

const ride = (startedAt, extra = {}) => ({
  program_id: 7, finished: true, started_at: startedAt,
  avg_watts: 118, avg_pulse: 132, elevation_gain_m: 82.4, ...extra,
});

test('historyText: count and the newest finished ride of this program', () => {
  const oct24 = new Date(2026, 9, 24, 18, 0).getTime() / 1000;
  const rides = [
    ride(oct24 + 86_400, { finished: false }),
    ride(oct24),
    ride(oct24 - 86_400, { avg_watts: 100 }),
    ride(oct24 - 2 * 86_400, { program_id: 8 }),
    ride(oct24 - 3 * 86_400, { avg_pulse: null }),
  ];
  assert.equal(historyText(rides, 7), '3× gefahren · zuletzt am 24.10.2026: Ø 118 W, Ø Puls 132, 82 Hm');
  assert.equal(historyText([ride(oct24, { avg_pulse: null })], 7), '1× gefahren · zuletzt am 24.10.2026: Ø 118 W, 82 Hm');
  assert.equal(historyText(rides, 9), 'Noch nie gefahren');
  assert.equal(historyText([], 7), 'Noch nie gefahren');
});

test('figures and smallLines: a program', () => {
  const segments = [{ duration_secs: 720, start_watts: 60, end_watts: 100 }, { duration_secs: 720, start_watts: 140, end_watts: 140 }];
  const detail = { total_secs: 1440, segments, program: { blocks: [] }, elevation_preview: { gain_m: 63.2 } };
  assert.deepEqual(figures(detail), [
    { value: '24:00', label: 'Gesamtdauer' }, { value: '110 W', label: 'im Schnitt' },
    { value: '≈ 158 kJ', label: 'Arbeit' }, { value: '≈ 63 Hm', label: 'bergauf' }]);
  assert.deepEqual(smallLines(detail), ['max 140 W · ≈ 158 kcal']);
  assert.deepEqual(figures({ ...detail, elevation_preview: null }).map((f) => f.label), ['Gesamtdauer', 'im Schnitt', 'Arbeit']);
  assert.deepEqual(figures({ total_secs: 0, segments: [], program: { blocks: [] } }), [{ value: '0:00', label: 'Gesamtdauer' }]);
  assert.deepEqual(smallLines({ total_secs: 0, segments: [], program: { blocks: [] } }), []);
});

test('figures and smallLines: a route', () => {
  const route = { difficulty_pct: 50, curve_max_deg: 70, stats: { length_m: 15000, gain_m: 907.6, max_ele_m: 1400.2, min_ele_m: 500 } };
  const detail = { total_secs: 0, segments: [], program: { blocks: [], route } };
  assert.deepEqual(figures(detail), [{ value: '15,0 km', label: 'Strecke' }, { value: '908 Hm', label: 'bergauf' }, { value: '1400 m', label: 'höchster Punkt' }]);
  assert.deepEqual(smallLines(detail), ['Schwierigkeit 50 % · Kurven bis 70°']);
});

test('historyText: free rides do not count those of a deleted program', () => {
  const ride = (program_id, program_name, avg_watts) => ({ finished: true, program_id, program_name, avg_watts, avg_pulse: null, elevation_gain_m: 5, started_at: 1792843200 });
  const rides = [ride(null, 'Gelöscht', 200), ride(null, null, 90), ride(null, null, 80), ride(4, 'Pyramide', 110)];
  assert.match(historyText(rides, null), /^2× gefahren · zuletzt am .*: Ø 90 W/);
  assert.equal(historyText([rides[0]], null), 'Noch nie gefahren');
});
