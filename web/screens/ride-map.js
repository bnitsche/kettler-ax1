// Ride view "Karte" (spec 4.3): the GPX track on OpenStreetMap, the whole route grey, the ridden part blue, a dot
// at the position. The map follows the dot; after the rider moved or zoomed it themself it rests for 10 s first.
// Leaflet (web/vendor/leaflet) is loaded on first use only, so rides without a route never fetch it.

import { el } from '../lib/dom.js';

const LEAFLET_JS = 'vendor/leaflet/leaflet.js';
const LEAFLET_CSS = 'vendor/leaflet/leaflet.css';
const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const FOLLOW_ZOOM = 15;
const MAX_ZOOM = 19;
// After the rider's own dragging or zooming the map stays where it is this long.
const REST_MS = 10000;
const GREY = '#8a929c';
const BLUE = '#3b8cff';

let leafletLoad = null;

/** Injects the Leaflet script and stylesheet once; resolves to `L`, rejects when the script cannot be loaded. */
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (!leafletLoad) {
    leafletLoad = new Promise((resolve, reject) => {
      document.head.append(el('link', { rel: 'stylesheet', href: LEAFLET_CSS }));
      const script = el('script', { src: LEAFLET_JS });
      script.onload = () => resolve(window.L);
      script.onerror = () => { leafletLoad = null; script.remove(); reject(new Error('leaflet')); };
      document.head.append(script);
    });
  }
  return leafletLoad;
}

/** Latitude/longitude at `d` metres along the track, interpolated between the steps. */
function latLngAt(track, d) {
  const n = track.lat.length;
  if (n === 0) return null;
  const pos = Math.min(Math.max(d, 0), track.length) / track.step;
  const i = Math.min(Math.max(n - 2, 0), Math.floor(pos));
  if (n === 1) return [track.lat[0], track.lon[0]];
  const f = pos - i;
  return [track.lat[i] + (track.lat[i + 1] - track.lat[i]) * f, track.lon[i] + (track.lon[i + 1] - track.lon[i]) * f];
}

/** The map view: `{ node, hintsHome, update(ctx), setTrack(track), setActive(on) }`. */
export function mapView() {
  const mapNode = el('div', { class: 'mv-map' });
  const hintsHome = el('div', { class: 'mv-hints' });
  const note = el('div', { class: 'mv-note', hidden: true }, 'Karte nicht verfügbar');
  const node = el('div', { class: 'alt-view map-view' }, mapNode, hintsHome, note);

  let track = null;
  let ride = null;
  let active = false;
  let L = null;
  let map = null;
  let whole = null;
  let done = null;
  let dot = null;
  let doneIndex = -1;
  let restUntil = 0;
  let loading = false;

  /** Builds the map once Leaflet is there; the track layers are (re)built by `draw`. */
  function build() {
    map = L.map(mapNode, { zoomControl: true, attributionControl: true, zoomSnap: 1 });
    L.tileLayer(TILES, {
      maxZoom: MAX_ZOOM,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap-Mitwirkende</a>',
    }).addTo(map);
    map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
    map.setView([0, 0], 2);
    // Own dragging, zooming or wheel use pauses the following; programmatic moves do not come through these.
    const rest = () => { restUntil = Date.now() + REST_MS; };
    for (const ev of ['pointerdown', 'wheel', 'touchstart', 'dblclick']) mapNode.addEventListener(ev, rest, { passive: true });
    mapNode.addEventListener('keydown', rest);
    map.on('dragstart', rest);
    map.on('zoomstart', () => { if (!following) rest(); });
  }
  // True while the map moves itself, so its own zoom/pan is not taken for the rider's.
  let following = false;

  function ensureMap() {
    if (map || loading) return;
    loading = true;
    loadLeaflet().then((lib) => {
      loading = false;
      L = lib;
      note.hidden = true;
      build();
      track && trackLayers();
      if (active) show();
    }, () => {
      loading = false;
      note.hidden = false;
    });
  }

  /** The grey whole route, the blue ridden part and the dot for the current track. */
  function trackLayers() {
    for (const layer of [whole, done, dot]) if (layer) layer.remove();
    whole = done = dot = null;
    doneIndex = -1;
    if (!map || !track || track.lat.length === 0) return;
    const pts = track.lat.map((la, i) => [la, track.lon[i]]);
    whole = L.polyline(pts, { color: GREY, weight: 5, opacity: 0.9, interactive: false }).addTo(map);
    done = L.polyline([], { color: BLUE, weight: 6, opacity: 1, interactive: false }).addTo(map);
    dot = L.circleMarker(pts[0], { radius: 9, color: '#fff', weight: 3, fillColor: BLUE, fillOpacity: 1, interactive: false }).addTo(map);
    if (active) { map.invalidateSize(); map.fitBounds(whole.getBounds(), { animate: false }); }
    draw();
  }

  /** Moves the dot and the ridden line to the current position and, unless the rider is looking around, the map. */
  function draw() {
    if (!map || !track || !dot || !ride || !ride.session.route) return;
    const pos = ride.session.route.pos_m;
    const at = latLngAt(track, pos);
    if (!at) return;
    dot.setLatLng(at);
    const index = Math.floor(Math.min(Math.max(pos, 0), track.length) / track.step);
    if (index !== doneIndex) {
      doneIndex = index;
      const pts = [];
      for (let i = 0; i <= index && i < track.lat.length; i++) pts.push([track.lat[i], track.lon[i]]);
      pts.push(at);
      done.setLatLngs(pts);
    } else {
      const pts = done.getLatLngs();
      pts[pts.length - 1] = L.latLng(at);
      done.setLatLngs(pts);
    }
    if (active && Date.now() >= restUntil) {
      following = true;
      map.setView(at, FOLLOW_ZOOM, { animate: false });
      following = false;
    }
  }

  function show() {
    map.invalidateSize();
    restUntil = 0;
    if (ride && ride.session.route && track) draw();
    else if (whole) map.fitBounds(whole.getBounds(), { animate: false });
  }

  function setTrack(t) {
    track = t && t.lat && t.lat.length ? t : null;
    trackLayers();
  }

  function update(ctx) {
    ride = ctx.ride;
    draw();
  }

  function setActive(on) {
    if (on === active) return;
    active = on;
    if (!on) return;
    if (map) show();
    else ensureMap();
  }

  return { node, hintsHome, update, setTrack, setActive };
}
