// The riders with their profiles: add, change, delete. Shown in place of the preview on the training selection.

import { api } from '../lib/api.js';
import { el } from '../lib/dom.js';
import { personDeleteText } from '../lib/delete-text.js';
import { parseProfile } from '../lib/profile.js';
import { openConfirmDialog } from './confirm-dialog.js';

function field(label, hint, input) {
  return el('label', { class: 'profile-field' },
    el('span', { class: 'profile-label' }, label), input,
    ...(hint ? [el('small', { class: 'muted' }, hint)] : []));
}

/**
 * `reload()` loads the riders anew and calls `update`; `onAdded(id)` and `onDeleted(id)` run before it. `actions`:
 * buttons beside the heading. `editing()`: a profile form is open.
 */
export function createRiderEditor({ reload, onAdded, onDeleted, actions = [] }) {
  let persons = [];
  let straps = []; // registered chest straps, for the profile's choice
  let profiling = null; // person id whose row shows the profile form

  const error = el('p', { class: 'error', role: 'alert', hidden: true });
  const list = el('div', { class: 'choice-list' });
  const nameInput = el('input', { type: 'text', placeholder: 'Name', maxlength: '40', autocomplete: 'off', 'aria-label': 'Name der neuen Person' });
  const addForm = el('form', { class: 'add-person' }, nameInput, el('button', { type: 'submit', class: 'btn' }, 'Neue Person'));
  const node = el('div', { class: 'rider-editor' },
    el('div', { class: 'panel-head' }, el('h2', {}, 'Fahrer'), ...actions), error, list, addForm);

  function showError(msg) {
    error.textContent = msg || '';
    error.hidden = !msg;
    if (msg) error.scrollIntoView({ block: 'nearest' });
  }

  function render() {
    list.replaceChildren(...persons.map((p) => (p.id === profiling ? profileForm(p) : el('div', { class: 'choice-row' },
      el('span', { class: 'rider-name' }, p.name),
      el('button', { type: 'button', class: 'btn', 'aria-label': `Profil von ${p.name}`, onclick: () => openProfile(p.id) }, 'Profil'),
      el('button', { type: 'button', class: 'btn danger', 'aria-label': `${p.name} löschen`, onclick: () => askDelete(p) }, 'Löschen')))));
    if (persons.length === 0) list.append(el('p', { class: 'muted' }, 'Noch keine Person angelegt.'));
  }

  function openProfile(id) {
    showError('');
    profiling = id;
    render();
    const input = list.querySelector('.profile-name');
    input.focus();
    input.select();
  }

  function closeProfile() {
    profiling = null;
    showError('');
    render();
  }

  function profileForm(p) {
    const name = el('input', { type: 'text', class: 'profile-input profile-name', maxlength: '40', autocomplete: 'off', value: p.name });
    const weight = el('input', { type: 'text', class: 'profile-input', inputmode: 'decimal', autocomplete: 'off', value: String(p.weight_kg).replace('.', ',') });
    const flat = el('input', { type: 'text', class: 'profile-input', inputmode: 'numeric', autocomplete: 'off', value: String(p.flat_watts) });
    // Only offered once a strap is registered (service page, tab "Brustgurt").
    const strap = straps.length ? el('select', { class: 'profile-input' },
      el('option', { value: '' }, '– keiner –'),
      ...straps.map((s) => el('option', { value: String(s.id), selected: s.id === p.strap_id }, s.name))) : null;
    const save = el('button', { type: 'submit', class: 'btn' }, 'Speichern');
    const form = el('form', { class: 'profile-form', novalidate: true },
      field('Name', null, name),
      field('Gewicht (kg)', 'ohne Rad, 10 kg für das Rad rechnet der Server dazu', weight),
      field('Ebene (W)', 'Leistung, die für dich locker in der Ebene ist, z. B. 70 W ≈ 20 km/h', flat),
      ...(strap ? [field('Brustgurt', 'sein Puls zählt bei deinen Fahrten', strap)] : []),
      el('div', { class: 'profile-actions' }, save,
        el('button', { type: 'button', class: 'btn', onclick: closeProfile }, 'Abbrechen')));
    // Escape closes the form, not the sheet around it.
    form.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); closeProfile(); } });
    let sending = false;
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (sending) return;
      const r = parseProfile({ name: name.value, weight: weight.value, flat: flat.value, strap: strap ? strap.value : undefined }, p);
      if (!r.ok) { showError(r.error); return; }
      showError('');
      sending = true;
      save.disabled = true;
      try {
        await api(`/api/persons/${p.id}`, { method: 'PUT', body: r.body });
        if (profiling === p.id) profiling = null;
        await reload();
      } catch (e) {
        showError(e.message);
        if (e.status === 404) { if (profiling === p.id) profiling = null; reload(); }
      } finally {
        sending = false;
        save.disabled = false;
      }
    });
    return form;
  }

  async function askDelete(person) {
    showError('');
    let rides;
    try {
      ({ rides } = await api(`/api/persons/${person.id}/stats`));
    } catch (e) {
      showError(e.message);
      if (e.status === 404) reload();
      return;
    }
    openConfirmDialog({
      title: `${person.name} löschen`,
      text: personDeleteText(person.name, rides),
      confirmLabel: 'Löschen',
      onConfirm: async () => {
        try {
          await api(`/api/persons/${person.id}`, { method: 'DELETE' });
        } catch (e) {
          if (e.status === 404) reload();
          throw e;
        }
        onDeleted(person.id);
        await reload();
      },
    });
  }

  addForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const name = nameInput.value.trim();
    if (!name) { showError('Bitte einen Namen eingeben'); return; }
    showError('');
    try {
      const { id } = await api('/api/persons', { method: 'POST', body: { name } });
      nameInput.value = '';
      onAdded(id);
      await reload();
    } catch (e) {
      showError(e.message);
    }
  });

  render();
  return {
    node,
    editing: () => profiling != null,
    /** Shows these riders. */
    update(newPersons, newStraps) {
      persons = newPersons;
      straps = newStraps;
      render();
    },
    /** Closes an open profile form and drops messages. */
    reset() {
      closeProfile();
    },
  };
}
