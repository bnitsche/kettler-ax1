import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWakeLock } from './wake-lock.js';

function env({ supported = true, visible = true, failRequest = false } = {}) {
  const listeners = [];
  const locks = [];
  const doc = {
    visibilityState: visible ? 'visible' : 'hidden',
    addEventListener: (type, fn) => listeners.push([type, fn]),
    removeEventListener: (type, fn) => {
      const i = listeners.findIndex(([t, f]) => t === type && f === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  const nav = supported ? {
    wakeLock: {
      request: async () => {
        if (failRequest) throw new Error('denied');
        const handlers = [];
        const lock = {
          released: false,
          addEventListener: (_t, fn) => handlers.push(fn),
          release: async () => { lock.released = true; handlers.forEach((h) => h()); },
        };
        locks.push(lock);
        return lock;
      },
    },
  } : {};
  return { doc, nav, listeners, locks };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('hold requests a lock once', async () => {
  const e = env();
  const w = createWakeLock(e.nav, e.doc);
  w.hold(); w.hold();
  await tick();
  assert.equal(e.locks.length, 1);
});

test('a hidden page gets the lock when it becomes visible', async () => {
  const e = env({ visible: false });
  const w = createWakeLock(e.nav, e.doc);
  w.hold();
  await tick();
  assert.equal(e.locks.length, 0);
  e.doc.visibilityState = 'visible';
  e.listeners.forEach(([, fn]) => fn());
  await tick();
  assert.equal(e.locks.length, 1);
});

test('a lock the system released is requested again on visibility', async () => {
  const e = env();
  const w = createWakeLock(e.nav, e.doc);
  w.hold();
  await tick();
  await e.locks[0].release();
  e.listeners.forEach(([, fn]) => fn());
  await tick();
  assert.equal(e.locks.length, 2);
  assert.equal(e.locks[1].released, false);
});

test('let go releases and stops re-requesting', async () => {
  const e = env();
  const w = createWakeLock(e.nav, e.doc);
  w.hold();
  await tick();
  w.letGo();
  assert.equal(e.locks[0].released, true);
  e.listeners.forEach(([, fn]) => fn());
  await tick();
  assert.equal(e.locks.length, 1);
});

test('let go while the request is pending releases the arriving lock', async () => {
  const e = env();
  const w = createWakeLock(e.nav, e.doc);
  w.hold();
  w.letGo();
  await tick();
  assert.equal(e.locks.length, 1);
  assert.equal(e.locks[0].released, true);
});

test('close removes the visibility listener and releases', async () => {
  const e = env();
  const w = createWakeLock(e.nav, e.doc);
  w.hold();
  await tick();
  w.close();
  assert.equal(e.listeners.length, 0);
  assert.equal(e.locks[0].released, true);
});

test('unsupported or refused wake lock does not throw', async () => {
  for (const opts of [{ supported: false }, { failRequest: true }]) {
    const e = env(opts);
    const w = createWakeLock(e.nav, e.doc);
    w.hold();
    await tick();
    w.letGo();
    w.close();
  }
});
