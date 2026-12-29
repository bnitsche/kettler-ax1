// Statistik: one rider's sums per day, week or month as bars, tiles and the rides of the chosen period.

import { api } from '../lib/api.js';
import * as live from '../lib/live.js';
import { el } from '../lib/dom.js';
import { km, energy } from '../lib/format.js';
import { loadSelected, saveSelected } from '../lib/selection.js';
import { filterRides, effectiveFilter, loadFilter, saveFilter } from '../lib/program-filter.js';
import { riderSelect, programSelect, filterCount } from './ride-filter.js';
import {
  UNITS, METRICS, METRIC_TEXT, buildWindow, comparison, hoursMinutes, signed, signedDuration,
  bucketTitle, windowLabel, axisLabel, axisScale, loadView, saveView,
} from '../lib/stats.js';

const UNIT_TEXT = { day: 'Tag', week: 'Woche', month: 'Monat' };
const pad = (n) => String(n).padStart(2, '0');
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

// The view left for a ride detail, restored once when coming back (page and bar are not remembered otherwise).
let returnView = null;

/** A bucket total in the bar metric's unit. */
function metricValue(totals, metric) {
  if (metric === 'kj') return totals.kj;
  if (metric === 'km') return totals.meters / 1000;
  if (metric === 'count') return totals.count;
  return totals.secs;
}

function metricText(totals, metric) {
  if (metric === 'kj') return `${energy(totals.kj).kj} kJ`;
  if (metric === 'km') return `${km(totals.meters)} km`;
  if (metric === 'count') return `${totals.count} ${totals.count === 1 ? 'Fahrt' : 'Fahrten'}`;
  return hoursMinutes(totals.secs);
}

/** Segmented buttons; `onPick(value)` on a tap. */
function segmented(values, texts, active, onPick) {
  return el('div', { class: 'seg', role: 'group' }, ...values.map((v) => el('button', {
    type: 'button',
    class: v === active ? 'on' : null,
    'aria-pressed': v === active ? 'true' : 'false',
    onclick: () => onPick(v),
  }, texts[v])));
}

function tile(label, value, sub, diff) {
  return el('div', { class: 'tile stats-tile' },
    el('span', { class: 'lbl' }, label),
    el('span', { class: 'val' }, value),
    sub ? el('span', { class: 'sub' }, sub) : '',
    diff ? el('span', { class: `cmp${diff.up ? ' up' : ''}` }, diff.text) : '');
}

