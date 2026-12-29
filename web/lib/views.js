// The ride view of this device (cockpit, large, profile, grid, map and 3D map on routes), whether it follows the keypad's LEFT key, the 3D map's zoom step and
// how a LEFT press counter from the server turns into one view step. Remembered in localStorage per device.

const VIEW_KEY = 'kettler.ride_view';
const FOLLOW_KEY = 'kettler.follow_left';

export const VIEWS = ['cockpit', 'big', 'profile', 'grid'];
/** Rides on a route additionally have the map and the 3D map. */
export const ROUTE_VIEWS = [...VIEWS, 'map', 'map3d'];

export const viewsFor = (isRoute) => (isRoute ? ROUTE_VIEWS : VIEWS);

export const VIEW_TITLES = {
  cockpit: 'Cockpit',
  big: 'Verlauf groß',
  profile: 'Profil',
  grid: 'Höhengitter',
  map: 'Karte',
  map3d: 'Karte 3D',
};

/** The view after this one, wrapping around; anything unknown (or a map outside a route) leads to the cockpit. */
export function nextView(view, isRoute = false) {
  const views = viewsFor(isRoute);
  const i = views.indexOf(view);
  return i < 0 ? views[0] : views[(i + 1) % views.length];
}

const defaultStorage = () => {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
};

export function loadView(storage = defaultStorage()) {
  try {
    const view = storage.getItem(VIEW_KEY);
    return ROUTE_VIEWS.includes(view) ? view : VIEWS[0];
  } catch {
    return VIEWS[0];
  }
}

export function saveView(view, storage = defaultStorage()) {
  try {
    storage.setItem(VIEW_KEY, view);
  } catch {
    // Private mode or storage disabled: the choice is only kept for this page.
  }
}

/** Whether this device follows the keypad's LEFT key; on unless it was switched off. */
export function loadFollowKeys(storage = defaultStorage()) {
  try {
    return storage.getItem(FOLLOW_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveFollowKeys(on, storage = defaultStorage()) {
  try {
    storage.setItem(FOLLOW_KEY, on ? 'true' : 'false');
  } catch {
    // Private mode or storage disabled: the choice is only kept for this page.
  }
}

/**
 * Compares the server's LEFT counter with the last one seen. The first value only sets the baseline, a rise
 * is a single step however far it jumped, and a drop (server restart) just adopts the new value.
 */
export function leftStep(seen, current) {
  return { seen: current, step: seen !== null && current > seen };
}

const MAP_ZOOM_KEY = 'kettler.map3d_zoom';

/** Zoom steps of the 3D map, far to near; each step halves the area shown. */
export const MAP_ZOOMS = [1, 2, 3, 4, 5];
const MAP_ZOOM_DEFAULT = 3;

export function loadMapZoom(storage = defaultStorage()) {
  try {
    const step = Number(storage.getItem(MAP_ZOOM_KEY));
    return MAP_ZOOMS.includes(step) ? step : MAP_ZOOM_DEFAULT;
  } catch {
    return MAP_ZOOM_DEFAULT;
  }
}

export function saveMapZoom(step, storage = defaultStorage()) {
  try {
    storage.setItem(MAP_ZOOM_KEY, String(step));
  } catch {
    // Private mode or storage disabled: the choice is only kept for this page.
  }
}

/** MapLibre zoom for a step: whole levels only, a fractional zoom blurs the raster tiles near the dot. */
export const mapZoomLevel = (step) => 13 + step;
