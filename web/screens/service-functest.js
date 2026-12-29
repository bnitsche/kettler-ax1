// Service page, tab "Funktionstest": start the guided device test, follow it, show its verdict
// and the stored tests.

import { el } from '../lib/dom.js';
import { api } from '../lib/api.js';
import * as live from '../lib/live.js';
import { mmss } from '../lib/format.js';
import { unlock, speak } from '../lib/sound.js';
import { outcomeText, groupChecks, cueToSpeak, formatTestTime } from '../lib/functest.js';
import { createWakeLock } from '../lib/wake-lock.js';
import { openConfirmDialog } from './confirm-dialog.js';

const logUrl = (id) => `/api/service/functests/${id}/log`;

function deviceText(t) {
  const parts = [t.device_id, t.firmware && `Firmware ${t.firmware}`].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Gerät unbekannt';
}

export function functestTab() {
  const error = el('p', { class: 'error', role: 'alert', hidden: true });
  const status = el('p', { class: 'muted', role: 'status' });

  // ---- Ruhezustand
  const extras = el('input', { type: 'checkbox' });
  const startBtn = el('button', { type: 'button', class: 'btn primary', onclick: () => startTest() }, 'Test starten');
  const rideHint = el('p', { class: 'muted', hidden: true }, 'Während einer Fahrt nicht möglich.');
  const list = el('div', { class: 'strap-list' });
  const idle = el('div', {},
    el('h2', {}, 'Funktionstest'),
    el('p', {}, 'Der Funktionstest prüft in etwa 5 Minuten, ob das Gerät die Wattvorgaben annimmt und Eingaben am Cockpit meldet. Schalte das Gerät vorher aus und wieder ein oder drücke Reset. Wähle am Cockpit nichts aus.'),
    el('label', { class: 'ft-option' }, extras, 'Zusatzprüfungen (Tastenfeld, Recovery-Taste, etwa 2 Minuten mehr)'),
    el('div', { class: 'service-actions' }, startBtn),
    rideHint,
    el('h2', { class: 'service-gap' }, 'Bisherige Tests'),
    list);

  // ---- Laufend
  const stepLine = el('h2', {});
  const instruction = el('p', { class: 'ft-instruction', 'aria-live': 'polite' });
  const countdown = el('p', { class: 'ft-countdown' });
  const values = ['U/min', 'Soll W', 'Ist W'].map((label) => {
    const value = el('b', {}, '–');
    return { value, node: el('div', { class: 'svc-tile' }, label, value) };
  });
  const abortBtn = el('button', { type: 'button', class: 'btn danger', onclick: () => abortTest() }, 'Abbrechen');
  const running = el('div', { hidden: true },
    stepLine,
    instruction,
    countdown,
    el('div', { class: 'svc-tiles ft-values' }, ...values.map((v) => v.node)),
    el('div', { class: 'service-actions' }, abortBtn));

  // ---- Ergebnis
  const resultHead = el('p', { class: 'muted' });
  const resultSummary = el('p', { class: 'ft-summary' });
  const resultGroups = el('div', {});
  const resultLog = el('a', { class: 'btn', download: true }, 'Protokoll herunterladen');
  const result = el('div', { hidden: true },
    el('h2', {}, 'Ergebnis'),
    resultHead,
    resultSummary,
    resultGroups,
    el('div', { class: 'service-actions' }, resultLog,
      el('button', { type: 'button', class: 'btn', onclick: () => closeResult() }, 'Zurück')));

  const panel = el('section', { class: 'panel tab-panel', role: 'tabpanel' }, idle, running, result, error, status);

  let unsubscribe = null;
  let busy = false;
  let lastCue = null;
  /** The `functest_done` id already known; `undefined` until a live view arrived. */
  let seenDone;
  let wasRunning = false;
  let showingResult = false;
  /** Keeps the iPad awake while a test runs, so instructions are seen and heard. */
  let wakeLock = null;

  function show(msg, isError) {
    error.textContent = isError ? msg : '';
    error.hidden = !isError;
    status.textContent = isError ? '' : msg;
  }

  function layout(view) {
    const test = view && view.functest;
    running.hidden = !test;
    result.hidden = Boolean(test) || !showingResult;
    idle.hidden = Boolean(test) || showingResult;
    const ride = Boolean(view && view.ride);
    rideHint.hidden = !ride;
    startBtn.disabled = busy || ride || Boolean(test);
  }

  function renderRunning(test) {
    stepLine.textContent = `Schritt ${test.step} von ${test.steps}: ${test.title}`;
    instruction.textContent = test.instruction;
    countdown.textContent = test.remaining_secs != null ? mmss(test.remaining_secs) : '';
    countdown.hidden = test.remaining_secs == null;
    const s = test.last;
    const nums = s ? [s.rpm, s.target_watts, s.actual_watts] : [];
    values.forEach((v, i) => { v.value.textContent = s ? String(nums[i]) : '–'; });
  }

  function syncWakeLock(active) {
    if (!wakeLock) return;
    if (active) wakeLock.hold();
    else wakeLock.letGo();
  }

  function onView(view) {
    const test = view && view.functest;
    syncWakeLock(Boolean(test));
    if (test) {
      const say = cueToSpeak(lastCue, test);
      if (say) speak(say);
      lastCue = test.cue;
      if (!wasRunning) {
        wasRunning = true;
        showingResult = false;
        show('');
      }
      renderRunning(test);
    } else {
      lastCue = null;
      abortBtn.disabled = false;
    }
    const done = view ? view.functest_done : null;
    if (seenDone === undefined) {
      // The first view after the tab opened without one: its verdict is an old one.
      seenDone = done;
    } else if (done != null && done !== seenDone) {
      seenDone = done;
      wasRunning = false;
      openResult(done);
      loadList();
    } else if (!test && wasRunning && view && view.storage_error) {
      wasRunning = false;
      show('Der Test konnte nicht gespeichert werden.', true);
    }
    layout(view);
  }

  function checkRow(c) {
    return el('div', { class: 'ft-check' },
      el('div', { class: 'ft-check-head' },
        el('span', {}, c.label),
        el('span', { class: `ft-outcome ${c.outcome}` }, outcomeText(c.outcome))),
      c.detail ? el('div', { class: 'muted ft-detail' }, c.detail) : '');
  }

  async function openResult(id) {
    show('Lade Ergebnis …');
    try {
      const d = await api(`/api/service/functests/${id}`);
      resultHead.textContent = `${formatTestTime(d.started_at_ms)} · ${deviceText(d)}${d.aborted ? ' · abgebrochen' : ''}`;
      resultSummary.textContent = d.report.summary || d.summary;
      resultGroups.replaceChildren(...groupChecks(d.report.checks).map((g) =>
        el('div', { class: 'ft-group' }, el('h3', {}, g.group), ...g.checks.map(checkRow))));
      resultLog.href = logUrl(id);
      showingResult = true;
      show('');
      layout(live.current());
    } catch (e) {
      show(e.message, true);
    }
  }

  function closeResult() {
    showingResult = false;
    show('');
    layout(live.current());
  }

  function testRow(t) {
    return el('div', { class: 'strap-row' },
      el('div', { class: 'strap-info' },
        el('b', {}, formatTestTime(t.started_at_ms)), ' ',
        el('span', { class: 'muted' }, deviceText(t)),
        ...(t.aborted ? [' ', el('span', { class: 'badge aborted' }, 'abgebrochen')] : []),
        el('div', {}, t.summary)),
      el('div', { class: 'strap-actions' },
        el('a', { class: 'btn small', href: logUrl(t.id), download: true }, 'Protokoll'),
        el('button', { type: 'button', class: 'btn small', onclick: () => openResult(t.id) }, 'Ergebnis'),
        el('button', { type: 'button', class: 'btn small danger', onclick: () => remove(t) }, 'Löschen')));
  }

  async function loadList() {
    try {
      const tests = await api('/api/service/functests');
      list.replaceChildren(...(tests.length
        ? tests.map(testRow)
        : [el('p', { class: 'muted' }, 'Noch kein Test gespeichert.')]));
    } catch (e) {
      show(e.message, true);
    }
  }

  async function startTest() {
    // Inside the tap, so iOS lets the instructions be spoken.
    unlock();
    busy = true;
    showingResult = false;
    layout(live.current());
    show('');
    try {
      await api('/api/service/functest', { method: 'POST', body: { extras: extras.checked } });
    } catch (e) {
      show(e.message, true);
    } finally {
      busy = false;
      layout(live.current());
    }
  }

  async function abortTest() {
    abortBtn.disabled = true;
    try {
      await api('/api/service/functest/abort', { method: 'POST' });
    } catch (e) {
      abortBtn.disabled = false;
      show(e.message, true);
    }
  }

  function remove(t) {
    openConfirmDialog({
      title: 'Test löschen',
      text: `Der Test vom ${formatTestTime(t.started_at_ms)} und sein Protokoll werden gelöscht.`,
      confirmLabel: 'Löschen',
      onConfirm: async () => {
        await api(`/api/service/functests/${t.id}`, { method: 'DELETE' });
        show('');
        loadList();
      },
    });
  }

  return {
    panel,
    start() {
      const view = live.current();
      // A verdict stored before the tab opened is not shown again; the list has it.
      seenDone = view ? view.functest_done : undefined;
      lastCue = view && view.functest ? view.functest.cue : null;
      wasRunning = Boolean(view && view.functest);
      if (view && view.functest) renderRunning(view.functest);
      layout(view);
      wakeLock = createWakeLock();
      syncWakeLock(Boolean(view && view.functest));
      unsubscribe = live.onLive(onView);
      loadList();
    },
    stop() {
      if (unsubscribe) unsubscribe();
      unsubscribe = null;
      if (wakeLock) wakeLock.close();
      wakeLock = null;
    },
  };
}
