// "Fahren" on the page "Programme": the preview of the training selection in a window of its own.

import { api } from '../lib/api.js';
import { el } from '../lib/dom.js';
import { createStartPreview } from './start-preview.js';
import { openSheet } from './sheet.js';

/** Opens the window for `program` (an entry of the program list) and rider `personId`. */
export async function openStartDialog(program, personId) {
  const cancel = el('button', { type: 'button', class: 'btn', onclick: () => sheet.close() }, 'Abbrechen');
  const preview = createStartPreview({ actions: [cancel] });
  preview.clear();
  const sheet = openSheet({
    label: `Programm ${program.name}`, content: preview.node, center: true,
    canDismiss: () => !preview.busy(), onClose: preview.dispose,
  });
  // The program may be started even if the name of the rider cannot be loaded, as the server checks the id.
  const persons = await api('/api/persons').catch(() => []);
  const person = persons.find((p) => p.id === personId) ?? { id: personId, name: 'Fahrer' };
  preview.show({ program, person, rides: api(`/api/rides?person_id=${encodeURIComponent(personId)}`).catch(() => null) });
  preview.startButton.focus({ preventScroll: true });
}
