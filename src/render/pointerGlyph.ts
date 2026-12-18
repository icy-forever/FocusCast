import type { CursorGlyph } from '../domain/pointerAppearance';
import type { Point } from '../domain/coords';

export const GLYPH_SIZE = 48;
export const GLYPH_ORIGIN = GLYPH_SIZE / 4;

/** Original vectors in logical pixels about their intended tip/center. */
export const POINTER_PATHS: Readonly<Record<CursorGlyph, string>> = {
  arrow: 'M0 0L0 23L5.9 17.1L9.6 25.1L13.5 23.3L9.9 15.6L18.9 15.3Z',
  dart: 'M0 0L19 14.6L10.6 14.6L13.4 22.5L9.1 24.2L6.25 16.2L1.7 21.1Z',
  dot: 'M5.5 0A5.5 5.5 0 1 1 -5.5 0A5.5 5.5 0 1 1 5.5 0Z',
  ring: 'M8.2 0A8.2 8.2 0 1 1 -8.2 0A8.2 8.2 0 1 1 8.2 0ZM5.85 0A5.85 5.85 0 1 1 -5.85 0A5.85 5.85 0 1 1 5.85 0Z',
  ibeam: 'M-6-9L6-9L6-6.6H2V6.6H6V9H-6V6.6H-2V-6.6H-6Z',
  // The index-finger cap peaks at (0, 0), not at the middle of its raised finger.
  hand: 'M-2.8 20.286L-5.8 12.286Q-4.8 10.286 -1.8 13.286V2.286Q-.8 -1.714 2.2 1.286V9.286Q4.2 6.286 6.2 9.286Q8.2 7.286 10.2 10.286Q13.2 9.286 14.2 11.286V17.286Q14.2 21.286 10.2 24.286H1.2Z',
  resize: 'M-10 0L-5-5V-2H5V-5L10 0L5 5V2H-5V5Z',
  wait: 'M0-10A10 10 0 1 0 10 0H6A6 6 0 1 1 0-6Z',
};

export function glyphHotspotUv(hotspot: Readonly<Point>): [number, number] {
  return [(GLYPH_ORIGIN + hotspot.x) / GLYPH_SIZE, (GLYPH_ORIGIN + hotspot.y) / GLYPH_SIZE];
}
