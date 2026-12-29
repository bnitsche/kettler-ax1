// Inventory of the user interface: writes down every button, link, field and text of every screen, shown or hidden,
// and compares two such lists. A redesign must not lose a function, rename it or shrink a button of the training
// screen; this finds out. Digits are written as "#", so running values do not differ.
//
// Usage: node inventory.mjs --out=<file.json> [--web=<folder of another version>] [--theme=<background id>] [--bin=<path>]
//        node inventory.mjs --compare=<old.json>,<new.json>
// The old user interface comes from git: git archive v1.8.7 web | tar -x -C <folder>, then --web=<folder>/web.

import { readFileSync, writeFileSync } from 'node:fs';
import { webkit } from 'playwright';
import { EXTREMES } from './lib/extremes.mjs';
import { DEVICES, arg, findBinary, get, install, post, selectView, setLive, startServer, syntheticGpx } from './lib/harness.mjs';

/** Runs in the page: all controls and texts with their number, whether they show, and the smallest text size. */
function collect() {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim().replace(/\d+/g, '#');
  const shown = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    for (let n = e; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    }
    return true;
  };
  const items = {};
  const add = (key, visible, size) => {
    const it = items[key] ??= { all: 0, visible: 0, size: null };
    it.all++;
    if (!visible) return;
    it.visible++;
    if (size != null) it.size = it.size == null ? size : Math.min(it.size, size);
  };
  for (const e of document.querySelectorAll('button, a, input, select, summary, [role=tab]')) {
    const name = norm(e.getAttribute('aria-label') || e.textContent || e.closest('label')?.textContent || e.placeholder);
    add(`${e.tagName.toLowerCase()}${e.type && e.tagName === 'INPUT' ? `:${e.type}` : ''} "${name}"${e.disabled ? ' (gesperrt)' : ''}`, shown(e));
  }
  for (const e of document.querySelectorAll('[title]')) add(`title "${norm(e.title)}"`, shown(e));
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = norm(n.textContent);
    const p = n.parentElement;
    if (!t || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(p.tagName)) continue;
    // SVG text scales with the picture: its size on screen is what counts.
    const scale = p.closest('svg') && p.getScreenCTM ? p.getScreenCTM().a : 1;
    add(`text "${t}"`, shown(p), Math.round(parseFloat(getComputedStyle(p).fontSize) * scale * 10) / 10);
  }
  const buttons = {};
  for (const e of document.querySelectorAll('.ride button, .ride a')) {
    if (!shown(e) || e.closest('.dialog-backdrop')) continue;
    const r = e.getBoundingClientRect();
    buttons[norm(e.getAttribute('aria-label') || e.textContent)] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 };
  }
  // Curves have no control and no text, so their room is measured on its own.
  const curves = document.querySelector('.ride .chart-body');
  const areas = curves && shown(curves) ? { Kurven: Math.round(curves.getBoundingClientRect().height * 10) / 10 } : {};
  return { items, buttons, areas };
}

// Independent parts, each with a server of its own, so they run side by side. The pages reflow only by width, so the
// two formats people use suffice; the training screen is measured in all four.
const PARTS = { seiten: ['ipad-quer', 'iphone-hoch'], verlauf: ['ipad-quer', 'iphone-hoch'], service: ['ipad-quer', 'iphone-hoch'], programm: DEVICES.map((d) => d.name), strecke: DEVICES.map((d) => d.name) };
const AT_ONCE = 6;

