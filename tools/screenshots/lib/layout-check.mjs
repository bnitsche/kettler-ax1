// Layout check run inside the page: finds text that overlaps other text, sticks out of its tile/button/banner
// or a clipping box, or makes the page scroll sideways. Returned as plain data so the caller can print it.

export function findProblems(rootSelector = 'body') {
  const root = document.querySelector(rootSelector) || document.body;
  const problems = [];
  const describe = (e) => {
    const cls = typeof e.className === 'string' ? e.className : e.className?.baseVal || '';
    const id = cls.trim().split(/\s+/).slice(0, 2).join('.');
    return `${e.tagName.toLowerCase()}${id ? `.${id}` : ''}`;
  };
  const shown = (e) => {
    for (let n = e; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
      if (n.hidden) return false;
    }
    return true;
  };
  // The box of `el` as far as scrolling or clipping parents let it show; null when nothing is left.
  const visiblePart = (el, box) => {
    const b = { ...box };
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (!/(auto|scroll)/.test(cs.overflowX + cs.overflowY)) continue;
      const r = a.getBoundingClientRect();
      b.left = Math.max(b.left, r.left);
      b.right = Math.min(b.right, r.right);
      b.top = Math.max(b.top, r.top);
      b.bottom = Math.min(b.bottom, r.bottom);
    }
    return b.right > b.left && b.bottom > b.top ? b : null;
  };
  // A dialog covers the page and the menu; the phone's fixed tab bar covers what scrolls under it.
  const dialogs = [...document.querySelectorAll('.dialog-backdrop')].filter(shown);
  const texts = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.textContent.trim();
    if (!t || !n.parentElement || !shown(n.parentElement)) continue;
    if (['SCRIPT', 'STYLE'].includes(n.parentElement.tagName)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) continue;
    if (dialogs.length && !dialogs.some((d) => d.contains(n))) continue;
    const full = {
      left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)),
      top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)),
    };
    const box = visiblePart(n.parentElement, full);
    if (!box) continue;
    texts.push({ text: t.slice(0, 40), el: n.parentElement, box, rects });
  }

  // A line box is taller than the glyphs' ink (big numbers have line-height 1), so vertically a few pixels are fine.
  const sticksOut = (a, b, tol = 1.5, vtol = 8) =>
    a.left < b.left - tol || a.right > b.right + tol || a.top < b.top - vtol || a.bottom > b.bottom + vtol;
  const seen = new Set();
  for (const t of texts) {
    // The viewport.
    if ((t.box.right > innerWidth + 1 || t.box.left < -1) && getComputedStyle(t.el).textOverflow !== 'ellipsis') {
      problems.push(`off-screen: "${t.text}" in ${describe(t.el)}`);
    }
    for (let a = t.el; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const container = a.matches('.tile, button, .btn, .banner, .dialog, .toast, [role=dialog]');
      const clips = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
      if (!container && !clips) continue;
      if (cs.textOverflow === 'ellipsis' || getComputedStyle(t.el).textOverflow === 'ellipsis') continue;
      // Scrollable boxes (lists) legitimately hold content beyond their edge.
      if (/(auto|scroll)/.test(cs.overflowX + cs.overflowY)) continue;
      const r = a.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (sticksOut(t.box, r)) {
        const key = `${t.text}|${describe(a)}`;
        if (!seen.has(key)) {
          seen.add(key);
          problems.push(`${clips && !container ? 'clipped' : 'sticks out'}: "${t.text}" (${describe(t.el)}) vs ${describe(a)} `
            + `[text ${Math.round(t.box.left)}..${Math.round(t.box.right)} x ${Math.round(t.box.top)}..${Math.round(t.box.bottom)}, `
            + `box ${Math.round(r.left)}..${Math.round(r.right)} x ${Math.round(r.top)}..${Math.round(r.bottom)}]`);
        }
      }
    }
  }
  // Text on text. A line box is taller than the digits' ink: about a sixth of the size at the top and bottom is empty.
  const ink = (t) => {
    // Every line of a wrapped text by itself: beside a short last line there is room for other text.
    const pad = parseFloat(getComputedStyle(t.el).fontSize) * (t.el.closest('svg') ? t.el.getScreenCTM?.().a ?? 1 : 1) * 0.17;
    return t.rects.map((r) => ({
      left: Math.max(r.left, t.box.left), right: Math.min(r.right, t.box.right),
      top: Math.max(r.top, t.box.top) + pad, bottom: Math.min(r.bottom, t.box.bottom) - pad,
    }));
  };
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i];
      const b = texts[j];
      if (a.el === b.el) continue;
      if (Boolean(a.el.closest('.menu')) !== Boolean(b.el.closest('.menu')) && getComputedStyle(document.querySelector('.menu')).position === 'fixed') continue;
      // Hint banners rise over the ring by design; a label sits above its number, only their line boxes touch.
      if (a.el.closest('.banner') || b.el.closest('.banner')) continue;
      const labelOver = (x, y) => x.el.classList.contains('lbl') && /band-num|big|mid|gv-target-num|gv-height-num|pv-gain-num/.test(String(y.el.className.baseVal ?? y.el.className));
      if (labelOver(a, b) || labelOver(b, a)) continue;
      // Ellipsised text: the range still covers the hidden part.
      if (getComputedStyle(a.el).textOverflow === 'ellipsis' || getComputedStyle(b.el).textOverflow === 'ellipsis') continue;
      if (Math.min(a.box.right, b.box.right) <= Math.max(a.box.left, b.box.left) || Math.min(a.box.bottom, b.box.bottom) <= Math.max(a.box.top, b.box.top)) continue;
      let [w, h] = [0, 0];
      for (const ia of ink(a)) for (const ib of ink(b)) {
        const wide = Math.min(ia.right, ib.right) - Math.max(ia.left, ib.left);
        const high = Math.min(ia.bottom, ib.bottom) - Math.max(ia.top, ib.top);
        if (wide > 3 && high > 3 && wide * high > w * h) [w, h] = [wide, high];
      }
      if (w > 0) problems.push(`overlap: "${a.text}" (${describe(a.el)}) x "${b.text}" (${describe(b.el)}) [${Math.round(w)}x${Math.round(h)}]`);
    }
  }
  if (document.documentElement.scrollWidth > innerWidth + 1) {
    problems.push(`page scrolls sideways: ${document.documentElement.scrollWidth} > ${innerWidth}`);
  }
  return problems;
}