export function mount(root) {
  let persons = [];
  let selected = loadSelected();
  let allRides = [];
  let rides = []; // the rides of the chosen program
  let program = null;
  let { unit, metric } = loadView();
  let page = 0;
  let selectedStart = null; // start time (ms) of the chosen bucket; null = the current period
  if (returnView && returnView.unit === unit) ({ page, selectedStart } = returnView);
  returnView = null;
  let disposed = false;
  let loadToken = 0;

  const error = el('p', { class: 'error', role: 'alert', hidden: true });
  const head = el('div', { class: 'stats-controls' });
  const body = el('div', { class: 'stats-body' });
  root.append(el('section', { class: 'page stats' }, el('h1', {}, 'Statistik'), error, head, body));

  function showError(msg) {
    error.textContent = msg || '';
    error.hidden = !msg;
  }

  function renderHead() {
    const rider = riderSelect(persons, selected, (id) => {
      selected = id;
      saveSelected(id);
      // Another rider starts with all programs.
      program = null;
      saveFilter(id, null);
      loadRides();
    });
    const programs = allRides.length ? [
      programSelect(allRides, program, (p) => {
        program = p;
        saveFilter(selected, p);
        rides = filterRides(allRides, p);
        selectedStart = null;
        renderHead();
        renderBody();
      }),
      filterCount(rides.length, allRides.length),
    ] : [];
    head.replaceChildren(rider, ...programs, segmented(Object.keys(UNITS), UNIT_TEXT, unit, (u) => {
      if (u === unit) return;
      unit = u;
      page = 0;
      selectedStart = null;
      saveView({ unit, metric });
      renderHead();
      renderBody();
    }));
  }

  function renderBody() {
    const now = new Date();
    if (!rides.some((r) => r.finished)) {
      body.replaceChildren(el('p', { class: 'muted' }, program == null
        ? 'Noch keine abgeschlossene Fahrt. Unter „Training“ starten.'
        : 'Noch keine abgeschlossene Fahrt mit diesem Programm.'));
      return;
    }
    const buckets = buildWindow(rides, unit, now, page);
    let chosen = buckets.find((b) => b.start.getTime() === selectedStart);
    if (!chosen) chosen = (page === 0 && buckets.find((b) => b.current)) || buckets[buckets.length - 1];
    selectedStart = chosen.start.getTime();

    const scale = axisScale(Math.max(...buckets.map((b) => metricValue(b.totals, metric))), metric);
    const share = (v) => (scale.top > 0 ? (100 * v) / scale.top : 0);
    const bars = el('div', { class: 'stats-bars' }, ...buckets.map((b) => {
      const v = metricValue(b.totals, metric);
      const cls = ['stats-bar', b.current ? 'current' : '', b === chosen ? 'selected' : ''].filter(Boolean).join(' ');
      return el('button', {
        type: 'button',
        class: cls,
        'aria-label': `${bucketTitle(b, unit, now)}: ${metricText(b.totals, metric)}`,
        'aria-pressed': b === chosen ? 'true' : 'false',
        onclick: () => { selectedStart = b.start.getTime(); renderBody(); },
      }, el('span', { style: `height:${share(v)}%` }));
    }));
    // Grid lines with their values like the ride charts; the top one carries the unit.
    const grid = el('div', { class: 'stats-grid', 'aria-hidden': 'true' }, ...scale.steps.map((v, i) => el('div', {
      class: 'stats-gridline', style: `bottom:${share(v)}%`,
    }, el('span', {}, scale.labels[i]))));
    const axis = el('div', { class: 'stats-axis', 'aria-hidden': 'true' },
      ...buckets.map((_, i) => el('span', {}, axisLabel(buckets, i, unit))));

    const pager = (text, label, delta, disabled) => el('button', {
      type: 'button', class: 'btn small stats-page', 'aria-label': label, disabled,
      onclick: () => { page += delta; renderBody(); },
    }, text);
    const chart = el('div', { class: 'tile stats-chart' },
      el('div', { class: 'stats-chart-head' },
        pager('‹', 'Früher', 1, false),
        el('span', { class: 'stats-window' }, windowLabel(buckets, unit, now)),
        pager('›', 'Später', -1, page === 0),
        segmented(METRICS, METRIC_TEXT, metric, (m) => { metric = m; saveView({ unit, metric }); renderBody(); })),
      el('div', { class: 'stats-plot' }, bars, grid), axis);

    body.replaceChildren(chart, chosenPart(chosen, now));
  }

  function chosenPart(b, now) {
    const t = b.totals;
    const diff = comparison(rides, b, unit, now);
    const d = (value, format) => (diff ? { text: signed(value, format), up: value > 0 } : null);
    const empty = t.count === 0;
    const e = energy(t.kj);
    const title = el('h2', { class: 'stats-title' }, bucketTitle(b, unit, now),
      el('small', {}, `${b.current ? ' · bisher' : ''} · ${t.count} ${t.count === 1 ? 'Fahrt' : 'Fahrten'}`));
    const tiles = el('div', { class: 'stats-tiles' },
      tile('Zeit', empty ? '–' : hoursMinutes(t.secs), null, diff ? { text: signedDuration(diff.secs), up: Math.trunc(diff.secs / 60) > 0 } : null),
      tile('Energie', empty ? '–' : `${e.kj} kJ`, empty ? null : `${e.kcal} kcal`, d(diff && Math.round(diff.kj), String)),
      tile('Strecke', empty ? '–' : `${km(t.meters)} km`, null, d(diff && Math.round(diff.meters / 100) * 100, km)),
      tile('Fahrten', String(t.count), null, d(diff?.count, String)));
    const list = empty
      ? el('p', { class: 'muted' }, 'Keine Fahrten')
      : el('div', { class: 'stats-rides' }, ...b.rides.map((r) => {
        const start = new Date(r.started_at * 1000);
        const when = unit === 'day' ? clock(start) : `${WEEKDAYS[start.getDay()]} ${start.getDate()}.${start.getMonth() + 1}. · ${clock(start)}`;
        return el('a', { href: `#/stats/ride/${r.id}`, class: 'stats-ride', onclick: () => { returnView = { unit, page, selectedStart }; } },
          el('span', {}, `${when} · ${r.program_name || 'Frei'}`),
          el('span', { class: 'muted' }, `${hoursMinutes(r.ride_secs)} · ${energy(r.energy_kj).kj} kJ ›`));
      }));
    return el('div', { class: 'stats-chosen' }, title, tiles, list);
  }

  async function loadRides() {
    const token = ++loadToken;
    showError('');
    try {
      const r = await api(`/api/rides?person_id=${selected}`);
      if (disposed || token !== loadToken) return;
      allRides = r;
      program = effectiveFilter(allRides, loadFilter(selected));
      rides = filterRides(allRides, program);
      renderHead();
      renderBody();
    } catch (e) {
      if (disposed || token !== loadToken) return;
      showError(e.message);
    }
  }

  async function init() {
    try {
      persons = await api('/api/persons');
    } catch (e) {
      if (!disposed) showError(e.message);
      return;
    }
    if (disposed) return;
    if (persons.length === 0) {
      body.replaceChildren(el('p', { class: 'muted' }, 'Noch keine Person angelegt. Unter „Training“ anlegen.'));
      return;
    }
    // A remembered rider that was deleted meanwhile: the first one instead.
    if (!persons.some((p) => p.id === selected)) selected = persons[0].id;
    renderHead();
    loadRides();
  }

  // A ride that ends while the page is open is counted right away.
  let runningId = live.current()?.ride?.ride_id ?? null;
  const off = live.onLive((view) => {
    const id = view?.ride?.ride_id ?? null;
    if (runningId != null && id == null && selected != null) loadRides();
    runningId = id;
  });
  init();
  return () => { disposed = true; off(); };
}
