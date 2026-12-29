// Service page, tab "Darstellung": the background of this device, applied at once, with a picture of the training
// screen in the chosen colours.

import { el } from '../lib/dom.js';
import { svgEl } from '../lib/chart-dom.js';
import { THEMES, loadTheme, saveTheme, applyTheme } from '../lib/theme.js';

export function themeTab() {
  // Kept here too: with storage blocked the choice still holds until the page is loaded again.
  let current = document.documentElement.dataset.theme || loadTheme();
  if (!THEMES.some((t) => t.id === current)) current = loadTheme();

  const buttons = THEMES.map((t) => el('button', { type: 'button', class: 'choice theme-choice', onclick: () => pick(t.id) },
    // The swatch carries the theme itself, so it shows that background's own colours.
    el('span', { class: 'theme-swatch', 'data-theme': t.id, 'aria-hidden': 'true' }),
    el('span', { class: 'choice-name' }, t.name, ...(t.note ? [el('small', {}, t.note)] : []))));
  const groups = [...new Set(THEMES.map((t) => t.group))].map((group) => el('div', { class: 'theme-group', role: 'group', 'aria-label': group },
    el('h3', {}, group),
    el('div', { class: 'theme-list' }, ...buttons.filter((_, i) => THEMES[i].group === group))));
  const panel = el('section', { class: 'theme-tab', role: 'tabpanel' },
    el('div', { class: 'theme-pick' },
      el('h2', {}, 'Hintergrund'),
      ...groups),
    el('div', { class: 'theme-show' },
      el('h2', {}, 'So sieht deine Fahrt aus'),
      ridePicture(),
      el('p', { class: 'muted' }, 'Gilt nur für dieses Gerät. Die Farben für Puls, Trittfrequenz und Höhe passen sich an, damit alles lesbar bleibt.')));

  function render() {
    buttons.forEach((b, i) => {
      const on = THEMES[i].id === current;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function pick(id) {
    current = id;
    applyTheme(id);
    saveTheme(id);
    render();
  }

  render();
  return { panel, start() {}, stop() {} };
}

/** The training screen with sample values, drawn from the colour variables, so it follows every change by itself. */
function ridePicture() {
  const node = svgEl('svg', { viewBox: '0 0 590 410', class: 'theme-ride', 'aria-hidden': 'true' });
  const add = (tag, attrs, text) => {
    const n = svgEl(tag, attrs);
    if (text != null) n.textContent = text;
    node.append(n);
  };
  const label = (x, y, text, cls = 'tp-label', anchor = 'start') => add('text', { x, y, class: cls, 'text-anchor': anchor }, text);
  const pill = (x, y, w, h, cls) => add('rect', { x, y, width: w, height: h, rx: h / 2, class: cls });

  label(16, 26, 'Pyramide', 'tp-strong');
  label(90, 26, '12:01 / 24:00', 'tp-strong');
  pill(330, 10, 214, 24, 'tp-surface');
  pill(330, 10, 58, 24, 'tp-on');
  label(359, 26, 'Cockpit', 'tp-on-text', 'middle');
  ['Verlauf', 'Profil', 'Gitter'].forEach((t, i) => label(414 + i * 51, 26, t, 'tp-label', 'middle'));

  const steps = [[16, 104], [122, 96], [168, 86], [214, 76], [260, 66], [307, 76], [353, 86], [400, 96], [446, 114]];
  const top = steps.map(([x, y], i) => `L${x},${y} H${steps[i + 1]?.[0] ?? 574}`).join(' ').slice(1);
  for (const y of [66, 96, 126]) add('line', { x1: 16, x2: 574, y1: y, y2: y, class: 'tp-grid' });
  add('path', { d: `M${top} V140 H16 Z`, class: 'tp-area' });
  add('path', { d: `M${top}`, class: 'tp-target' });
  add('path', { d: 'M16,106 L60,102 122,97 168,87 214,77 262,67 294,66', class: 'tp-curve tp-watts' });
  add('path', { d: 'M16,112 C80,96 130,98 180,92 S260,82 294,80', class: 'tp-curve tp-pulse' });
  add('path', { d: 'M16,92 Q36,89 56,92 T96,92 T136,92 T176,92 T216,92 T256,92 T294,92', class: 'tp-curve tp-cadence' });
  add('path', { d: 'M16,160 C120,160 200,157 294,152', class: 'tp-curve tp-elevation' });
  add('path', { d: 'M294,152 C360,148 420,146 574,146', class: 'tp-curve tp-elevation tp-planned' });
  add('line', { x1: 294, x2: 294, y1: 48, y2: 162, class: 'tp-now' });

  [['U/min', '87', ''], ['Puls', '133', ' tp-hr'], ['km/h', '30,4', ''], ['kJ', '81', '']].forEach(([name, value, cls], i) => {
    const y = 192 + i * 53;
    if (i) add('line', { x1: 16, x2: 150, y1: y - 13, y2: y - 13, class: 'tp-grid' });
    label(16, y, name);
    label(16, y + 28, value, `tp-value${cls}`);
  });

  add('circle', { cx: 294, cy: 289, r: 100, class: 'tp-ring-bg' });
  add('circle', { cx: 294, cy: 289, r: 100, class: 'tp-ring', 'stroke-dasharray': '314 629', transform: 'rotate(-90 294 289)' });
  label(294, 306, '168', 'tp-big', 'middle');
  label(294, 332, 'Ziel 170 W', 'tp-goal', 'middle');
  label(294, 352, 'Stufe 5 · 00:59', 'tp-label', 'middle');

  add('path', { d: 'M438,240 V203 a16,16 0 0 1 16,-16 H558 a16,16 0 0 1 16,16 V240 Z', class: 'tp-surface' });
  add('rect', { x: 438, y: 242, width: 136, height: 32, class: 'tp-surface' });
  add('path', { d: 'M438,276 V313 a16,16 0 0 0 16,16 H558 a16,16 0 0 0 16,-16 V276 Z', class: 'tp-surface' });
  add('path', { d: 'M496,214 H516 M506,204 V224 M496,302 H516', class: 'tp-sign' });
  label(506, 263, 'Pause', 'tp-strong', 'middle');
  pill(439, 338, 134, 26, 'tp-line');
  label(506, 356, 'Beenden', 'tp-strong', 'middle');
  pill(439, 370, 134, 26, 'tp-line tp-line-hr');
  label(506, 388, 'Erholung messen', 'tp-label tp-hr', 'middle');
  return node;
}
