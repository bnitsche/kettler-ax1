// Pure helpers for the ride history screens.

/**
 * State of a ride for the badge. `liveRideId` is the id of the ride the live view reports (or null),
 * `liveKnown` tells whether any live frame was received yet.
 * 'aborted' only when a live frame was seen and does not show this ride.
 */
export function rideState(summary, liveRideId, liveKnown) {
  if (summary.finished) return 'finished';
  if (!liveKnown) return 'unknown';
  return liveRideId === summary.id ? 'running' : 'aborted';
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Loads a ride detail with `load()` and, while its summary is not finished yet (the server
 * writes it right after the ride ends), retries up to `retries` times every `delayMs`.
 * Returns the last detail; errors are passed on.
 */
export async function loadFinished(load, { retries = 5, delayMs = 300, sleep = wait } = {}) {
  let detail = await load();
  for (let i = 0; i < retries && !detail.summary.finished; i++) {
    await sleep(delayMs);
    detail = await load();
  }
  return detail;
}

/** Where "Zurück" leads from a ride detail: to the Statistik page when it was opened from there. */
export function backTarget(hash) {
  if (hash.startsWith('#/stats')) return { href: '#/stats', text: 'Zurück zur Statistik' };
  return { href: '#/history', text: 'Zurück zum Verlauf' };
}

// A route ride counts as complete when it got within this many metres of the end (samples are sparse).
const COMPLETE_TOLERANCE_M = 25;

/**
 * Figures of a route ride for the detail page, or null for rides without a route.
 * `km` is the ridden (virtual) distance, `of` the route length, `avgKmh` the average speed over the ride time.
 */
export function routeSummary(detail) {
  const route = detail.route;
  if (!route) return null;
  const s = detail.summary;
  const avg = s.ride_secs > 0 ? (s.distance_m / s.ride_secs) * 3.6 : 0;
  return {
    km: s.distance_m / 1000,
    of: route.length_m / 1000,
    gain: s.elevation_gain_m,
    avgKmh: Math.round(avg * 10) / 10,
    complete: route.reached_m >= route.length_m - COMPLETE_TOLERANCE_M,
  };
}
