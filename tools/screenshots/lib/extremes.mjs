// The largest values the app can reasonably show. Live rewrites run inside the page, so each one is a plain
// function without outside references; `compose` joins them into one source string.

const LONG_PROGRAM = 'Grundlagenausdauer Winterplan Woche 12';
const LONG_ROUTE = 'Timmelsjoch Nordrampe – Gesamtstrecke bis zur Passhöhe';

/** Pulse, cadence, power and time at their limits (the ergometer takes 25 to 400 W). */
function device(m) {
  m.connected = true;
  Object.assign(m.last || (m.last = {}), {
    pulse: 199, rpm: 132, speed_x10: 799, distance: 187400, energy: 4999, elapsed_secs: 21599,
    actual_watts: 400, target_watts: 400,
  });
  m.pulse = 199;
  if (m.strap) m.strap.pulse = 199;
  return m;
}

function session(m) {
  const r = m.ride;
  if (!r) return m;
  const s = r.session;
  s.last = { ...m.last };
  s.ride_secs = 21599;
  s.target_watts = 400;
  s.distance_m = 187400;
  s.energy_kj = 4999;
  r.elevation_m = 2509;
  r.elevation_gain_m = 2650;
  return m;
}

function route(m) {
  const r = m.ride;
  if (!r || !r.session.route) return m;
  r.program_name = 'ROUTE';
  Object.assign(r.session.route, {
    length_m: 187400, pos_m: 187400 * 0.93, speed_kmh: 79.9, gear: 18, gear_count: 18, front: 50, rear: 11,
    difficulty_pct: 100, grade_pct: -18.4, height_m: 2509, gain_m: 2650,
  });
  return m;
}

function program(m) {
  const r = m.ride;
  if (!r || r.session.route) return m;
  r.program_name = 'PROGRAM';
  Object.assign(r.session, {
    program_secs: 21599, segment_label: 'Schwelle 4 × 8 min – Intervall 4', segment_remaining_secs: 21599,
    segment_progress: 0.6, overridden: true,
  });
  return m;
}

const paused = (m) => { if (m.ride) m.ride.session.phase = 'Paused'; return m; };
const autoPaused = (m) => { if (m.ride) m.ride.session.phase = 'AutoPaused'; return m; };
const held = (m) => { if (m.ride) m.ride.session.held = true; return m; };
const banners = (m) => {
  m.storage_error = 'disk full';
  m.stop_hold = true;
  m.strap_note = 'ambiguous';
  m.recovery_available = true;
  m.keypad = true;
  return m;
};
const deviceLost = (m) => { m.connected = false; return m; };

const compose = (...fns) => `(m) => { for (const f of [${fns.map(String).join(',')}]) m = f(m) || m; return m; }`
  .replace(/'ROUTE'/g, JSON.stringify(LONG_ROUTE)).replace(/'PROGRAM'/g, JSON.stringify(LONG_PROGRAM));

export const EXTREMES = {
  live: {
    strecke: compose(device, session, route),
    programm: compose(device, session, program),
    'strecke:pause': compose(device, session, route, paused),
    'programm:pause': compose(device, session, program, paused),
    'strecke:auto-pause': compose(device, session, route, autoPaused),
    'strecke:hinweise': compose(device, session, route, banners, held),
    'programm:hinweise': compose(device, session, program, banners, deviceLost),
  },
  variants: {
    strecke: ['pause', 'auto-pause', 'hinweise'],
    programm: ['pause', 'hinweise'],
  },
  rewrites: [],
};

const LONG_NAME = 'Maximilian-Alexander von Hohenstein-Rothenburg';
// A long ride: six hours, 187 km, the largest figures the app can reasonably show.
const BIG = {
  ride_secs: 21599, avg_watts: 312, max_watts: 400, avg_pulse: 168, max_pulse: 199, avg_rpm: 95, max_rpm: 132,
  distance_m: 187400, energy_kj: 4999, elevation_gain_m: 2650, weight_kg: 120.5, flat_watts: 150,
};
const bigRide = (r) => (r.finished ? { ...r, ...BIG } : r);
const longName = (n) => (n ? `${n} – Grundlagenausdauer Winterplan` : n);
const longProgram = (p) => ({ ...p, name: longName(p.name) });
const bigRoute = (p) => (p.route
  ? { ...p, route: { ...p.route, stats: { length_m: 187400, gain_m: 2650, max_ele_m: 2509, min_ele_m: 1210 } } }
  : p);

/** Many riders and programs, for the training selection. */
export const MANY = {
  persons: (list) => Array.from({ length: 8 }, (_, i) => ({ ...list[i % list.length], id: list[i]?.id ?? 900 + i, name: i % 2 ? `Alice ${i}` : `${LONG_NAME} ${i}` })),
  programs: (list) => Array.from({ length: 30 }, (_, i) => ({ ...list[i % list.length], id: list[i]?.id ?? 900 + i, name: `${longName(list[i % list.length].name)} ${i}` })),
  detail: (d) => ({ ...d, program: { ...longProgram(d.program), blocks: Array.from({ length: 24 }, (_, i) => d.program.blocks[i % d.program.blocks.length]) } }),
};

/** REST rewrites: long names and the largest figures in every list and detail. */
EXTREMES.rewrites = [
  [/^\/api\/persons$/, (list) => [...list.map((p, i) => (i === 0 ? { ...p, name: LONG_NAME, weight_kg: 120.5 } : p))]],
  [/^\/api\/programs$/, (list) => list.map((p) => bigRoute(longProgram(p)))],
  [/^\/api\/programs\/\d+(\?.*)?$/, (d) => ({ ...d, program: bigRoute(longProgram(d.program)) })],
  [/^\/api\/rides(\?.*)?$/, (list) => list.map((r) => bigRide({ ...r, program_name: longName(r.program_name) }))],
  [/^\/api\/rides\/\d+$/, (d) => ({ ...d, summary: bigRide({ ...d.summary, program_name: longName(d.summary.program_name) }) })],
];
