import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEMES, DEFAULT_THEME, loadTheme, saveTheme, applyTheme } from './theme.js';

const css = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The variables of every background: shared ones, the dark set, then the block of the background itself. */
function readThemes() {
  const themes = Object.fromEntries(THEMES.map((t) => [t.id, {}]));
  for (const [, selectors, body] of css('themes.css').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const vars = Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
    for (const id of Object.keys(themes)) {
      const own = selectors.includes(`[data-theme="${id}"]`);
      if (own || selectors.split(',').some((s) => s.trim() === ':root')) Object.assign(themes[id], own ? vars : { ...vars, ...themes[id] });
    }
  }
  return themes;
}

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const SPEC = {
  schwarz: ['#000000', '#1A1D20', '#F2F6F4', '#A4ABB3', '#50575F'],
  anthrazit: ['#151719', '#24272A', '#F2F6F4', '#A9AFB6', '#565C63'],
  graphit: ['#25282C', '#34383E', '#F2F6F4', '#B2B8C0', '#5D646D'],
  steingrau: ['#35383C', '#404448', '#F2F6F4', '#C8CDD3', '#6F757D'],
  schiefer: ['#28313C', '#364150', '#F2F6F4', '#B7C2CF', '#627084'],
  tiefblau: ['#081120', '#142137', '#F2F6F4', '#9FB0C9', '#445878'],
  nachtblau: ['#131F3D', '#1F2E54', '#F2F6F4', '#A9B6D3', '#4D5F8C'],
  ozeanblau: ['#0B2850', '#163764', '#F2F6F4', '#A9BEDE', '#4B6CA2'],
  stahlblau: ['#26385A', '#304468', '#F2F6F4', '#BCC9DF', '#6078A3'],
  kobalt: ['#172A70', '#233784', '#F2F6F4', '#B9C5EC', '#5A6EBB'],
  hell: ['#EDF1F2', '#FFFFFF', '#12262C', '#4A6067', '#9DB0B5'],
};
const CURVES = { dark: ['#8CCBFF', '#FF9E8A', '#F1D580', '#9ADBB0'], hell: ['#0B62B0', '#C23A22', '#946200', '#1D7A45'] };

test('the backgrounds are black, greys and blues, and a light one; Nachtblau is the default', () => {
  const groups = Object.groupBy(THEMES, (t) => t.group);
  assert.deepEqual(Object.entries(groups).map(([g, list]) => [g, list.map((t) => t.name)]), [
    ['Schwarz und Grau', ['Schwarz', 'Anthrazit', 'Graphit', 'Steingrau', 'Schiefer']],
    ['Blau', ['Tiefblau', 'Nachtblau', 'Ozeanblau', 'Stahlblau', 'Kobalt']],
    ['Hell', ['Hell']],
  ]);
  assert.deepEqual(THEMES.map((t) => t.id), Object.keys(SPEC));
  assert.equal(DEFAULT_THEME, 'nachtblau');
  assert.deepEqual(THEMES.filter((t) => t.note === 'Standard').map((t) => t.id), [DEFAULT_THEME]);
});

test('every background has the colours of the spec', () => {
  for (const [id, vars] of Object.entries(readThemes())) {
    assert.deepEqual(['--bg', '--tile', '--text', '--muted', '--line'].map((v) => vars[v]?.toUpperCase()), SPEC[id], id);
    assert.deepEqual(['--target', '--pulse', '--cadence', '--elevation'].map((v) => vars[v]?.toUpperCase()), CURVES[id === 'hell' ? 'hell' : 'dark'], id);
  }
});

test('every background sets all colours itself, none is left over from the default', () => {
  const blocks = [...css('themes.css').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({
    sel, names: [...body.matchAll(/(--[\w-]+):/g)].map((m) => m[1]),
  }));
  const dark = blocks.find((b) => b.sel.includes(`[data-theme="${DEFAULT_THEME}"]`)).names;
  const shared = blocks.find((b) => b.sel.trim() === ':root').names;
  for (const { id } of THEMES) {
    const own = blocks.find((b) => b.sel.includes(`[data-theme="${id}"]`))?.names ?? [];
    // The light one also replaces what the dark ones share.
    const needed = id === 'hell' ? [...dark, ...shared] : dark;
    assert.deepEqual(needed.filter((n) => !own.includes(n)), [], id);
  }
});

