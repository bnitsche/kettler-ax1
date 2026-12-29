// A window over the page: on phones a sheet from below, on large screens (with `center`) a dialog in the middle.
// Closes with Escape, a tap beside it, a swipe down and when the page changes.

import { el } from '../lib/dom.js';

const SWIPE_CLOSE_PX = 90;

/** Locks the page behind as long as any window is open. Call after adding or removing one. */
export function lockPage() {
  const main = document.getElementById('app');
  if (main) main.inert = document.querySelector('.dialog-backdrop') != null;
}

/** True if no other window lies over `backdrop`. */
export function isTopWindow(backdrop) {
  const all = document.querySelectorAll('.dialog-backdrop');
  return all[all.length - 1] === backdrop;
}

/** The scrolled element between `node` and `box`, if any. */
function scrolledParent(node, box) {
  for (let n = node; n && n !== box.parentElement; n = n.parentElement) if (n.scrollTop > 0) return n;
  return null;
}

/** Swiping down moves the box along; far enough and `done` is called, else it goes back. */
function attachSwipe(box, allowed, done) {
  let start = null;
  let dragging = false;
  const reset = () => { start = null; dragging = false; box.style.transform = ''; box.style.transition = ''; };
  box.addEventListener('touchstart', (ev) => {
    reset();
    if (ev.touches.length === 1 && allowed() && !scrolledParent(ev.target, box)) start = ev.touches[0];
  }, { passive: true });
  box.addEventListener('touchmove', (ev) => {
    if (!start) return;
    if (ev.touches.length > 1) { reset(); return; }
    const dx = ev.touches[0].clientX - start.clientX;
    const dy = ev.touches[0].clientY - start.clientY;
    if (!dragging) {
      if (Math.hypot(dx, dy) < 8) return;
      if (dy < Math.abs(dx)) { start = null; return; }
      dragging = true;
      box.style.transition = 'none';
    }
    if (ev.cancelable) ev.preventDefault();
    box.style.transform = `translateY(${Math.max(0, dy)}px)`;
  }, { passive: false });
  box.addEventListener('touchend', (ev) => {
    const far = dragging && ev.changedTouches[0].clientY - start.clientY > SWIPE_CLOSE_PX;
    reset();
    if (far) done();
  });
  box.addEventListener('touchcancel', reset);
}

/**
 * Shows `content` (a node) in a window named `label`. `canDismiss` false: Escape, a tap beside it and swiping do
 * nothing. `onClose` runs once, however it was closed. `center`: a dialog in the middle on large screens.
 */
export function openSheet({ label, content, onClose = () => {}, canDismiss = () => true, center = false }) {
  const opener = document.activeElement;
  let closed = false;
  const box = el('div', { class: `dialog sheet${center ? ' center' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': label, tabindex: '-1' },
    el('div', { class: 'sheet-handle', 'aria-hidden': 'true' }), content);
  const backdrop = el('div', { class: 'dialog-backdrop sheet-backdrop' }, box);

  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('hashchange', close);
    backdrop.remove();
    lockPage();
    onClose();
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
  }
  const dismiss = () => { if (canDismiss()) close(); };
  function onKey(ev) {
    if (ev.key === 'Escape' && !ev.defaultPrevented && isTopWindow(backdrop)) dismiss();
  }

  backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) dismiss(); });
  attachSwipe(box, canDismiss, close);
  document.body.append(backdrop);
  lockPage();
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', close);
  box.focus({ preventScroll: true });
  return { close, node: backdrop };
}
