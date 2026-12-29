// The background of this device. The colours themselves are in themes.css, one block per id; theme-boot.js sets the
// stored one before the first paint. Remembered in localStorage per device.

const KEY = 'kettler.background'; // also in theme-boot.js

export const THEMES = [
  { id: 'schwarz', name: 'Schwarz', group: 'Schwarz und Grau', note: 'für dunkle Räume' },
  { id: 'anthrazit', name: 'Anthrazit', group: 'Schwarz und Grau' },
  { id: 'graphit', name: 'Graphit', group: 'Schwarz und Grau' },
  { id: 'steingrau', name: 'Steingrau', group: 'Schwarz und Grau' },
  { id: 'schiefer', name: 'Schiefer', group: 'Schwarz und Grau' },
  { id: 'tiefblau', name: 'Tiefblau', group: 'Blau' },
  { id: 'nachtblau', name: 'Nachtblau', group: 'Blau', note: 'Standard' },
  { id: 'ozeanblau', name: 'Ozeanblau', group: 'Blau' },
  { id: 'stahlblau', name: 'Stahlblau', group: 'Blau' },
  { id: 'kobalt', name: 'Kobalt', group: 'Blau' },
  { id: 'hell', name: 'Hell', group: 'Hell', note: 'für Tageslicht' },
];
// The block that themes.css also gives to :root.
export const DEFAULT_THEME = 'nachtblau';

const defaultStorage = () => {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
};

export function loadTheme(storage = defaultStorage()) {
  try {
    const id = storage.getItem(KEY);
    return THEMES.some((t) => t.id === id) ? id : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function saveTheme(id, storage = defaultStorage()) {
  try {
    storage.setItem(KEY, id);
  } catch {
    // Private mode or storage disabled: the choice is only kept for this page.
  }
}

/** Shows the background on the whole page, including the browser's own bar. */
export function applyTheme(id, doc = document) {
  doc.documentElement.dataset.theme = id;
  const bg = doc.defaultView.getComputedStyle(doc.documentElement).getPropertyValue('--bg').trim();
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
}
