// Training selection: the rider as a switch, the programs with their shapes, and beside them the preview with the
// start button. Where it does not fit beside the list (phones) the preview comes from below. "Bearbeiten" shows the
// riders in the same place.

import { api } from '../lib/api.js';
import * as live from '../lib/live.js';
import { mmss, km } from '../lib/format.js';
import { el } from '../lib/dom.js';
import { svgEl } from '../lib/chart-dom.js';
import { summary } from '../lib/program-edit.js';
import { freeShape, heightShape, lastChoice, programShape, sharedMax } from '../lib/program-shape.js';
import { loadSelected, saveSelected, clearSelected } from '../lib/selection.js';
import { createRiderEditor } from './rider-editor.js';
import { createStartPreview } from './start-preview.js';
import { openSheet } from './sheet.js';

const SHAPE_W = 104;
const SHAPE_H = 36;
// Also in style.css ("Training selection").
const WIDE = '(min-width: 801px) and (min-height: 521px)';

export function mount(root) {
  let persons = [];
  let programs = [];
  let loaded = false;
  let gone = false;
  let selected = loadSelected();
  let choice; // program id, null = ride without a program, undefined = not known yet
  let rides = null; // { person, list: promise } of the selected rider
  let editing = false;
  let previewOpen = false; // the sheet; on large screens the preview is always there
  let sheet = null; // { kind, close }
  let rows = []; // { id, node }
  const wide = window.matchMedia(WIDE);

  const error = el('p', { class: 'error', role: 'alert', hidden: true });
  const running = el('div', { class: 'banner info', hidden: true },
    'Es läuft bereits eine Fahrt. ', el('a', { href: '#/ride', class: 'link' }, 'Zur Fahrt'));
  const question = el('h2', { class: 'rider-question', hidden: true }, 'Wer fährt?');
  const switcher = el('div', { class: 'seg rider-switch', role: 'group', 'aria-label': 'Wer fährt?' });
  const editBtn = el('button', { type: 'button', class: 'btn small', 'aria-pressed': 'false', onclick: () => setEditing(!editing) }, 'Bearbeiten');
  const head = el('div', { class: 'rider-head', hidden: true }, switcher, editBtn);
  const list = el('div', { class: 'program-list' });
  const inline = el('div', { class: 'rider-inline' }); // phones, before there is any rider
  const aside = el('aside', { class: 'select-side' });

  const cancelBtn = el('button', { type: 'button', class: 'btn sheet-only', onclick: () => sheet && sheet.close() }, 'Abbrechen');
  const preview = createStartPreview({ actions: [cancelBtn] });
  const doneBtn = el('button', { type: 'button', class: 'btn small sheet-only', onclick: () => setEditing(false) }, 'Fertig');
  const editor = createRiderEditor({
    reload: load,
    actions: [doneBtn],
    onAdded: (id) => { selectPerson(id); },
    onDeleted: (id) => { if (selected === id) { clearSelected(); selectPerson(null); } },
  });

  root.append(el('section', { class: 'page riders' }, running, error,
    el('div', { class: 'select-columns' }, el('div', { class: 'select-main' }, question, head, inline, list), aside)));

  function showError(msg) {
    error.textContent = msg || '';
    error.hidden = !msg;
  }

  // ---- Rider

  function selectPerson(id) {
    selected = id;
    if (id != null) saveSelected(id);
    rides = null;
    choice = undefined;
  }

  function pickPerson(id) {
    if (preview.busy() || id === selected) return;
    selectPerson(id);
    renderPersons();
    renderChoice();
    preselect();
  }

  function renderPersons() {
    const known = persons.some((p) => p.id === selected);
    question.hidden = persons.length === 0 || known;
    head.hidden = persons.length === 0;
    switcher.replaceChildren(...persons.map((p) => el('button', {
      type: 'button', class: p.id === selected ? 'on' : '', 'aria-pressed': p.id === selected ? 'true' : 'false', onclick: () => pickPerson(p.id),
    }, p.name)));
    const on = switcher.querySelector('.on');
    if (on) switcher.scrollLeft = on.offsetLeft - (switcher.clientWidth - on.offsetWidth) / 2;
    editBtn.textContent = editing ? 'Fertig' : 'Bearbeiten';
    editBtn.setAttribute('aria-pressed', editing ? 'true' : 'false');
  }

  function setEditing(on) {
    if (preview.busy()) return;
    editing = on;
    previewOpen = false;
    editor.reset();
    renderPersons();
    place();
  }

  // ---- Programs

  function row(id, name, meta, path) {
    const shape = svgEl('svg', { viewBox: `0 0 ${SHAPE_W} ${SHAPE_H}`, preserveAspectRatio: 'none', class: 'program-shape', 'aria-hidden': 'true' });
    shape.append(svgEl('path', { d: path }));
    const node = el('button', { type: 'button', class: 'program-pick', onclick: () => pickProgram(id) },
      shape, el('span', { class: 'choice-name' }, name), el('span', { class: 'choice-meta' }, meta));
    return { id, node };
  }

  function renderPrograms() {
    const max = sharedMax(programs);
    rows = [row(null, 'Frei fahren', 'ohne Programm', freeShape(SHAPE_W, SHAPE_H)),
      ...programs.map((p) => row(p.id, p.name,
        p.route ? `${km(p.route.stats.length_m)} km` : mmss(summary(p).totalSecs),
        p.route ? '' : programShape(p, SHAPE_W, SHAPE_H, max)))];
    list.replaceChildren(...rows.map((r) => r.node));
    renderChoice();
  }

  /** The height profiles come later; their place in the row is kept free. */
  async function loadShapes() {
    const shapes = await api('/api/programs/shapes').catch(() => ({}));
    for (const r of rows) if (shapes[r.id]) r.node.querySelector('path').setAttribute('d', heightShape(shapes[r.id], SHAPE_W, SHAPE_H));
  }

  function renderChoice() {
    for (const r of rows) {
      r.node.disabled = selected == null;
      r.node.classList.toggle('selected', r.id === choice);
      r.node.setAttribute('aria-pressed', r.id === choice ? 'true' : 'false');
    }
  }

  function pickProgram(id) {
    if (selected == null || preview.busy()) return;
    choice = id;
    renderChoice();
    if (editing) { editing = false; editor.reset(); renderPersons(); }
    previewOpen = true;
    place();
  }

  function ridesOfSelected() {
    if (!rides || rides.person !== selected) {
      rides = { person: selected, list: api(`/api/rides?person_id=${encodeURIComponent(selected)}`).catch(() => null) };
    }
    return rides.list;
  }

  /** Chooses what the rider rode last, unless something was tapped meanwhile. */
  async function preselect() {
    place();
    if (selected == null || choice !== undefined) return;
    const who = selected;
    const done = await ridesOfSelected();
    if (gone || who !== selected || choice !== undefined) return;
    choice = lastChoice(done, programs);
    renderChoice();
    // Only where the list scrolls by itself: elsewhere the whole page would jump and take the riders out of view.
    if (wide.matches) rows.find((r) => r.id === choice)?.node.scrollIntoView({ block: 'nearest' });
    place();
  }

  // ---- Preview and riders: beside the list or in a sheet

  function showPreview() {
    const person = persons.find((p) => p.id === selected);
    if (!person) { preview.clear('Zuerst wählen, wer fährt.'); return; }
    if (choice === undefined) { preview.clear(); return; }
    preview.show({ program: programs.find((p) => p.id === choice) ?? null, person, rides: ridesOfSelected() });
  }

  function place() {
    if (gone || !loaded) return;
    const nobody = persons.length === 0;
    const inSheet = wide.matches || nobody ? null : editing ? 'editor' : previewOpen ? 'preview' : null;
    if (sheet && sheet.kind !== inSheet) {
      const old = sheet;
      sheet = null;
      old.close();
    }
    if (!nobody) inline.replaceChildren();
    if (wide.matches) {
      previewOpen = false;
      const node = nobody || editing ? editor.node : preview.node;
      if (aside.firstChild !== node) aside.replaceChildren(node);
    } else if (nobody) {
      inline.replaceChildren(editor.node);
    } else if (inSheet && !sheet) {
      open(inSheet);
    }
    if (inSheet === 'preview' || (wide.matches && !nobody && !editing)) showPreview();
  }

  function open(kind) {
    const isEditor = kind === 'editor';
    const mine = { kind };
    sheet = mine;
    mine.close = openSheet({
      label: isEditor ? 'Fahrer bearbeiten' : 'Vorschau',
      content: isEditor ? editor.node : preview.node,
      // A profile being filled in is not lost by a tap beside it.
      canDismiss: () => (isEditor ? !editor.editing() : !preview.busy()),
      onClose: () => {
        if (sheet !== mine) return; // moved beside the list, or replaced
        sheet = null;
        if (isEditor) setEditing(false);
        else previewOpen = false;
      },
    }).close;
  }

  // ---- Data

  async function load() {
    try {
      let strapList;
      let personList;
      [personList, programs, strapList] = await Promise.all([
        api('/api/persons'), api('/api/programs'),
        // Without straps (or if the call fails) the profile just has no strap choice.
        api('/api/straps').catch(() => ({ straps: [] })),
      ]);
      if (gone) return;
      const first = persons.length === 0 && loaded;
      persons = personList;
      loaded = true;
      showError('');
      if (selected != null && !persons.some((p) => p.id === selected)) selectPerson(null);
      if (choice != null && !programs.some((p) => p.id === choice)) choice = undefined;
      // The first rider was just added: on with choosing a program.
      if (first && persons.length > 0) editing = false;
      editor.update(persons, strapList.straps);
      renderPersons();
      renderPrograms();
      loadShapes();
      preselect();
    } catch (e) {
      if (!gone) showError(e.message);
    }
  }

  const onView = (view) => { running.hidden = !view.ride; };
  const current = live.current();
  if (current) onView(current);
  const off = live.onLive(onView);
  wide.addEventListener('change', place);
  preview.clear();
  load();
  return () => {
    gone = true;
    off();
    wide.removeEventListener('change', place);
    preview.dispose();
    if (sheet) { const s = sheet; sheet = null; s.close(); }
  };
}
