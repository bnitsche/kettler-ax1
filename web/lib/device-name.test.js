import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceName } from './device-name.js';

test('deviceName shows the model of a known device', () => {
  assert.equal(deviceName({ connected: true, device_id: 'AX1S' }), 'Kettler AX1');
  assert.equal(deviceName({ connected: true, device_id: 'SD4S0441' }), 'Kettler Ergoracer GT');
});

test('deviceName shows the id of an unknown device', () => {
  assert.equal(deviceName({ connected: true, device_id: 'XY12' }), 'Kettler XY12');
  assert.equal(deviceName({ connected: true, device_id: 'constructor' }), 'Kettler constructor');
});

test('deviceName is neutral without a connected device or an id', () => {
  assert.equal(deviceName(null), 'Kettler');
  assert.equal(deviceName({ connected: false, device_id: null }), 'Kettler');
  assert.equal(deviceName({ connected: false, device_id: 'AX1S' }), 'Kettler');
  assert.equal(deviceName({ connected: true, device_id: null }), 'Kettler');
});
