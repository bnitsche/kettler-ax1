// Ride view "Karte 3D" (spec docs/superpowers/specs/2026-11-02-karte-3d-design.md): the OSM map tilted onto 3D
// terrain, always turned into the direction of travel, with the route grey, the ridden part blue and a dot at the
// position. Between the live values the position is counted on with the speed like in the elevation grid, and the
// camera follows in a requestAnimationFrame loop that runs only while the view is active, the page visible and the
// picture still changing. Per frame only the camera, the gradient stop between ridden and ahead and the dot move;
// new GeoJSON data every frame is too slow on the iPad. After the rider moved the map themself it rests for 10 s.
// MapLibre (web/vendor/maplibre) is loaded on first use only.

import { el } from '../lib/dom.js';
import { smoothPos } from '../lib/grid-view.js';
import { latLngAt, bearingAhead, turnToward, angleGap, mercatorShares, shareAt } from '../lib/route.js';
import { loadMapZoom, mapZoomLevel } from '../lib/views.js';

const MAPLIBRE_JS = 'vendor/maplibre/maplibre-gl.js';
const MAPLIBRE_CSS = 'vendor/maplibre/maplibre-gl.css';
const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap-Mitwirkende</a>';
const DEM_ATTRIBUTION = 'Höhendaten: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Mapzen Terrain Tiles</a> (AWS)';
// Camera (MapLibre zoom levels, one below Leaflet's): low and almost at eye level, the dot in the lower third.
const PITCH = 76;
const MAX_PITCH = 85;
const TOP_SHARE = 0.42;
// The map points at the route this far ahead and turns towards it by this share per second.
const AHEAD_M = 80;
const TURN_PER_SEC = 1.5;
const EXAGGERATION = 1.5;
const HILLSHADE = 0.35;
// A live position further off than this from the one shown is taken over without gliding (as in the grid).
const MAX_CATCH_UP_M = 30;
// After the rider's own dragging, turning or zooming the map stays where it is this long.
const REST_MS = 10000;
// The colour stop between ridden and ahead moves in steps of this length: re-colouring the line costs a frame.
const GRADIENT_STEP_M = 0.5;
const GREY = '#8a929c';
const BLUE = '#3b8cff';

let maplibreLoad = null;

/** Injects the MapLibre script and stylesheet once; resolves to `maplibregl`, rejects when the script cannot be loaded. */
function loadMaplibre() {
  if (window.maplibregl) return Promise.resolve(window.maplibregl);
  if (!maplibreLoad) {
    maplibreLoad = new Promise((resolve, reject) => {
      document.head.append(el('link', { rel: 'stylesheet', href: MAPLIBRE_CSS }));
      const script = el('script', { src: MAPLIBRE_JS });
      script.onload = () => resolve(window.maplibregl);
      script.onerror = () => { maplibreLoad = null; script.remove(); reject(new Error('maplibre')); };
      document.head.append(script);
    });
  }
  return maplibreLoad;
}

const line = (coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });
const lngLat = ([lat, lon]) => [lon, lat];
/** The route blue up to the share `p` of its `line-progress` and grey after it (see mercatorShares). */
const progressGradient = (p) => ['step', ['line-progress'], BLUE, Math.min(Math.max(p, 0), 1), GREY];

const STYLE = {
  version: 8,
  sources: {
    osm: { type: 'raster', tiles: [TILES], tileSize: 256, maxzoom: 19, attribution: OSM_ATTRIBUTION },
    dem: { type: 'raster-dem', tiles: [DEM], tileSize: 256, maxzoom: 15, encoding: 'terrarium', attribution: DEM_ATTRIBUTION },
    // Hillshade needs a source of its own next to the terrain's.
    hillshade: { type: 'raster-dem', tiles: [DEM], tileSize: 256, maxzoom: 15, encoding: 'terrarium' },
  },
  layers: [
    { id: 'osm', type: 'raster', source: 'osm' },
    { id: 'hillshade', type: 'hillshade', source: 'hillshade', paint: { 'hillshade-exaggeration': HILLSHADE } },
  ],
  sky: {
    'sky-color': '#7fb2e5', 'horizon-color': '#dfe9f3', 'fog-color': '#dfe9f3',
    'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.4,
  },
};

