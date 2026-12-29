// Layout stress test: every screen of the app with the largest realistic values, on an iPad 10 and an iPhone 15,
// portrait and landscape. The server runs against the simulator; the browser rewrites what the server sends
// (live view, ride lists, programs, persons) to extremes, then a check in the page looks for text that overlaps,
// sticks out of its tile or makes the page scroll sideways. Screenshots of every state go to `stress-out/`.
//
// Usage: node stress.mjs [--only=<substring of the state name>] [--device=<format>] [--theme=<background id>]
//                        [--no-fonts] [--web=<folder>] [--bin=<path to kettler>]
// Runs for different formats and backgrounds can go in parallel: each has its own database and output folder.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { webkit } from 'playwright';
import { findProblems } from './lib/layout-check.mjs';
import { EXTREMES, MANY } from './lib/extremes.mjs';
import { DEVICES, arg, findBinary, get, here, install, post, selectView, setLive as setLiveSource, startServer, syntheticGpx } from './lib/harness.mjs';

const only = arg('only');
const device = arg('device');
const theme = arg('theme');
const web = arg('web');
const blockFonts = process.argv.includes('--no-fonts');
const suffix = [device, theme, blockFonts && 'no-fonts', web && 'web'].filter(Boolean).map((s) => `-${s}`).join('');
const out = join(here, 'stress-out', `run${suffix}`);

let server = null;
let browser = null;

async function cleanup() {
  await browser?.close().catch(() => {});
  browser = null;
  await server?.stop();
  server = null;
}

process.on('SIGINT', async () => {
  await cleanup();
  process.exit(130);
});

const setLive = (page, name) => setLiveSource(page, EXTREMES.live[name]);

async function settle(page, ms = 500) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(ms);
}

const report = [];
async function check(page, state, device, selector, fullPage = false) {
  await settle(page);
  const problems = await page.evaluate(findProblems, selector);
  const file = `${state}__${device}.png`.replace(/[^\w.-]+/g, '_');
  await page.screenshot({ path: join(out, file), fullPage });
  report.push({ state, device, problems, file });
  console.log(`${problems.length ? 'PROBLEM' : 'ok     '} ${device.padEnd(12)} ${state}${problems.length ? `  (${problems.length})` : ''}`);
  for (const p of problems) console.log(`          ${p}`);
}

