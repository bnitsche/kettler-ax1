// Checks how the training selection behaves: preselection, fast taps with late answers, turning the device,
// windows over windows, errors, and what is really started.
// Usage: node selection.mjs [--shots=<folder>]

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { webkit } from 'playwright';
import { DEVICES, arg, findBinary, get, install, startServer } from './lib/harness.mjs';

const shots = arg('shots');
if (shots) mkdirSync(shots, { recursive: true });
let failed = 0;
const ok = (cond, name, info = '') => {
  if (!cond) failed++;
  console.log(`${cond ? 'ok     ' : 'FAIL   '} ${name}${cond ? '' : `  ${JSON.stringify(info)}`}`);
};

const server = await startServer(findBinary(), `selection-${process.pid}`);
const browser = await webkit.launch();

const title = (p) => p.locator('.start-title').textContent();
const pick = (p, name) => p.locator('.program-pick', { hasText: name }).first();
const rider = (p, name) => p.locator('.rider-switch button', { hasText: name });
const startBtn = (p) => p.getByRole('button', { name: 'Training starten' });
const settled = (p) => p.waitForTimeout(350);
const locked = (p) => p.evaluate(() => document.getElementById('app').inert);

/** Runs `fn(page, name, context)` in its own context; page errors fail the check. */
async function scene(device, name, fn, { person = 1 } = {}) {
  const { name: dn, ...format } = DEVICES.find((d) => d.name === device);
  const context = await browser.newContext(format);
  await install(context, {});
  if (person != null) await context.addInitScript((id) => { try { localStorage.setItem('kettler.person_id', String(id)); } catch { /* about:blank */ } }, person);
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const check = (cond, what, info) => ok(cond, `${dn} ${name}: ${what}`, info);
  try {
    await fn(page, check, context);
    if (shots) await page.screenshot({ path: join(shots, `${name.replace(/\W+/g, '-')}__${dn}.png`) });
  } catch (e) {
    if (shots) await page.screenshot({ path: join(shots, `FAIL-${name.replace(/\W+/g, '-')}__${dn}.png`) }).catch(() => {});
    check(false, 'ran through', e.message.split('\n')[0]);
  }
  check(errors.length === 0, 'no page errors', errors);
  await context.close();
}