/** The 3D map view: `{ node, hintsHome, update(ctx), setTrack(track), setActive(on), setZoom(step), destroy() }`, like the flat map. */
export function map3dView() {
  const mapNode = el('div', { class: 'mv-map m3-map' });
  const hintsHome = el('div', { class: 'mv-hints' });
  const note = el('div', { class: 'mv-note', hidden: true }, 'Karte nicht verfügbar');
  // The dot is an element over the map: while following it always sits at the same spot of the picture.
  const dot = el('div', { class: 'm3-dot', hidden: true });
  const node = el('div', { class: 'alt-view map-view map3d-view' }, mapNode, dot, hintsHome, note);

  let track = null;
  let anchor = null; // { pos, mps, receivedAt, active, offset } as in the elevation grid
  let active = false;
  let lib = null;
  let map = null;
  let loaded = false;
  let loading = false;
  let shares = null; // line-progress share of every track point
  let gradientPos = -Infinity; // route position the colour stop was last set to
  let destroyed = false;
  let bearing = null;
  let zoom = mapZoomLevel(loadMapZoom());
  let restUntil = 0;

  function build() {
    try {
      // The view resizes the map itself while it is shown: MapLibre's own observer fails on the hidden (0 × 0) container.
      map = new lib.Map({ container: mapNode, style: STYLE, center: [0, 0], zoom: 2, pitch: PITCH, maxPitch: MAX_PITCH, trackResize: false });
    } catch {
      // No WebGL on this device.
      map = null;
      note.hidden = false;
      return;
    }
    // Not 'load': that waits for every tile of the initial world view; the camera jumps to the route right away.
    map.once('style.load', () => {
      map.setTerrain({ source: 'dem', exaggeration: EXAGGERATION });
      // lineMetrics for the gradient by `line-progress`: one line, ridden part and the rest only differ in colour.
      map.addSource('route', { type: 'geojson', data: line([]), lineMetrics: true });
      map.addLayer({
        id: 'route', type: 'line', source: 'route',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-width': 6, 'line-gradient': progressGradient(0) },
      });
      // Own dragging, turning, tilting or zooming pauses the following; the view's own jumpTo has no originalEvent.
      const rest = (e) => { if (!e || e.originalEvent) restUntil = Date.now() + REST_MS; };
      for (const ev of ['dragstart', 'rotatestart', 'pitchstart', 'zoomstart']) map.on(ev, rest);
      for (const ev of ['pointerdown', 'wheel', 'touchstart', 'dblclick']) mapNode.addEventListener(ev, () => rest(), { passive: true });
      loaded = true;
      trackData();
      start();
    });
  }

  function ensureMap() {
    if (map || loading) return;
    loading = true;
    loadMaplibre().then((l) => {
      loading = false;
      lib = l;
      note.hidden = true;
      // Switched away (or the ride screen is gone) while the script loaded: the next activation builds the map.
      if (active && !destroyed) build();
    }, () => {
      loading = false;
      note.hidden = false;
    });
  }

  /** Hands the current track to the line source; the ridden part starts again from scratch. */
  function trackData() {
    shares = track ? mercatorShares(track) : null;
    gradientPos = -Infinity;
    // Another ride or route: the position starts afresh instead of gliding over from the last one.
    anchor = null;
    bearing = null;
    dot.hidden = true;
    if (!loaded) return;
    const all = track ? track.lat.map((la, i) => [track.lon[i], la]) : [];
    map.getSource('route').setData(line(all));
  }

  /** Route position to draw now: counted on from the last live value, or the start before there is one. */
  const shownPos = (now) => Math.min(Math.max(anchor ? smoothPos(anchor, now) : 0, 0), track.length);

  // ---- Loop ---------------------------------------------------------------
  let raf = 0;
  let lastFrame = 0;
  const visible = () => document.visibilityState === 'visible';

  function start() {
    if (raf || !active || !loaded || !track || !visible() || !node.isConnected) return;
    lastFrame = 0;
    raf = requestAnimationFrame(frame);
  }

  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  function frame(ts) {
    raf = 0;
    if (!active || !loaded || !track || !visible() || !node.isConnected) return;
    const dt = lastFrame ? Math.min(0.1, (ts - lastFrame) / 1000) : 0;
    lastFrame = ts;
    const now = performance.now();
    const pos = shownPos(now);
    const here = latLngAt(track, pos);
    if (Math.abs(pos - gradientPos) >= GRADIENT_STEP_M) {
      gradientPos = pos;
      map.setPaintProperty('route', 'line-gradient', progressGradient(shareAt(track, shares, pos)));
    }
    const target = bearingAhead(track, pos, AHEAD_M);
    bearing = bearing === null ? target : turnToward(bearing, target, Math.min(1, TURN_PER_SEC * dt));
    const w = mapNode.clientWidth;
    const h = mapNode.clientHeight;
    if (Date.now() >= restUntil) {
      map.jumpTo({ center: lngLat(here), bearing, pitch: PITCH, zoom, padding: { top: h * TOP_SHARE, bottom: 0, left: 0, right: 0 } });
      // The centre of the area below the top padding.
      placeDot(w / 2, h * (0.5 + TOP_SHARE / 2));
    } else {
      const at = map.project(lngLat(here));
      placeDot(at.x, at.y);
    }
    // Paused, ended or no new position for longer than the position is counted on (ergometer or server gone), caught
    // up and turned: the picture no longer changes, so stop until new data starts the loop.
    const settled = Math.abs(pos - shownPos(now + 1000)) < 0.05 && angleGap(bearing, target) < 0.1;
    if (settled) return;
    raf = requestAnimationFrame(frame);
  }

  function placeDot(x, y) {
    dot.hidden = false;
    dot.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
  }

  const onVisibility = () => (visible() ? start() : stop());
  const observer = new ResizeObserver(() => {
    if (map && active && mapNode.clientWidth > 0 && mapNode.clientHeight > 0) map.resize();
  });

  /** Zoom step 1–5 from the view bar (see views.js). */
  function setZoom(step) {
    zoom = mapZoomLevel(step);
    restUntil = 0;
    start();
  }

  function setTrack(t) {
    track = t && t.lat && t.lat.length ? t : null;
    trackData();
    start();
  }

  function update(ctx) {
    const r = ctx.ride && ctx.ride.session.route;
    if (!r) return;
    const rideActive = ctx.ride.session.phase === 'Active';
    // Only a new position or phase moves the anchor; repeated frames leave the position counted on alone.
    // A repeated frame leaves a still picture alone.
    if (!anchor || anchor.pos !== r.pos_m || anchor.active !== rideActive) {
      const receivedAt = performance.now();
      let offset = anchor && track ? shownPos(receivedAt) - r.pos_m : 0;
      if (Math.abs(offset) > MAX_CATCH_UP_M) offset = 0;
      anchor = { pos: r.pos_m, mps: Math.max(0, r.speed_kmh / 3.6), receivedAt, active: rideActive, offset };
      start();
    }
    anchor.mps = Math.max(0, r.speed_kmh / 3.6);
  }

  function setActive(on) {
    if (on === active) return;
    active = on;
    if (on) {
      document.addEventListener('visibilitychange', onVisibility);
      observer.observe(mapNode);
      if (!map) ensureMap();
      else if (mapNode.clientWidth > 0 && mapNode.clientHeight > 0) map.resize();
      bearing = null;
      restUntil = 0;
      start();
    } else {
      document.removeEventListener('visibilitychange', onVisibility);
      observer.disconnect();
      stop();
    }
  }

  /** Frees the map and its WebGL context when the ride screen goes; MapLibre's window listeners keep it alive otherwise. */
  function destroy() {
    destroyed = true;
    setActive(false);
    if (map) map.remove();
    map = null;
    loaded = false;
  }

  return { node, hintsHome, update, setTrack, setActive, setZoom, destroy };
}
