// Sets this device's background before the first paint, so the page never flashes in another colour. A classic
// script on purpose: modules run only after the page was drawn. An unknown stored value matches no block in
// themes.css and gives the default. The choice is made on the service page (screens/service-theme.js).
(() => {
  const root = document.documentElement;
  try {
    const id = localStorage.getItem('kettler.background');
    if (id) root.dataset.theme = id;
  } catch {
    // Storage blocked: the default background.
  }
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (bg) document.querySelector('meta[name="theme-color"]').setAttribute('content', bg);
})();