try {
  const { base } = server;
  const persons = await get(base, '/api/persons');
  const programs = await get(base, '/api/programs');
  const [bob, alice] = ['Bob', 'Alice'].map((n) => persons.find((p) => p.name === n));
  const last = {};
  for (const p of [bob, alice]) {
    const r = (await get(base, `/api/rides?person_id=${p.id}`)).find((x) => x.finished);
    last[p.name] = programs.find((x) => x.id === r.program_id)?.name ?? 'Frei fahren';
  }
  const open = async (p) => { await p.goto(`${base}/#/riders`); await p.locator('.program-pick').first().waitFor(); await settled(p); };
  /** The next ride start is caught, not sent. */
  const catchStart = async (p, answer = { status: 409, json: { error: 'Es läuft bereits eine Fahrt' } }) => {
    const sent = [];
    await p.route('**/api/rides', (r) => {
      if (r.request().method() !== 'POST') return r.continue();
      sent.push(r.request().postDataJSON());
      return r.fulfill(answer);
    });
    return sent;
  };
  /** Answers of `url` that match `slow` come late. */
  const delay = (p, pattern, slow, ms) => p.route(pattern, async (r) => {
    if (slow(r.request().url())) await new Promise((d) => setTimeout(d, ms));
    await r.continue().catch(() => {});
  });

  const pyramid = programs.find((p) => p.name === 'Pyramide');
  const ramp = programs.find((p) => p.name === 'Rampentest');
  const route = programs.find((p) => p.route);
  const wide = ['ipad-quer', 'ipad-hoch'];
  const narrow = ['iphone-hoch', 'iphone-quer'];
  const jobs = [];

  for (const d of wide) {
    jobs.push(scene(d, 'Vorauswahl', async (p, check) => {
      await open(p);
      check(await title(p) === last.Bob, "Bob's last program is shown", [await title(p), last.Bob]);
      check(await p.locator('.program-pick.selected .choice-name').textContent() === last.Bob, 'and marked');
      const box = await startBtn(p).boundingBox();
      check(box && box.y + box.height <= p.viewportSize().height && await startBtn(p).isEnabled(), 'start shows without scrolling', box);
      await rider(p, 'Alice').click();
      await settled(p);
      check(await title(p) === last.Alice, "Alice's last program", [await title(p), last.Alice]);
      check((await p.locator('.start-history').textContent()).startsWith('Alice: '), 'with her rides');
      check(!(await p.locator('.sheet').count()), 'no window');
    }));
    jobs.push(scene(d, 'Start', async (p, check) => {
      await open(p);
      const sent = await catchStart(p);
      await pick(p, route.name).click();
      await p.locator('.route-preview').waitFor();
      await startBtn(p).click();
      await p.locator('.start-foot .error').waitFor();
      check(JSON.stringify(sent) === JSON.stringify([{ person_id: bob.id, program_id: route.id }]), 'sends what is shown', sent);
      check(await startBtn(p).isEnabled(), 'can be tried again after an error');
      await pick(p, 'Frei fahren').click();
      check(!(await p.locator('.start-foot .error').isVisible()), 'the error goes with the next choice');
      await startBtn(p).click();
      await p.locator('.start-foot .error').waitFor();
      check(JSON.stringify(sent[1]) === JSON.stringify({ person_id: bob.id }), 'a free ride has no program', sent);
    }));
  }

  jobs.push(scene('ipad-quer', 'schnelles Tippen', async (p, check) => {
    await open(p);
    const sent = await catchStart(p);
    await delay(p, '**/api/programs/*', (u) => new RegExp(`/programs/${pyramid.id}(\\?|$)`).test(u), 1200);
    await pick(p, 'Pyramide').click();
    await pick(p, 'Rampentest').click();
    await p.locator('.start-blocks li').first().waitFor();
    const before = await p.locator('.start-scroll').textContent();
    await p.waitForTimeout(1400);
    check(await title(p) === 'Rampentest' && before === await p.locator('.start-scroll').textContent(), 'a late answer changes nothing');
    await startBtn(p).click();
    await p.locator('.start-foot .error').waitFor();
    check(sent[0]?.program_id === ramp.id, 'starts the last choice', sent);
  }));
  jobs.push(scene('ipad-quer', 'schneller Fahrerwechsel', async (p, check) => {
    await delay(p, '**/api/rides?*', (u) => u.includes(`person_id=${bob.id}`), 1200);
    await p.goto(`${base}/#/riders`);
    await p.locator('.program-pick').first().waitFor();
    check(await startBtn(p).isDisabled(), 'no start before the choice is known');
    await rider(p, 'Alice').click();
    await p.waitForTimeout(1600);
    check(await title(p) === last.Alice, "Bob's late rides do not choose for Alice", await title(p));
    check((await p.locator('.start-history').textContent()).startsWith('Alice: '), 'nor show under her name');
  }));
  jobs.push(scene('ipad-quer', 'eigene Wahl bleibt', async (p, check) => {
    await delay(p, '**/api/rides?*', () => true, 1000);
    await p.goto(`${base}/#/riders`);
    await pick(p, 'Rampentest').click();
    await p.waitForTimeout(1300);
    check(await title(p) === 'Rampentest', 'a tap before the rides are there is kept', await title(p));
  }));
  jobs.push(scene('ipad-quer', 'Bearbeiten', async (p, check) => {
    await open(p);
    await p.getByRole('button', { name: 'Bearbeiten' }).click();
    check(await p.locator('.select-side .rider-editor').isVisible(), 'riders in place of the preview');
    await p.getByRole('button', { name: 'Profil von Alice' }).click();
    await p.locator('.profile-name').fill('Alice A.');
    await p.getByRole('button', { name: 'Speichern' }).click();
    await rider(p, 'Alice A.').waitFor();
    await p.getByRole('button', { name: 'Profil von Alice A.' }).click();
    await p.locator('.profile-name').fill('Alice');
    await p.getByRole('button', { name: 'Speichern' }).click();
    await p.getByRole('button', { name: 'Profil von Alice', exact: true }).waitFor();
    check(true, 'a rider can be renamed');
    await p.getByRole('button', { name: 'Fertig' }).click();
    check(await title(p) === last.Bob && await startBtn(p).isVisible(), 'back to the preview');
  }));
  jobs.push(scene('ipad-quer', 'Ladefehler', async (p, check) => {
    await open(p);
    await p.route(`**/api/programs/${pyramid.id}?*`, (r) => r.fulfill({ status: 404, json: { error: 'Unbekanntes Programm' } }));
    await pick(p, 'Rampentest').click();
    await pick(p, 'Pyramide').click();
    await p.locator('.start-foot .error').waitFor();
    check(await p.locator('.start-foot .error').textContent() === 'Unbekanntes Programm' && await startBtn(p).isDisabled(), 'message, start locked');
    await pick(p, 'Rampentest').click();
    await p.locator('.start-blocks li').first().waitFor();
    check(await startBtn(p).isEnabled(), 'another program can be started');
  }));
  jobs.push(scene('ipad-quer', 'niemand gewaehlt', async (p, check) => {
    await open(p);
    check(await p.locator('.rider-question').isVisible(), 'asks who rides');
    check(await startBtn(p).isDisabled() && await pick(p, 'Pyramide').isDisabled(), 'programs and start are locked');
    await rider(p, 'Bob').click();
    await settled(p);
    check(await title(p) === last.Bob && !(await p.locator('.rider-question').isVisible()), 'after choosing all is there');
  }, { person: null }));
  jobs.push(scene('ipad-quer', 'geloeschte Person gemerkt', async (p, check) => {
    await open(p);
    check(await startBtn(p).isDisabled() && await p.locator('.rider-question').isVisible(), 'an unknown rider is not used');
  }, { person: 4711 }));

  const nobody = async (p) => p.route('**/api/persons', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: [] }) : r.continue()));
  for (const d of ['ipad-quer', 'iphone-hoch']) {
    jobs.push(scene(d, 'keine Person', async (p, check) => {
      await nobody(p);
      await open(p);
      check(await p.getByRole('button', { name: 'Neue Person' }).isVisible() && !(await p.locator('.sheet').count()), 'the form is there at once');
      check(await p.getByText('Noch keine Person angelegt.').isVisible(), 'and says why');
      check(await pick(p, 'Frei fahren').isDisabled(), 'programs are locked');
      await p.getByRole('button', { name: 'Neue Person' }).click();
      check(await p.getByText('Bitte einen Namen eingeben').isVisible(), 'an empty name is refused');
    }, { person: null }));
  }

  for (const d of ['ipad-quer', ...narrow]) {
    jobs.push(scene(d, 'erste Person', async (p, check) => {
      let list = [];
      await p.route('**/api/persons', (r) => {
        if (r.request().method() === 'POST') list = [bob];
        return r.fulfill({ json: r.request().method() === 'POST' ? bob : list });
      });
      await open(p);
      await p.getByPlaceholder(/Name/).first().fill('Bob');
      await p.getByRole('button', { name: 'Neue Person' }).click();
      await rider(p, 'Bob').waitFor();
      await settled(p);
      check(!(await p.locator('.rider-editor').isVisible()), 'the form goes once there is somebody');
      check(await p.locator('.program-pick.selected .choice-name').textContent() === last.Bob && await pick(p, 'Pyramide').isEnabled(), 'on with the programs');
      check(await p.locator('.sheet').count() === 0, 'no window by itself');
      await p.getByRole('button', { name: 'Bearbeiten' }).click();
      check(await p.locator('.rider-editor').isVisible(), 'and comes back with Bearbeiten');
    }, { person: null }));
    jobs.push(scene(d, 'letztes Programm weit unten', async (p, check) => {
      await p.route('**/api/programs', (r) => r.fulfill({ json: [
        ...Array.from({ length: 24 }, (_, i) => ({ ...ramp, id: 1000 + i, name: `Programm ${i + 1}` })),
        ...programs.filter((x) => x.name !== last.Bob), programs.find((x) => x.name === last.Bob)] }));
      await open(p);
      const top = async () => ({ y: await p.evaluate(() => scrollY), box: await p.locator('.rider-switch').boundingBox() });
      let now = await top();
      check(now.y === 0 && now.box.y >= 0, 'the page does not jump', now);
      check(await p.locator('.program-pick.selected .choice-name').textContent() === last.Bob, 'the program is marked');
      if (d === 'ipad-quer') {
        const [row, list] = [await p.locator('.program-pick.selected').boundingBox(), await p.locator('.program-pick').first().locator('..').boundingBox()];
        check(row.y >= list.y - 1 && row.y + row.height <= list.y + list.height + 1, 'and in view in its own list', [row, list]);
      }
      await rider(p, 'Alice').click();
      await settled(p);
      await rider(p, 'Bob').click();
      await settled(p);
      now = await top();
      check(now.y === 0 && now.box.y >= 0, 'nor after a change of rider', now);
    }));
  }

  for (const d of narrow) {
    jobs.push(scene(d, 'Vorschau von unten', async (p, check) => {
      await open(p);
      check(!(await p.locator('.sheet').count()) && await p.locator('.program-pick.selected .choice-name').textContent() === last.Bob, 'the last program is only marked');
      await pick(p, 'Pyramide').click();
      await p.locator('.start-blocks li').first().waitFor();
      await settled(p);
      const [box, view] = [await startBtn(p).boundingBox(), p.viewportSize()];
      check(box.y >= 0 && box.y + box.height <= view.height, 'start shows without scrolling', box);
      check(await locked(p), 'the page behind is locked');
      await p.getByRole('button', { name: 'Abbrechen' }).click();
      check(!(await p.locator('.sheet').count()) && !(await locked(p)), 'Abbrechen closes');
      await pick(p, 'Rampentest').click();
      await p.keyboard.press('Escape');
      check(!(await p.locator('.sheet').count()), 'Escape closes');
      await pick(p, 'Rampentest').click();
      await p.locator('.sheet-backdrop').click({ position: { x: 5, y: 5 } });
      check(!(await p.locator('.sheet').count()), 'a tap beside it closes');
      const sent = await catchStart(p);
      await pick(p, 'Rampentest').click();
      await startBtn(p).click();
      await p.locator('.start-foot .error').waitFor();
      check(sent[0]?.program_id === ramp.id && sent[0]?.person_id === bob.id, 'starts what is shown', sent);
    }));
  }
  jobs.push(scene('iphone-hoch', 'Wischen', async (p, check) => {
    await open(p);
    const swipe = (sel, dy) => p.evaluate(([s, d]) => {
      const n = document.querySelector(s);
      const r = n.getBoundingClientRect();
      const fire = (type, y) => {
        const t = { identifier: 1, target: n, clientX: r.x + 40, clientY: y };
        const ev = new Event(type, { bubbles: true, cancelable: true });
        Object.assign(ev, { touches: type === 'touchend' ? [] : [t], changedTouches: [t] });
        n.dispatchEvent(ev);
      };
      const y0 = r.y + 10;
      fire('touchstart', y0);
      for (let i = 1; i <= 5; i++) fire('touchmove', y0 + (d * i) / 5);
      fire('touchend', y0 + d);
    }, [sel, dy]);
    await pick(p, 'Pyramide').click();
    await p.locator('.start-blocks li').first().waitFor();
    await swipe('.start-title', 40);
    check(await p.locator('.sheet').count() === 1, 'a short swipe does nothing');
    await swipe('.start-title', -200);
    check(await p.locator('.sheet').count() === 1, 'nor does one upwards');
    await swipe('.start-title', 200);
    check(await p.locator('.sheet').count() === 0, 'a long one closes');
  }));
  jobs.push(scene('iphone-hoch', 'Fahrer bearbeiten', async (p, check) => {
    await open(p);
    await p.getByRole('button', { name: 'Bearbeiten' }).click();
    await p.getByRole('button', { name: 'Alice löschen' }).click();
    await p.locator('.confirm-dialog').waitFor();
    await p.keyboard.press('Escape');
    check(!(await p.locator('.confirm-dialog').count()) && await p.locator('.sheet').count() === 1, 'Escape closes only the question');
    check(await locked(p), 'the page stays locked');
    await p.getByRole('button', { name: 'Alice löschen' }).click();
    await p.locator('.confirm-dialog').getByRole('button', { name: 'Abbrechen' }).click();
    check(await p.locator('.sheet').count() === 1, 'so does Abbrechen');
    await p.getByRole('button', { name: 'Profil von Alice' }).click();
    await p.locator('.profile-name').fill('Tippfehler');
    await p.locator('.sheet-backdrop').click({ position: { x: 5, y: 5 } });
    check(await p.locator('.profile-name').inputValue() === 'Tippfehler', 'a tap beside it does not lose the profile being filled in');
    await p.locator('.profile-name').focus();
    await p.keyboard.press('Escape');
    check(await p.locator('.sheet').count() === 1 && !(await p.locator('.profile-name').count()), 'Escape closes the form first');
    await p.locator('.sheet').getByRole('button', { name: 'Fertig' }).click();
    check(!(await p.locator('.sheet').count()) && !(await locked(p)), 'Fertig closes');
    check(await p.getByRole('button', { name: 'Bearbeiten' }).isVisible(), 'and the button reads Bearbeiten again');
  }));
  jobs.push(scene('ipad-quer', 'Groesse aendern', async (p, check) => {
    await open(p);
    await p.getByRole('button', { name: 'Bearbeiten' }).click();
    await p.getByRole('button', { name: 'Profil von Bob' }).click();
    await p.locator('.profile-name').fill('Halb getippt');
    await p.setViewportSize({ width: 500, height: 820 });
    await settled(p);
    check(await p.locator('.sheet .profile-name').inputValue() === 'Halb getippt', 'the open profile moves into the sheet');
    await p.setViewportSize({ width: 1180, height: 820 });
    await settled(p);
    check(await p.locator('.select-side .profile-name').inputValue() === 'Halb getippt' && !(await p.locator('.sheet').count()) && !(await locked(p)), 'and back');
    await p.getByRole('button', { name: 'Fertig' }).click();
    await p.setViewportSize({ width: 500, height: 820 });
    await settled(p);
    check(!(await p.locator('.dialog-backdrop').count()) && !(await locked(p)), 'small: no window by itself');
    await pick(p, 'Rampentest').click();
    await p.setViewportSize({ width: 1180, height: 820 });
    await settled(p);
    check(await title(p) === 'Rampentest' && await p.locator('.select-side .start-view').isVisible() && !(await locked(p)), 'an open preview moves beside the list');
  }));
  for (const d of ['ipad-quer', 'iphone-hoch']) {
    jobs.push(scene(d, 'Seite Programme', async (p, check) => {
      await p.goto(`${base}/#/programs`);
      const sent = await catchStart(p);
      await p.locator('.program-row', { hasText: 'Rampentest' }).getByRole('button', { name: 'Fahren' }).click();
      await p.locator('.sheet .start-blocks li').first().waitFor();
      check((await p.locator('.start-history').textContent()).startsWith('Bob: '), 'same preview');
      await startBtn(p).click();
      await p.locator('.start-foot .error').waitFor();
      check(sent[0]?.program_id === ramp.id, 'starts it', sent);
      await p.getByRole('button', { name: 'Abbrechen' }).click();
      check(!(await p.locator('.sheet').count()) && p.url().endsWith('#/programs'), 'Abbrechen leads back to the list');
    }));
  }
  await Promise.all(jobs);

  // Last, as it changes the state of the server: a real start leaves no window and no lock behind.
  await scene('iphone-hoch', 'echter Start', async (p, check) => {
    await open(p);
    await pick(p, 'Rampentest').click();
    await startBtn(p).click();
    await p.locator('.ride .btn.stop').waitFor();
    check(!(await p.locator('.sheet').count()) && !(await locked(p)), 'the ride is on screen');
  });
} finally {
  await browser.close();
  await server.stop();
}
console.log(failed ? `\n${failed} failed` : '\nall ok');
process.exitCode = failed ? 1 : 0;