async function record(dev, part, options) {
  const { name, ...format } = dev;
  const server = await startServer(findBinary(), `inventory-${name}-${part}-${process.pid}`);
  const { base } = server;
  const browser = await webkit.launch();
  const states = {};
  try {
    const context = await browser.newContext(format);
    await install(context, options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => { if (!/Fetch API|Load failed|network/i.test(e.message)) console.log(`  page error: ${e.message}`); });
    // No map tiles: the result must not depend on the internet.
    await context.route((url) => url.hostname !== '127.0.0.1' && url.protocol !== 'about:', (r) => r.abort());
    const note = async (state, wait = 500) => {
      await page.waitForTimeout(wait);
      states[state] = await page.evaluate(collect);
    };
    // A fresh load each time: leaving a page with unsaved input would ask first.
    const open = async (hash, ready) => {
      await page.goto('about:blank');
      await page.goto(`${base}/${hash}`);
      await (ready ? ready() : page.locator('.page').first().waitFor());
    };
    const button = (text, exact = true) => page.getByRole('button', { name: text, exact });
    const pickBob = async () => {
      await open('#/riders');
      await button('Bob').click();
    };

    const persons = await get(base, '/api/persons');
    const bob = persons.find((p) => p.name === 'Bob');
    const programs = await get(base, '/api/programs');
    const pyramid = programs.find((p) => p.name === 'Pyramide');
    const route = programs.find((p) => p.route);
    const rides = (await get(base, `/api/rides?person_id=${bob.id}`)).filter((r) => r.finished);
    const pyramids = rides.filter((r) => r.program_name === 'Pyramide');
    const routeRide = rides.find((r) => r.program_name === route.name);
    if (!(await get(base, '/api/straps')).straps.length) {
      const found = await post(base, '/api/straps/scan');
      await post(base, '/api/straps', { address: found[0].address, name: 'Gurt Bob' });
    }

    if (part === 'seiten') {
    // ---- Training selection, riders, start dialogs
    await open('#/riders');
    await note('training');
    await pickBob();
    await note('training-bob');
    await button('Bearbeiten').click();
    await note('training-bearbeiten');
    await button('Profil von Bob').click();
    await note('training-profil');
    await button('Abbrechen').click();
    await button('Bob löschen').click();
    await page.locator('.confirm-dialog').waitFor();
    await note('training-person-loeschen');
    for (const [state, re] of [['start-programm', /^Pyramide/], ['start-strecke', /^Demo-Pass/]]) {
      await pickBob();
      await page.getByRole('button', { name: re }).click();
      await page.getByText('Training starten').waitFor();
      await note(state, 1500);
    }

    // ---- Programs
    await open('#/programs');
    await note('programme');
    await open(`#/programs/${pyramid.id}`, () => page.getByRole('heading', { name: 'Block 1' }).waitFor());
    await note('editor-watt');
    await page.locator('.program-editor input[type=text]').first().fill('Entwurf');
    await note('editor-watt-entwurf');
    await open(`#/programs/${route.id}`, () => page.locator('.route-editor-preview').waitFor());
    await note('editor-strecke', 1200);
    await open('#/programs/new');
    await note('programm-art');
    await page.getByRole('button', { name: /^Wattprogramm|^Watt/ }).first().click();
    await note('editor-neu-watt');
    await open('#/programs/new');
    await page.getByRole('button', { name: /^Strecke/ }).click();
    await page.locator('input[type=file]').setInputFiles({ name: 'Pass.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(syntheticGpx()) });
    await note('editor-neu-strecke');

    }

    if (part === 'verlauf') {
    // ---- History, statistics
    await open('#/history');
    await note('verlauf', 800);
    await page.locator('.ride-row .check').nth(0).click();
    await page.locator('.ride-row .check').nth(1).click();
    await note('verlauf-gewaehlt');
    for (const [state, ride] of [['fahrt-detail-strecke', routeRide], ['fahrt-detail-programm', pyramids[0]]]) {
      await open(`#/history/${ride.id}`, () => button('Fahrt löschen').waitFor());
      await note(state, 1200);
      const box = await page.locator('.chart-body').first().boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await note(`${state}-fadenkreuz`);
    }
    await open(`#/history/compare/${pyramids[0].id}/${pyramids.at(-1).id}`, () => page.locator('.compare-table').waitFor());
    await note('vergleich', 1000);
    await open('#/stats');
    for (const unit of ['Tag', 'Woche', 'Monat']) {
      await button(unit).click();
      await note(`statistik-${unit}`, 700);
    }
    const metrics = page.locator('.stats-chart-head .seg button');
    for (let i = 0; i < await metrics.count(); i++) {
      await metrics.nth(i).click();
      await note(`statistik-wert-${i + 1}`);
    }
    await page.locator('.stats-bar').last().click();
    await note('statistik-balken');

    }

    if (part === 'service') {
    // ---- Service, with a stored function test and a running one
    await post(base, '/api/service/functest', { extras: false });
    await page.waitForTimeout(1500);
    await open('#/service');
    await page.getByRole('tab', { name: 'Funktionstest' }).click();
    await note('service-funktionstest-laeuft', 1200);
    await button('Abbrechen').click();
    await note('service-funktionstest-ergebnis', 2500);
    await open('#/service');
    for (const tab of ['Zustand', 'Live', 'Brustgurt', 'Funktionstest', 'Backup', 'Darstellung']) {
      const t = page.getByRole('tab', { name: tab });
      if (!(await t.count())) continue; // the older version has no "Darstellung"
      await t.click();
      await note(`service-${tab}`, 1500);
    }

    }

    // ---- Rides: every view, with frozen values; hints, keypad, strap measurement, locked and unlocked sound
    // Without a chest strap there is no "Erholung messen": the other buttons must not move or shrink because of it.
    const noStrap = (source) => `(m) => { m = (${source})(m); m.recovery_available = false; return m; }`;
    const live = {
      ...EXTREMES.live,
      'programm-ohne-gurt': noStrap(EXTREMES.live.programm),
      'strecke-ohne-gurt': noStrap(EXTREMES.live.strecke),
      messung: (m) => {
        m.keypad = true;
        m.recovery_available = true;
        m.strap_recovery = { state: 'measuring', remaining_secs: 42, pulse_start: 160, pulse: 120 };
        return m;
      },
    };
    for (const [kind, program, views] of [
      ['programm', pyramid, ['cockpit', 'big', 'profile', 'grid']],
      ['strecke', route, ['cockpit', 'big', 'profile', 'grid', 'map', 'map3d']],
    ].filter(([kind]) => kind === part)) {
      await open('#/riders');
      await post(base, '/api/rides', { person_id: bob.id, program_id: program.id });
      await page.goto('about:blank');
      await page.goto(`${base}/#/ride`);
      await page.locator('.ride').first().waitFor();
      await setLive(page, live[kind]);
      for (const view of views) {
        await selectView(page, view);
        for (const variant of ['', ...EXTREMES.variants[kind]]) {
          await setLive(page, live[variant ? `${kind}:${variant}` : kind]);
          await note(`fahrt-${kind}-${view}${variant && `-${variant}`}`, 250);
        }
      }
      await selectView(page, 'cockpit');
      await setLive(page, live[`${kind}-ohne-gurt`]);
      await note(`fahrt-${kind}-ohne-gurt`, 250);
      await setLive(page, live.messung);
      await note(`fahrt-${kind}-erholungsmessung`, 250);
      await setLive(page, live[`${kind}:pause`]);
      const box = await page.locator('.ride .chart-body').first().boundingBox();
      await page.mouse.move(box.x + 3, box.y + box.height / 2);
      await note(`fahrt-${kind}-fadenkreuz`, 250);
      await setLive(page, live[kind]);
      if (kind === 'programm') {
        for (const state of ['ton-1', 'ton-2', 'ton-3']) {
          await page.locator('.ride-sound').click();
          await note(`fahrt-${state}`, 300);
        }
      }
      await open('#/riders').catch(() => {}); // the app jumps back to the running ride
      await page.goto(`${base}/#/service`);
      await page.waitForTimeout(800);
      await page.goto('about:blank');
      await page.goto(`${base}/#/ride`);
      await page.locator('.ride').first().waitFor();
      await setLive(page, live[kind]);
      await page.waitForTimeout(300);
      await page.locator('.ride .btn.stop').click();
      await note(`fahrt-${kind}-beenden`);
      await page.evaluate(() => { window.__live = null; });
      await page.locator('.ride .dialog .btn.danger').click();
      await page.locator('.summary-grid').waitFor();
      await note(`zusammenfassung-${kind}`, 800);
    }
    return states;
  } finally {
    await browser.close().catch(() => {});
    await server.stop();
  }
}

function compare(oldFile, newFile) {
  const [a, b] = [oldFile, newFile].map((f) => JSON.parse(readFileSync(f)));
  const lost = [];
  const smaller = [];
  const lower = [];
  const text = [];
  const extra = new Map();
  for (const [device, states] of Object.entries(a)) {
    for (const [state, before] of Object.entries(states)) {
      const now = b[device]?.[state];
      const where = `${device} ${state}`;
      if (!now) { lost.push(`${where}: whole screen`); continue; }
      for (const [key, it] of Object.entries(before.items)) {
        const n = now.items[key] ?? { all: 0, visible: 0 };
        if (n.all < it.all) lost.push(`${where}: ${key} ${it.all} -> ${n.all}`);
        else if (n.visible < it.visible) lost.push(`${where}: ${key} shown ${it.visible} -> ${n.visible}`);
        if (it.size && n.size && n.size < it.size - 0.4) text.push(`${where}: ${key} ${it.size} -> ${n.size}px`);
      }
      for (const [key, n] of Object.entries(now.items)) {
        if (n.all > (before.items[key]?.all ?? 0)) extra.set(key, [...(extra.get(key) ?? []), where]);
      }
      for (const [key, r] of Object.entries(before.buttons)) {
        const n = now.buttons[key];
        if (n && (n.w < r.w - 0.5 || n.h < r.h - 0.5)) {
          const line = `${device} ${key}: ${r.w}x${r.h} -> ${n.w}x${n.h}`;
          if (!smaller.some((l) => l.startsWith(line))) smaller.push(`${line} (${state})`);
        }
      }
      for (const [key, h] of Object.entries(before.areas ?? {})) {
        const n = now.areas?.[key];
        if (n != null && n < h * 0.97) lower.push(`${where}: ${key} ${h} -> ${n}px`);
      }
    }
  }
  const print = (title, list) => {
    console.log(`\n${title}: ${list.length}`);
    for (const l of list.slice(0, 80)) console.log(`  ${l}`);
    if (list.length > 80) console.log(`  … ${list.length - 80} more`);
  };
  print('Missing or no longer shown', lost);
  print('Smaller buttons on the training screen', smaller);
  print('Lower curves on the training screen', lower);
  print('Smaller text (for a look)', text);
  print('Added', [...extra].map(([k, w]) => `${k} (${w.length}x, e.g. ${w[0]})`));
  return lost.length + smaller.length + lower.length;
}

const pair = arg('compare');
if (pair) {
  process.exitCode = compare(...pair.split(',')) ? 1 : 0;
} else {
  const options = { web: arg('web'), theme: arg('theme') };
  const only = arg('device');
  const jobs = Object.entries(PARTS).flatMap(([part, names]) => DEVICES
    .filter((d) => names.includes(d.name) && (!only || d.name === only)).map((d) => [d, part]));
  const result = {};
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const [d, part] = job;
      const states = await record(d, part, options);
      Object.assign(result[d.name] ??= {}, states);
      console.log(`${d.name} ${part}: ${Object.keys(states).length} states`);
    }
  }));
  writeFileSync(arg('out') ?? 'inventory.json', JSON.stringify(result, null, 1));
}
