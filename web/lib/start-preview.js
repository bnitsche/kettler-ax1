// Pure helpers for the preview before a ride: figures and short text lines describing a program.

import { duration, energy, km } from './format.js';
import { gainText, heightText } from './elevation.js';
import { settingsText } from './route-edit.js';

function describeStep(s) {
  const watts = s.start_watts === s.end_watts ? `${s.start_watts} W` : `${s.start_watts}→${s.end_watts} W`;
  return `${s.name} ${duration(s.duration_secs)} · ${watts}`;
}

// "↗", "↘" or "↗↘" from the step levels; empty when flat or irregular.
function direction(steps) {
  const lv = steps.map((s) => (s.start_watts + s.end_watts) / 2);
  const peak = lv.indexOf(Math.max(...lv));
  const last = lv.length - 1;
  if (lv[0] === lv[last] && peak === 0) return '';
  if (peak === 0) return lv[last] < lv[0] ? '↘' : '';
  if (peak === last) return '↗';
  return lv[0] < lv[peak] && lv[last] < lv[peak] ? '↗↘' : '';
}

// A block with many steps (staircase, ramp test) is summarised instead of listed.
function describeMany(steps) {
  const secs = steps.reduce((sum, s) => sum + s.duration_secs, 0);
  const watts = steps.flatMap((s) => [s.start_watts, s.end_watts]);
  const lo = Math.min(...watts);
  const hi = Math.max(...watts);
  const hint = direction(steps);
  return `${steps.length} Abschnitte ${duration(secs)} · ${lo === hi ? lo : `${lo}–${hi}`} W${hint ? ` ${hint}` : ''}`;
}

/** One line per block: "Aufwärmen 5:00 · 60→100 W", "4 × (Intervall … / Erholung …)". */
export function describeBlocks(program) {
  const lines = [];
  for (const block of (program && program.blocks) || []) {
    const raw = block.steps || [];
    if (raw.length === 0) continue;
    const text = raw.length > 4 ? describeMany(raw) : raw.map(describeStep).join(' / ');
    lines.push((block.repeat || 1) > 1 ? `${block.repeat} × (${text})` : text);
  }
  return lines;
}

/** Work in joules, seconds and highest watts of the program ridden on target. */
function totals(segments) {
  let joules = 0;
  let secs = 0;
  let max = 0;
  for (const s of segments || []) {
    joules += s.duration_secs * (s.start_watts + s.end_watts) / 2;
    secs += s.duration_secs;
    max = Math.max(max, s.start_watts, s.end_watts);
  }
  return { joules, secs, max };
}

/** The big figures of the preview for the JSON of GET /api/programs/{id}. */
export function figures(detail) {
  const route = detail.program && detail.program.route;
  if (route) {
    return [
      { value: `${km(route.stats.length_m)} km`, label: 'Strecke' },
      { value: gainText(route.stats.gain_m), label: 'bergauf' },
      { value: heightText(route.stats.max_ele_m), label: 'höchster Punkt' },
    ];
  }
  const out = [{ value: duration(detail.total_secs), label: 'Gesamtdauer' }];
  const { joules, secs } = totals(detail.segments);
  if (secs > 0) out.push({ value: `${Math.round(joules / secs)} W`, label: 'im Schnitt' }, { value: `≈ ${energy(joules / 1000).kj} kJ`, label: 'Arbeit' });
  if (detail.elevation_preview) out.push({ value: `≈ ${gainText(detail.elevation_preview.gain_m)}`, label: 'bergauf' });
  return out;
}

/** What stands small below the big figures. */
export function smallLines(detail) {
  const route = detail.program && detail.program.route;
  if (route) return [settingsText(route)];
  const { joules, secs, max } = totals(detail.segments);
  return secs > 0 ? [`max ${max} W · ≈ ${energy(joules / 1000).kcal} kcal`] : [];
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * The rider's finished rides of this program (matched by id, `rides` newest first):
 * "3× gefahren · zuletzt am 24.10.2026: Ø 118 W, Ø Puls 132, 82 Hm" or "Noch nie gefahren".
 * `programId` null: rides without a program. Those of a deleted program keep its name and do not count.
 */
export function historyText(rides, programId) {
  const done = (rides || []).filter((r) => r.finished && (programId == null ? r.program_id == null && !r.program_name : r.program_id === programId));
  if (done.length === 0) return 'Noch nie gefahren';
  const last = done[0];
  const d = new Date(last.started_at * 1000);
  const values = [`Ø ${last.avg_watts} W`];
  if (last.avg_pulse != null) values.push(`Ø Puls ${last.avg_pulse}`);
  values.push(gainText(last.elevation_gain_m));
  return `${done.length}× gefahren · zuletzt am ${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}: ${values.join(', ')}`;
}
