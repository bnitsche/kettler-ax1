import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outcomeText, groupChecks, cueToSpeak, formatTestTime } from './functest.js';

test('outcomeText names the four outcomes in German', () => {
  assert.equal(outcomeText('passed'), 'bestanden');
  assert.equal(outcomeText('failed'), 'nicht bestanden');
  assert.equal(outcomeText('measured'), 'gemessen');
  assert.equal(outcomeText('not_checked'), 'nicht geprüft');
});

test('groupChecks keeps the order of first appearance', () => {
  const checks = [
    { group: 'Verbinden', label: 'CM', outcome: 'passed', detail: '' },
    { group: 'Software steuert', label: '100 W', outcome: 'passed', detail: '' },
    { group: 'Verbinden', label: 'ID', outcome: 'measured', detail: 'AX1S' },
    { group: 'Software steuert', label: '150 W', outcome: 'failed', detail: '' },
    { group: 'Ende', label: 'Minimum', outcome: 'passed', detail: '' },
  ];
  const groups = groupChecks(checks);
  assert.deepEqual(groups.map((g) => g.group), ['Verbinden', 'Software steuert', 'Ende']);
  assert.deepEqual(groups[0].checks.map((c) => c.label), ['CM', 'ID']);
  assert.deepEqual(groups[1].checks.map((c) => c.label), ['100 W', '150 W']);
  assert.deepEqual(groupChecks([]), []);
});

test('cueToSpeak speaks only a new cue', () => {
  assert.equal(cueToSpeak(3, { cue: 3, instruction: 'Gleichmäßig weitertreten.' }), null);
  assert.equal(cueToSpeak(3, { cue: 4, instruction: 'Tritt wieder.' }), 'Tritt wieder.');
  assert.equal(cueToSpeak(null, { cue: 0, instruction: 'Fang an zu treten.' }), 'Fang an zu treten.');
  assert.equal(cueToSpeak(3, null), null);
  assert.equal(cueToSpeak(3, undefined), null);
});

test('formatTestTime writes the local date and time', () => {
  assert.equal(formatTestTime(new Date(2026, 10, 9, 18, 30).getTime()), '09.11.2026 18:30');
  assert.equal(formatTestTime(new Date(2027, 0, 3, 7, 5).getTime()), '03.01.2027 07:05');
});
