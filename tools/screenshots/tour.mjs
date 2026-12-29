// Takes a picture of every screen of the app for choosing README images and for a video script: demo database
// (Bob and Alice), simulated ergometer and strap, WebKit at iPad (1180 x 820) and iPhone (390 x 844) size.
// Bob first rides the program "Pyramide" for a while, then the route "Demo-Pass"; both rides run in real time.
// Usage: npm run tour [-- --plan=<seconds on the program>] [--route=<seconds on the route>]
// Pictures: docs/images/tour/NN-name[-iphone].png

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const images = join(root, 'docs', 'images', 'tour');
const bin = join(root, 'target', 'release', process.platform === 'win32' ? 'kettler.exe' : 'kettler');
const dbPath = 'demo/kettler.db';
const arg = (name, fallback) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback);
const planSecs = arg('plan', 240);
const routeSecs = arg('route', 300);

const IPAD = { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1, hasTouch: true };
const IPHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true };
const VIEW = { cockpit: 'Cockpit', big: 'Verlauf groß', profile: 'Profil', grid: 'Höhengitter', map: 'Karte' };

let server = null;
let browser = null;

async function cleanup() {
  await browser?.close().catch(() => {});
  browser = null;
  if (server && server.exitCode == null) {
    const exited = new Promise((done) => server.once('exit', done));
    server.kill();
    await exited;
  }
  server = null;
  rmSync(join(here, 'demo'), { recursive: true, force: true });
}

process.on('SIGINT', async () => {
  await cleanup();
  process.exit(130);
});

function run(cmd, args, cwd) {
  const result = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
}

function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

