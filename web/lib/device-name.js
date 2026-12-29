// Name of the connected ergometer, from the id it reports.

const MODELS = new Map([
  ['AX1S', 'AX1'],
  ['SD4S0441', 'Ergoracer GT'],
]);

/** "Kettler AX1"; an unknown device shows its id, without a connected device just "Kettler". */
export function deviceName(view) {
  const id = view && view.connected ? view.device_id : null;
  return id ? `Kettler ${MODELS.get(id) ?? id}` : 'Kettler';
}