async function main() {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  server = await startServer(findBinary(), `stress${suffix}`);
  const { base } = server;

  const bob = (await get(base, '/api/persons')).find((p) => p.name === 'Bob');
  const programs = await get(base, '/api/programs');
  const route = programs.find((p) => p.route);
  const pyramid = programs.find((p) => p.name === 'Pyramide');
  const routeRide = (await get(base, `/api/rides?person_id=${bob.id}`)).find((r) => r.finished && r.program_name === route.name);
  const planRide = (await get(base, `/api/rides?person_id=${bob.id}`)).find((r) => r.finished && r.program_name === 'Pyramide');

  browser = await webkit.launch();
  for (const dev of DEVICES.filter((d) => !device || d.name === device)) {
    const { name, ...options } = dev;
    const context = await browser.newContext(options);
    await install(context, { rewrites: EXTREMES.rewrites, web, theme, blockFonts });
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log(`  page error: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') console.log(`  console error: ${m.text()}`); });
    const run = (state) => !only || state.includes(only) || only.startsWith(state);

    // ---- Ride screen: a route ride and a program ride, each in every view -------------------------------
    for (const [kind, programId, views] of [
      ['strecke', route.id, ['cockpit', 'big', 'profile', 'grid', 'map']],
      ['programm', pyramid.id, ['cockpit', 'big', 'profile', 'grid']],
    ]) {
      if (!run(`fahrt-${kind}`)) continue;
      await page.goto(`${base}/#/riders`);
      await post(base, '/api/rides', { person_id: bob.id, program_id: programId });
      await setLive(page, kind);
      await page.goto(`${base}/#/ride`);
      await page.locator('.ride').first().waitFor();
      for (const view of views) {
        await selectView(page, view);
        for (const variant of ['normal', ...(EXTREMES.variants[kind] ?? [])]) {
          if (variant !== 'normal') await setLive(page, `${kind}:${variant}`);
          else await setLive(page, kind);
          await check(page, `fahrt-${kind}-${view}-${variant}`, name, '.ride');
        }
        await setLive(page, kind);
      }
      // Stop; the summary with the largest values.
      await selectView(page, 'cockpit');
      await page.evaluate(() => { window.__live = null; });
      await page.locator('.ride .btn.stop').click();
      await page.locator('.dialog .btn.danger').click();
      await page.getByRole('heading', { name: 'Fahrt beendet' }).waitFor();
      await page.locator('.summary-grid').waitFor();
      await check(page, `zusammenfassung-${kind}`, name, 'body', true);
      await page.goto(`${base}/#/riders`);
    }

    // ---- The other screens, with long names and the largest figures --------------------------------------
    if (run('seite')) {
      const go = async (hash, ready) => {
        // A fresh load: the new-route editor with a chosen file asks before it lets go.
        await page.goto('about:blank');
        await page.goto(`${base}/${hash}`);
        if (ready) await ready();
        await page.waitForTimeout(300);
      };
      const rides = await get(base, `/api/rides?person_id=${bob.id}`);
      const pyramids = rides.filter((r) => r.finished && r.program_name === 'Pyramide');
      await page.goto(`${base}/#/riders`);
      await page.locator('.page').first().waitFor();
      await check(page, 'seite-fahrer', name, 'body', true);
      await page.locator('button', { hasText: 'Maximilian' }).first().click();
      await page.getByRole('button', { name: /Pyramide/ }).waitFor();
      await check(page, 'seite-programmwahl', name, 'body', true);
      await page.getByRole('button', { name: /Pyramide/ }).click();
      await page.getByText('Training starten').waitFor();
      await page.waitForTimeout(800);
      await check(page, 'seite-startdialog-programm', name, 'body', true);
      await page.keyboard.press('Escape');
      await go('#/riders');
      await page.locator('button', { hasText: 'Maximilian' }).first().click();
      await page.getByRole('button', { name: /Demo-Pass/ }).click();
      await page.getByText('Training starten').waitFor();
      await page.waitForTimeout(1200);
      await check(page, 'seite-startdialog-strecke', name, 'body', true);

      // Eight riders, 30 programs, one of them with 24 blocks; not in versions before 1.10.
      if (!web) {
        const many = [['**/api/persons', MANY.persons], ['**/api/programs', MANY.programs], [`**/api/programs/${pyramid.id}?*`, MANY.detail]];
        for (const [url, change] of many) await page.route(url, async (r) => r.fulfill({ json: change(await (await r.fetch()).json()) }));
        await go('#/riders');
        await page.locator('.rider-switch button').last().click();
        await page.waitForTimeout(500);
        await check(page, 'seite-viele-fahrer', name, 'body', true);
        await page.locator('.rider-switch button').first().click();
        await page.getByRole('button', { name: /Pyramide/ }).first().click();
        await page.locator('.start-blocks li').first().waitFor();
        await page.waitForTimeout(500);
        await check(page, 'seite-viele-vorschau', name, 'body', true);
        await go('#/riders');
        await page.getByRole('button', { name: 'Bearbeiten' }).click();
        await check(page, 'seite-viele-bearbeiten', name, 'body', true);
        for (const [url] of many) await page.unroute(url);
      }

      await go('#/programs');
      await page.locator('.page').first().waitFor();
      await check(page, 'seite-programme', name, 'body', true);
      if (!web) {
        await page.locator('.program-row', { hasText: 'Pyramide' }).getByRole('button', { name: 'Fahren' }).click();
        await page.locator('.start-blocks li').first().waitFor();
        await page.waitForTimeout(500);
        await check(page, 'seite-programme-fahren', name, 'body', true);
      }
      await go(`#/programs/${pyramid.id}`, () => page.getByRole('heading', { name: 'Block 1' }).waitFor());
      await check(page, 'seite-editor-watt', name, 'body', true);
      await go(`#/programs/${route.id}`, () => page.locator('.route-editor-preview').waitFor());
      await page.waitForTimeout(800);
      await check(page, 'seite-editor-strecke', name, 'body', true);
      await go('#/programs/new');
      await page.getByRole('button', { name: /^Strecke/ }).click();
      await page.locator('input[type=file]').setInputFiles({ name: 'Timmelsjoch-Nordrampe-Gesamtstrecke-bis-zur-Passhoehe.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(syntheticGpx()) });
      await page.waitForTimeout(500);
      await check(page, 'seite-editor-neu-strecke', name, 'body', true);

      await go('#/history');
      await page.locator('.page').first().waitFor();
      await page.waitForTimeout(500);
      await check(page, 'seite-verlauf', name, 'body', true);
      await go(`#/history/${routeRide.id}`, () => page.locator('.page').first().waitFor());
      await page.waitForTimeout(1000);
      await check(page, 'seite-fahrt-strecke', name, 'body', true);
      await go(`#/history/${planRide.id}`, () => page.locator('.page').first().waitFor());
      await page.waitForTimeout(1000);
      await check(page, 'seite-fahrt-programm', name, 'body', true);
      console.log(`  compare ${pyramids[0].id} ${pyramids[pyramids.length - 1].id} of ${pyramids.length}`);
      await go(`#/history/compare/${pyramids[0].id}/${pyramids[pyramids.length - 1].id}`, () => page.locator('.compare-table').waitFor({ timeout: 8000 }).catch(async () => { console.log(await page.locator('body').innerText()); }));
      await check(page, 'seite-vergleich', name, 'body', true);
      await go('#/stats');
      await page.locator('.page').first().waitFor();
      for (const unit of ['Tag', 'Woche', 'Monat']) {
        await page.getByRole('button', { name: unit, exact: true }).click().catch(() => {});
        await check(page, `seite-statistik-${unit.toLowerCase()}`, name, 'body', true);
      }
      await go('#/service');
      for (const tab of ['Zustand', 'Live', 'Brustgurt', 'Funktionstest', 'Backup', 'Darstellung']) {
        const button = page.getByRole('tab', { name: tab });
        if (!(await button.count())) continue; // an older user interface (--web)
        await button.click();
        await check(page, `seite-service-${tab.toLowerCase()}`, name, 'body', true);
      }
    }
    await context.close();
  }

  const bad = report.filter((r) => r.problems.length);
  console.log(`\n${report.length} states, ${bad.length} with problems`);
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 1));
}

try {
  await main();
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await cleanup();
}
