// Program filter shared by Verlauf and Statistik: which program's rides to show, remembered per rider.

const STORAGE_KEY = 'kettler.program_filter';

/**
 * The key a ride counts under: its program's id, so a renamed program stays one entry. Rides
 * without a reference (free rides, deleted programs) count under their name, a free ride as „Frei“.
 */
export const programOf = (r) => (r.program_id != null ? `id:${r.program_id}` : r.program_name || 'Frei');

/** The programs among the rides with their ride counts, most ridden first, then by name. */
export function programOptions(rides) {
  const options = new Map();
  for (const r of rides) {
    const key = programOf(r);
    const option = options.get(key) || { key, name: r.program_name || 'Frei', count: 0 };
    option.count += 1;
    options.set(key, option);
  }
  return [...options.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'de'));
}

/** The rides of `program` (a key of `programOf`); null means all. */
export function filterRides(rides, program) {
  return program == null ? rides : rides.filter((r) => programOf(r) === program);
}

/** The filter to apply: a program none of the rides has (any longer) means all. */
export function effectiveFilter(rides, program) {
  return program != null && rides.some((r) => programOf(r) === program) ? program : null;
}

const defaultStorage = () => {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
};

/** The remembered program for this rider; one saved for another rider means all. */
export function loadFilter(personId, storage = defaultStorage()) {
  try {
    const data = JSON.parse(storage.getItem(STORAGE_KEY));
    return data && data.person_id === personId && typeof data.program === 'string' ? data.program : null;
  } catch {
    return null;
  }
}

export function saveFilter(personId, program, storage = defaultStorage()) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ person_id: personId, program }));
  } catch {
    // Private mode or storage disabled: the choice is only kept for this page.
  }
}
