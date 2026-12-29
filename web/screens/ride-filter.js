// Rider and program dropdowns shared by Verlauf and Statistik.

import { el } from '../lib/dom.js';
import { programOptions } from '../lib/program-filter.js';

/** Rider dropdown; `onPick(id)` on a change. */
export function riderSelect(persons, selected, onPick) {
  return el('select', { class: 'profile-input filter-select', 'aria-label': 'Fahrer', onchange: (e) => onPick(Number(e.target.value)) },
    ...persons.map((p) => el('option', { value: String(p.id), selected: p.id === selected }, p.name)));
}

/** Program dropdown over the rider's rides, „Alle Programme“ first; `onPick(key or null)` on a change. */
export function programSelect(rides, program, onPick) {
  const all = el('option', { value: '', selected: program == null }, `Alle Programme (${rides.length})`);
  return el('select', { class: 'profile-input filter-select', 'aria-label': 'Programm', onchange: (e) => onPick(e.target.value || null) },
    all, ...programOptions(rides).map((o) => el('option', { value: o.key, selected: o.key === program }, `${o.name} (${o.count})`)));
}

/** „7 von 24 Fahrten“ while a filter hides some, else nothing. */
export function filterCount(shown, total) {
  return el('span', { class: 'muted filter-count', hidden: shown === total }, `${shown} von ${total} Fahrten`);
}
