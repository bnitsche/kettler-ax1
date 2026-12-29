// Keeps the screen awake while wanted (iPad: no auto-lock during a ride or a function
// test). Safe where the Wake Lock API is missing or refused.

/**
 * @param {Navigator} [nav]
 * @param {Document} [doc]
 * @returns {{hold: () => void, letGo: () => void, close: () => void}}
 *   `hold` wants the lock (and re-requests it whenever the page becomes visible),
 *   `letGo` releases it, `close` also removes the listener.
 */
export function createWakeLock(nav = navigator, doc = document) {
  let wanted = false;
  let lock = null;
  let pending = false;

  async function request() {
    if (!wanted || lock || pending || !('wakeLock' in nav) || doc.visibilityState !== 'visible') return;
    pending = true;
    try {
      const l = await nav.wakeLock.request('screen');
      if (!wanted) { l.release().catch(() => {}); return; }
      lock = l;
      l.addEventListener('release', () => { if (lock === l) lock = null; });
    } catch {
      // Not allowed or unsupported: nothing to do.
    } finally {
      pending = false;
    }
  }

  function onVisibility() {
    if (doc.visibilityState === 'visible') request();
  }
  doc.addEventListener('visibilitychange', onVisibility);

  function letGo() {
    wanted = false;
    if (lock) lock.release().catch(() => {});
    lock = null;
  }

  return {
    hold() { wanted = true; request(); },
    letGo,
    close() {
      doc.removeEventListener('visibilitychange', onVisibility);
      letGo();
    },
  };
}
