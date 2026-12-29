// Texts and small decisions for the function test tab on the service page.

const OUTCOMES = {
  passed: 'bestanden',
  failed: 'nicht bestanden',
  measured: 'gemessen',
  not_checked: 'nicht geprüft',
};

/** German name of a check outcome (`passed`, `failed`, `measured`, `not_checked`). */
export function outcomeText(outcome) {
  return OUTCOMES[outcome] || outcome;
}

/** The checks grouped by `group`, groups in the order they first appear. */
export function groupChecks(checks) {
  const groups = [];
  const byName = new Map();
  for (const check of checks) {
    let g = byName.get(check.group);
    if (!g) {
      g = { group: check.group, checks: [] };
      byName.set(check.group, g);
      groups.push(g);
    }
    g.checks.push(check);
  }
  return groups;
}

/** The instruction to speak when the running test shows a new cue, else null. */
export function cueToSpeak(prevCue, view) {
  return view && view.cue !== prevCue ? view.instruction : null;
}

const pad = (n) => String(n).padStart(2, '0');

/** Start time of a test in local time: 09.11.2026 18:30 */
export function formatTestTime(ms) {
  const d = new Date(ms);
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
