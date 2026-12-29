// What a ride will be, before it starts: figures, curve or route, blocks, the rider's earlier rides, and the
// start button. Used beside the program list, in the sheet on phones and in the dialog of the page "Programme".

import { api } from '../lib/api.js';
import { el } from '../lib/dom.js';
import { unlock as unlockSound } from '../lib/sound.js';
import { programPath, scaleMax } from '../lib/chart.js';
import { chartGrid, elevationStrip, svgEl } from '../lib/chart-dom.js';
import { describeBlocks, figures, historyText, smallLines } from '../lib/start-preview.js';
import { expectRide } from './ride.js';
import { routePreview } from './route-preview.js';

const CHART_W = 1000;
const CHART_H = 240;
const STRIP_H = 60;

/** The program's target watts with labelled grid lines: the svg and the label layer. */
function curve(segments, totalSecs) {
  const max = scaleMax(segments, []);
  const grid = chartGrid(CHART_W, CHART_H);
  grid.update(max);
  const chart = svgEl('svg', { viewBox: `0 0 ${CHART_W} ${CHART_H}`, preserveAspectRatio: 'none', class: 'chart-svg' });
  chart.append(grid.lines, svgEl('path', { class: 'program-area', d: programPath(segments, totalSecs, CHART_W, CHART_H, max) }));
  return [chart, grid.labels];
}

/**
 * `node` shows what `show({ program, person, rides })` got: a program of the list or null (ride without one), the
 * rider ({id, name}) and a promise of the rider's rides (null: unknown). The start button starts exactly that.
 * `actions`: further buttons beside it.
 */
export function createStartPreview({ actions = [] } = {}) {
  let shown = null; // { program, person }
  let starting = false;
  let disposed = false;

  const title = el('h2', { class: 'start-title' });
  const numbers = el('dl', { class: 'start-figures' });
  const small = el('p', { class: 'start-small muted' });
  const chart = el('div', { class: 'start-chart' });
  const blocks = el('ul', { class: 'start-blocks' });
  const history = el('p', { class: 'start-history muted' });
  const error = el('p', { class: 'error', role: 'alert', hidden: true });
  const startButton = el('button', { type: 'button', class: 'btn primary start-go', disabled: true, onclick: () => start() }, 'Training starten');
  const scroll = el('div', { class: 'start-scroll' }, title, numbers, small, chart, blocks, history);
  const node = el('div', { class: 'start-view' }, scroll,
    el('div', { class: 'start-foot' }, error, el('div', { class: 'dialog-actions' }, startButton, ...actions)));

  function showError(msg) {
    error.textContent = msg || '';
    error.hidden = !msg;
  }

  function empty() {
    showError('');
    scroll.scrollTop = 0;
    for (const n of [numbers, small, chart, blocks, history]) n.replaceChildren();
    chart.hidden = blocks.hidden = true;
  }

  /** Nothing to start; `text` says why. */
  function clear(text = '') {
    if (starting) return;
    shown = null;
    empty();
    title.textContent = '';
    small.textContent = text;
    startButton.disabled = true;
  }

  async function show({ program, person, rides }) {
    if (starting) return;
    const mine = { program, person };
    shown = mine;
    // An answer for something chosen earlier must not appear under the new name.
    const current = () => shown === mine && !disposed;
    empty();
    title.textContent = program ? program.name : 'Frei fahren';
    startButton.disabled = false;
    rides.then((list) => {
      if (current() && list) history.textContent = `${person.name}: ${historyText(list, program ? program.id : null)}`;
    });
    if (!program) {
      small.textContent = 'ohne Programm';
      return;
    }
    chart.hidden = false;
    try {
      const [detail, track] = await Promise.all([
        api(`/api/programs/${program.id}?person_id=${encodeURIComponent(person.id)}`),
        program.route ? api(`/api/programs/${program.id}/track`) : null,
      ]);
      if (current()) fill(detail, track);
    } catch (e) {
      if (!current()) return;
      chart.hidden = true;
      showError(e.message);
      startButton.disabled = true;
    }
  }

  function fill(detail, track) {
    // Renamed or changed on another device since the list was loaded.
    title.textContent = detail.program.name;
    numbers.replaceChildren(...figures(detail).map((f) => el('div', {}, el('dd', {}, f.value), el('dt', {}, f.label))));
    small.replaceChildren(...smallLines(detail).map((line) => el('span', {}, line)));
    if (track) {
      chart.replaceChildren(routePreview(track, { height: 160 }));
      return;
    }
    const strip = elevationStrip({ width: CHART_W, height: STRIP_H });
    const elev = detail.elevation_preview;
    chart.replaceChildren(el('div', { class: 'chart-body start-curve' }, ...curve(detail.segments, detail.total_secs)), ...(elev ? [strip.node] : []));
    if (elev) strip.update({ preview: elev, points: [], total: detail.total_secs });
    blocks.replaceChildren(...describeBlocks(detail.program).map((line) => el('li', {}, line)));
    blocks.hidden = false;
  }

  async function start() {
    if (starting || !shown) return;
    const { program, person } = shown;
    // The tap on start lets the ride screen play its cues on iOS.
    if (program) unlockSound();
    starting = true;
    const buttons = [startButton, ...actions];
    for (const b of buttons) b.disabled = true;
    showError('');
    try {
      const { id } = await api('/api/rides', { method: 'POST', body: { person_id: person.id, ...(program ? { program_id: program.id } : {}) } });
      starting = false;
      if (disposed) return;
      expectRide(id);
      location.hash = '#/ride';
    } catch (e) {
      starting = false;
      if (disposed) return;
      showError(e.message);
      for (const b of buttons) b.disabled = false;
      startButton.focus();
    }
  }

  return { node, show, clear, startButton, busy: () => starting, dispose: () => { disposed = true; } };
}