test('texts and curves reach 4.5:1 on every background', () => {
  const pairs = [];
  for (const fg of ['text', 'muted', 'target', 'target-2', 'pulse', 'cadence', 'elevation', 'ok', 'danger-text', 'cmp-a', 'cmp-b',
    'level-0-text', 'level-1-text', 'level-2-text', 'level-3-text', 'level-4-text']) pairs.push([fg, 'bg'], [fg, 'tile']);
  for (const fg of ['text', 'muted', 'target']) pairs.push([fg, 'tile-2'], [fg, 'sel']);
  pairs.push(['on-accent', 'target'], ['on-pulse', 'pulse'], ['on-ok', 'ok'], ['on-fill', 'go'], ['on-fill', 'danger'], ['danger-text', 'danger-bg'], ['bg', 'text']);
  for (const [id, vars] of Object.entries(readThemes())) {
    for (const [fg, bg] of pairs) {
      const c = contrast(vars[`--${fg}`], vars[`--${bg}`]);
      assert.ok(c >= 4.5, `${id}: --${fg} on --${bg} has ${c.toFixed(2)}:1`);
    }
  }
});

test('without a data-theme attribute, or with an unknown one, the page is Nachtblau', () => {
  const root = [...css('themes.css').matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, , body]) => body.includes('--bg: #131F3D'));
  assert.ok(root[1].split(',').some((s) => s.trim() === ':root'));
});

test('loadTheme returns the stored background and falls back to the default', () => {
  assert.equal(loadTheme({ getItem: () => 'hell' }), 'hell');
  assert.equal(loadTheme({ getItem: () => null }), 'nachtblau');
  for (const gone of ['petrol', 'tanne', 'pflaume', 'lila']) assert.equal(loadTheme({ getItem: () => gone }), 'nachtblau');
  assert.equal(loadTheme({ getItem: () => { throw new Error('blocked'); } }), 'nachtblau');
  assert.equal(loadTheme(undefined), 'nachtblau');
});

test('saveTheme stores the id and never throws', () => {
  const stored = {};
  saveTheme('kobalt', { setItem: (k, v) => { stored[k] = v; } });
  assert.deepEqual(stored, { 'kettler.background': 'kobalt' });
  saveTheme('kobalt', { setItem: () => { throw new Error('full'); } });
  saveTheme('kobalt', undefined);
});

test('applyTheme sets the attribute and the colour of the browser bar', () => {
  const meta = {};
  const doc = {
    documentElement: { dataset: {} },
    querySelector: (s) => (s === 'meta[name="theme-color"]' ? { setAttribute: (k, v) => { meta[k] = v; } } : null),
    defaultView: { getComputedStyle: () => ({ getPropertyValue: (v) => (v === '--bg' ? ' #172A70 ' : '') }) },
  };
  applyTheme('kobalt', doc);
  assert.equal(doc.documentElement.dataset.theme, 'kobalt');
  assert.equal(meta.content, '#172A70');
});

test('the page and the installed app start in the default background', () => {
  const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  const bg = SPEC[DEFAULT_THEME][0];
  assert.match(read('index.html'), new RegExp(`name="theme-color" content="${bg}"`));
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.deepEqual([manifest.background_color, manifest.theme_color], [bg, bg]);
});

test('the light background keeps the white iOS clock readable', () => {
  // black-translucent: iOS draws clock and battery in white over the page.
  const vars = readThemes();
  assert.ok(contrast('#FFFFFF', vars.hell['--status-strip']) >= 4.5);
  assert.match(css('style.css'), /body::before\s*\{[^}]*safe-area-inset-top[^}]*var\(--status-strip\)/);
});

test('style.css names no fixed colours besides shadows, the dialog shade and the maps', () => {
  const found = [];
  for (const [, selector, body] of css('style.css').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/\.(mv|m3)-/.test(selector)) continue;
    for (const [decl] of body.matchAll(/[\w-]+:[^;]*(#[0-9a-f]{3,8}\b|rgba?\()[^;]*/gi)) {
      if (/^box-shadow:/.test(decl) || /\.dialog-backdrop/.test(selector)) continue;
      found.push(`${selector.trim()} { ${decl} }`);
    }
  }
  assert.deepEqual(found, []);
});