async function waitForServer(base) {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode != null) throw new Error('server exited at start');
    try {
      if ((await fetch(`${base}/api/version`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}

const get = async (base, path) => {
  const res = await fetch(`${base}${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
};

async function shot(page, name, { full = false, wait = 800 } = {}) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(wait);
  await page.screenshot({ path: join(images, `${name}.png`), fullPage: full });
  console.log(`  ${name}`);
}

/** A fresh load of `hash`: leaving a page with unsaved input would ask first. */
async function open(page, base, hash) {
  await page.goto('about:blank');
  await page.goto(`${base}/${hash}`);
}

async function view(page, key) {
  await page.locator(`.view-bar button[aria-label="${VIEW[key]}"]`).click();
  await page.waitForTimeout(500);
}

/** Ride progress in the chart head: seconds ("mm:ss / mm:ss") on a program, metres ("km / km") on a route. */
async function rideProgress(page, route) {
  const text = await page.locator('.chart-time').first().textContent();
  if (route) return Number.parseFloat(text.split('/')[0].replace(',', '.')) * 1000;
  const [mm, ss] = text.split('/')[0].trim().split(':').map(Number);
  return mm * 60 + ss;
}

/** The synthetic climb for the "new route" pictures: 14 km with bends and a steep stretch. */
function gpx() {
  const pts = [];
  for (let i = 0; i < 1400; i++) {
    const lat = 46.78 + i * 0.00009 + Math.sin(i / 55) * 0.004;
    const lon = 11.2 + Math.sin(i / 38) * 0.006 + i * 0.00003;
    const steep = i > 700 && i < 950 ? 1.9 : 0.6;
    const ele = 700 + (i < 700 ? i * 0.6 : 420 + (i - 700) * steep) + Math.sin(i / 30) * 4;
    pts.push(`<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>${ele.toFixed(1)}</ele></trkpt>`);
  }
  return `<?xml version="1.0"?><gpx version="1.1" creator="tour"><trk><name>Passstraße</name><trkseg>${pts.join('')}</trkseg></trk></gpx>`;
}

async function startRide(page, programRe) {
  await open(page, page.__base, '#/riders');
  await page.getByRole('button', { name: 'Bob', exact: true }).click();
  await page.getByRole('button', { name: programRe }).click();
  await page.getByText('Training starten').click();
  await page.waitForURL(/#\/ride$/);
}

async function stopRide(page) {
  await view(page, 'cockpit');
  await page.locator('.ride .btn.stop').click();
  await page.locator('.dialog .btn.danger').click();
  await page.getByRole('heading', { name: 'Fahrt beendet' }).waitFor();
  await page.locator('.summary-grid').waitFor();
}

async function main() {
  console.log('Building the server');
  run('cargo', ['build', '--release'], root);
  rmSync(images, { recursive: true, force: true });
  mkdirSync(images, { recursive: true });
  rmSync(join(here, 'demo'), { recursive: true, force: true });
  mkdirSync(join(here, 'demo'));
  run(bin, ['demo-data', '--db', dbPath], here);

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  server = spawn(bin, ['server', '--listen', `127.0.0.1:${port}`], {
    cwd: here,
    env: { ...process.env, KETTLER_DEVICE: 'sim://', KETTLER_BLUETOOTH: 'sim', KETTLER_DB: dbPath },
    stdio: 'ignore',
  });
  await waitForServer(base);

  const bob = (await get(base, '/api/persons')).find((p) => p.name === 'Bob');
  const programs = await get(base, '/api/programs');
  const pyramid = programs.find((p) => p.name === 'Pyramide');
  const route = programs.find((p) => p.route);
  const rides = await get(base, `/api/rides?person_id=${bob.id}`);
  const pyramids = rides.filter((r) => r.finished && r.program_name === 'Pyramide');
  const routeRide = rides.find((r) => r.finished && r.program_name === route.name);

  browser = await webkit.launch();
  const page = await (await browser.newContext(IPAD)).newPage();
  const phone = await (await browser.newContext(IPHONE)).newPage();
  page.__base = base;
  phone.__base = base;

  console.log('1 Choosing rider and program');
  await page.goto(`${base}/#/riders`);
  await page.getByRole('button', { name: 'Bob', exact: true }).click();
  await page.getByRole('button', { name: /^Pyramide/ }).waitFor();
  await shot(page, '01-fahrer-und-programm');
  await page.getByRole('button', { name: /^Pyramide/ }).click();
  await page.getByText('Training starten').waitFor();
  await page.getByText(/gefahren/).waitFor();
  await shot(page, '02-start-wattprogramm');
  await open(page, base, '#/riders');
  await page.getByRole('button', { name: 'Bob', exact: true }).click();
  await page.getByRole('button', { name: /^Demo-Pass/ }).click();
  await page.getByText('Training starten').waitFor();
  await page.waitForTimeout(1500);
  await shot(page, '03-start-strecke');
  await open(phone, base, '#/riders');
  await phone.getByRole('button', { name: 'Bob', exact: true }).click();
  await phone.getByRole('button', { name: /^Demo-Pass/ }).click();
  await phone.getByText('Training starten').waitFor();
  await phone.waitForTimeout(1500);
  await shot(phone, '03-start-strecke-iphone');

  console.log('2 Programs and the route editor');
  await open(page, base, '#/programs');
  await page.locator('.page').first().waitFor();
  await shot(page, '04-programmliste');
  await open(page, base, `#/programs/${pyramid.id}`);
  await page.getByRole('heading', { name: 'Block 1' }).waitFor();
  await shot(page, '05-editor-wattprogramm');
  await open(page, base, '#/programs/new');
  await page.getByRole('button', { name: /^Strecke/ }).click();
  await shot(page, '06-neues-programm-art');
  await page.locator('input[type=file]').setInputFiles({ name: 'Passstraße.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(gpx()) });
  await page.waitForTimeout(500);
  await shot(page, '07-neue-strecke-gpx');
  await open(page, base, `#/programs/${route.id}`);
  await page.locator('.route-editor-preview').waitFor({ state: 'visible' });
  await page.waitForTimeout(1200);
  await shot(page, '08-editor-strecke', { full: true });

  console.log('3 Ride on the program');
  await startRide(page, /^Pyramide/);
  await open(phone, base, '#/ride');
  await phone.locator('.chart-time').first().waitFor({ state: 'attached' });
  console.log(`  riding ${planSecs} s`);
  while ((await rideProgress(page, false)) < planSecs) await page.waitForTimeout(1000);
  for (const [i, key] of ['cockpit', 'big', 'profile', 'grid'].entries()) {
    await view(page, key);
    await view(phone, key);
    const name = { cockpit: 'cockpit', big: 'verlauf-gross', profile: 'profil', grid: 'gitter' }[key];
    await Promise.all([shot(page, `${10 + i}-fahrt-programm-${name}`), shot(phone, `${10 + i}-fahrt-programm-${name}-iphone`)]);
  }
  await stopRide(page);
  await shot(page, '14-zusammenfassung-programm');

  console.log('4 Ride on the route');
  await startRide(page, /^Demo-Pass/);
  await open(phone, base, '#/ride');
  await phone.locator('.chart-time').first().waitFor({ state: 'attached' });
  console.log(`  riding ${routeSecs} s`);
  await page.waitForTimeout(routeSecs * 1000);
  console.log(`  at ${Math.round(await rideProgress(page, true))} m`);
  for (const [i, key] of ['cockpit', 'big', 'profile', 'grid', 'map'].entries()) {
    await view(page, key);
    await view(phone, key);
    if (key === 'map') await page.waitForTimeout(4000);
    const name = { cockpit: 'cockpit', big: 'verlauf-gross', profile: 'profil', grid: 'gitter', map: 'karte' }[key];
    await Promise.all([shot(page, `${15 + i}-fahrt-strecke-${name}`), shot(phone, `${15 + i}-fahrt-strecke-${name}-iphone`)]);
  }
  await stopRide(page);
  await shot(page, '20-zusammenfassung-strecke');

  console.log('5 History, statistics, service');
  await open(page, base, '#/history');
  await page.getByRole('button', { name: 'Vergleichen' }).waitFor();
  await shot(page, '21-verlauf');
  await open(page, base, `#/history/${routeRide.id}`);
  await page.getByRole('button', { name: 'Fahrt löschen' }).waitFor();
  await page.waitForTimeout(1500);
  await shot(page, '22-fahrt-detail-strecke', { full: true });
  await open(page, base, `#/history/${pyramids[0].id}`);
  await page.getByRole('button', { name: 'Fahrt löschen' }).waitFor();
  await page.waitForTimeout(1500);
  await shot(page, '23-fahrt-detail-programm', { full: true });
  await open(page, base, `#/history/compare/${pyramids[0].id}/${pyramids[pyramids.length - 1].id}`);
  await page.locator('.compare-table').waitFor();
  await shot(page, '24-vergleich');
  await open(page, base, '#/stats');
  await page.getByRole('button', { name: 'Woche', exact: true }).click();
  await page.locator('.stats-ride').first().waitFor();
  await shot(page, '25-statistik-woche');
  await page.getByRole('button', { name: 'Monat', exact: true }).click();
  await shot(page, '26-statistik-monat');
  await open(page, base, '#/service');
  for (const [i, tab] of ['Zustand', 'Live', 'Brustgurt', 'Backup'].entries()) {
    await page.getByRole('tab', { name: tab }).click();
    await page.waitForTimeout(1500);
    await shot(page, `${27 + i}-service-${tab.toLowerCase()}`);
  }
  await open(phone, base, '#/history');
  await phone.locator('.page').first().waitFor();
  await shot(phone, '31-verlauf-iphone');
  await open(phone, base, '#/stats');
  await phone.locator('.stats-ride').first().waitFor();
  await shot(phone, '32-statistik-iphone');
  await open(phone, base, '#/programs');
  await phone.locator('.page').first().waitFor();
  await shot(phone, '33-programmliste-iphone');
}

try {
  await main();
  console.log('Done');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await cleanup();
}
