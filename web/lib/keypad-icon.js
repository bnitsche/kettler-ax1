// The Kettler handlebar keypad ("Bedienteil") as a small icon: an upright oval cut into four keys
// by a cross, each key with a triangle pointing outward (cut out, evenodd).

import { svgEl } from './chart-dom.js';

const KEYS = [
  'M12 10.16L6.41 4.58A7.9 10.5 0 0 1 17.59 4.58ZM12 2.92L14.3 6.9L9.7 6.9Z',
  'M13.84 12L18.92 6.92A7.9 10.5 0 0 1 18.92 17.08ZM19.62 12L15.64 14.3L15.64 9.7Z',
  'M12 13.84L17.59 19.42A7.9 10.5 0 0 1 6.41 19.42ZM12 21.08L9.7 17.1L14.3 17.1Z',
  'M10.16 12L5.08 17.08A7.9 10.5 0 0 1 5.08 6.92ZM4.38 12L8.36 9.7L8.36 14.3Z',
];

/** A 24×24 keypad icon in the current text colour; sized by the caller's CSS. */
export function keypadIcon(cls = 'keypad-ico') {
  const icon = svgEl('svg', { class: cls, viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  for (const d of KEYS) icon.append(svgEl('path', { d }));
  return icon;
}
