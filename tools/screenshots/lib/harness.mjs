// Shared parts of the layout stress test and the inventory: a server on a fresh demo database with the simulated
// ergometer, the browser formats, and a page whose server data, static files and background can be replaced.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(here, '../..');
const exe = process.platform === 'win32' ? 'kettler.exe' : 'kettler';

export const DEVICES = [
  { name: 'ipad-quer', viewport: { width: 1180, height: 820 }, hasTouch: true },
  { name: 'ipad-hoch', viewport: { width: 820, height: 1180 }, hasTouch: true },
  { name: 'iphone-hoch', viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true },
  { name: 'iphone-quer', viewport: { width: 852, height: 393 }, hasTouch: true, isMobile: true },
];
export const VIEW_LABELS = { cockpit: 'Cockpit', big: 'Verlauf groß', profile: 'Profil', grid: 'Höhengitter', map: 'Karte', map3d: 'Karte 3D' };

/** `--name=value` from the command line, else undefined. */
export const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

export const findBinary = () => arg('bin') ?? [join(root, 'target', 'debug', exe), join(root, 'target', 'release', exe)].find(existsSync);

export function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

/** Starts the server on a new demo database in `demo-<name>/`; `stop` ends it and removes the database. */
export async function startServer(bin, name) {
  if (!bin) throw new Error('no kettler binary; run cargo build first');
  const dir = join(here, `demo-${name}`);
  const dbPath = `demo-${name}/kettler.db`;
  let server = null;
  const stop = async () => {
    if (server && server.exitCode == null) {
      const exited = new Promise((done) => server.once('exit', done));
      server.kill();
      await exited;
    }
    rmSync(dir, { recursive: true, force: true });
  };
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const demo = spawn(bin, ['demo-data', '--db', dbPath], { cwd: here, stdio: ['ignore', 'ignore', 'inherit'] });
  await new Promise((done, fail) => demo.on('exit', (c) => (c === 0 ? done() : fail(new Error('demo-data failed')))));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  server = spawn(bin, ['server', '--listen', `127.0.0.1:${port}`], {
    cwd: here,
    env: { ...process.env, KETTLER_DEVICE: 'sim://', KETTLER_BLUETOOTH: 'sim', KETTLER_DB: dbPath },
    stdio: 'ignore',
  });
  for (let i = 0; ; i++) {
    if (server.exitCode != null || i === 100) {
      await stop();
      throw new Error('server did not start');
    }
    try {
      if ((await fetch(`${base}/api/version`)).ok) break;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return { base, stop };
}

export const get = async (base, path) => (await fetch(`${base}${path}`)).json();
export const post = async (base, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
};

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

/**
 * Prepares a browser context.
 * - `rewrites`: `[pattern, fn(json, url)]` for the JSON of GET calls. `window.__live` is the function (set by
 *   `setLive`) that changes every live message; it can be swapped between states.
 * - `web`: serves the user interface from this folder instead of the server's own files (another version of it).
 * - `theme`: the background stored on this device before the app loads.
 * - `blockFonts`: the shipped font files fail to load.
 */
export async function install(context, { rewrites = [], web, theme, blockFonts } = {}) {
  await context.addInitScript((stored) => {
    if (stored) {
      try {
        localStorage.setItem('kettler.background', stored);
      } catch {
        // about:blank has no storage
      }
    }
    const Native = window.WebSocket;
    window.__live = null;
    window.__replay = null; // delivers the last live message again, with the current rewrite
    window.WebSocket = class extends Native {
      addEventListener(type, fn, opts) {
        if (type !== 'message') return super.addEventListener(type, fn, opts);
        const live = new URL(this.url).pathname === '/ws';
        const deliver = (raw) => {
          let data = raw;
          if (window.__live) {
            try {
              data = JSON.stringify(window.__live(JSON.parse(data)));
            } catch (e) {
              console.error('live rewrite failed', e);
            }
          }
          fn(new MessageEvent('message', { data }));
        };
        return super.addEventListener(type, (ev) => {
          if (live) window.__replay = () => deliver(ev.data);
          deliver(ev.data);
        }, opts);
      }
    };
  }, theme ?? null);
  if (web) {
    await context.route((url) => !/^\/(api|ws)(\/|$)/.test(url.pathname) && url.hostname === '127.0.0.1', (route) => {
      const path = decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/$/, '/index.html');
      const file = join(web, path);
      if (!existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({ body: readFileSync(file), contentType: TYPES[extname(file)] ?? 'application/octet-stream' });
    });
  }
  if (blockFonts) await context.route('**/fonts/**', (route) => route.abort());
  if (!rewrites.length) return;
  await context.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch();
    if (route.request().method() !== 'GET' || !response.ok()) return route.fulfill({ response });
    let json;
    try {
      json = await response.json();
    } catch {
      return route.fulfill({ response });
    }
    for (const [pattern, fn] of rewrites) {
      if (pattern.test(url.pathname + url.search)) json = fn(json, url);
    }
    return route.fulfill({ response, json });
  });
}

/** Sets the live rewrite of the page from its source (a string or function), or removes it with `null`; shown at once. */
export const setLive = (page, source) => page.evaluate(({ src }) => {
  window.__live = (0, eval)(src);
  window.__replay?.();
}, { src: source?.toString() ?? 'null' });

export async function selectView(page, view) {
  await page.locator(`.view-bar button[aria-label="${VIEW_LABELS[view]}"]`).click();
  await page.waitForTimeout(400);
}

/** A climb of 12 km with bends, as a GPX string (the new-route editor needs a file). */
export function syntheticGpx() {
  const pts = [];
  for (let i = 0; i < 1200; i++) {
    const lat = 46.8 + i * 0.00009;
    const lon = 11.2 + Math.sin(i / 40) * 0.01 + i * 0.00002;
    const ele = 1200 + i * 1.05 + Math.sin(i / 25) * 6;
    pts.push(`<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>${ele.toFixed(1)}</ele></trkpt>`);
  }
  return `<?xml version="1.0"?><gpx version="1.1" creator="stress"><trk><name>Test</name><trkseg>${pts.join('')}</trkseg></trk></gpx>`;
}
