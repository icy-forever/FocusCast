import type { AspectLock } from '../../shared/capture';

/** Chip labels for the aspect locks (Requirement 1.3). */
export const ASPECT_LABELS: Readonly<Record<AspectLock, string>> = Object.freeze({
  '16:9': '16:9',
  '9:16': '9:16',
  '1:1': '1:1',
  '4:3': '4:3',
  free: '自由',
});
