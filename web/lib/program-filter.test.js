import { test } from 'node:test';
import assert from 'node:assert/strict';
import { programOf, programOptions, filterRides, effectiveFilter, loadFilter, saveFilter } from './program-filter.js';

const rides = [
  { id: 1, program_id: 5, program_name: 'Berg 3' },
  { id: 2, program_id: null, program_name: null },
  { id: 3, program_id: 5, program_name: 'Berg 3' },
  { id: 4, program_id: 6, program_name: 'Intervall' },
  { id: 5, program_id: null, program_name: null },
  { id: 6, program_id: 5, program_name: 'Berg 3' },
  { id: 7, program_id: null, program_name: 'Gelöscht' },
];

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, v) };
}

test('programOf keys a ride by its program id, else by name, a free ride as „Frei“', () => {
  assert.equal(programOf({ program_id: 5, program_name: 'Berg 3' }), 'id:5');
  assert.equal(programOf({ program_id: null, program_name: 'Gelöscht' }), 'Gelöscht');
  assert.equal(programOf({ program_id: null, program_name: null }), 'Frei');
});

test('programOptions counts and sorts by count, then name', () => {
  assert.deepEqual(programOptions(rides), [
    { key: 'id:5', name: 'Berg 3', count: 3 },
    { key: 'Frei', name: 'Frei', count: 2 },
    { key: 'Gelöscht', name: 'Gelöscht', count: 1 },
    { key: 'id:6', name: 'Intervall', count: 1 },
  ]);
  const ab = [{ program_id: 2, program_name: 'B' }, { program_id: 1, program_name: 'A' }];
  assert.deepEqual(programOptions(ab).map((o) => o.name), ['A', 'B']);
  assert.deepEqual(programOptions([]), []);
});

test('a renamed program is one entry under its current name', () => {
  const renamed = [
    { program_id: 5, program_name: 'Neuer Name' },
    { program_id: 5, program_name: 'Neuer Name' },
  ];
  assert.deepEqual(programOptions(renamed), [{ key: 'id:5', name: 'Neuer Name', count: 2 }]);
});

test('filterRides keeps the program’s rides, null keeps all', () => {
  assert.deepEqual(filterRides(rides, 'id:5').map((r) => r.id), [1, 3, 6]);
  assert.deepEqual(filterRides(rides, 'Frei').map((r) => r.id), [2, 5]);
  assert.deepEqual(filterRides(rides, 'Gelöscht').map((r) => r.id), [7]);
  assert.equal(filterRides(rides, null), rides);
});

test('effectiveFilter drops a program none of the rides has', () => {
  assert.equal(effectiveFilter(rides, 'id:6'), 'id:6');
  assert.equal(effectiveFilter(rides, 'id:99'), null);
  assert.equal(effectiveFilter(rides, null), null);
});

test('the filter is remembered per rider', () => {
  const storage = memoryStorage();
  assert.equal(loadFilter(1, storage), null);
  saveFilter(1, 'id:5', storage);
  assert.equal(loadFilter(1, storage), 'id:5');
  assert.equal(loadFilter(2, storage), null);
  saveFilter(1, null, storage);
  assert.equal(loadFilter(1, storage), null);
});

test('loadFilter survives malformed or missing storage', () => {
  const storage = memoryStorage();
  storage.setItem('kettler.program_filter', 'kaputt');
  assert.equal(loadFilter(1, storage), null);
  assert.equal(loadFilter(1, undefined), null);
});
