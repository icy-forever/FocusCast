import { expect, it } from 'vitest';
import { createTimeMapper } from './timeMapper';
import { splitVideo, videoClips } from './videoClips';

it('splits edited video at the intended source time and never changes rendered length until a clip is cut', () => {
  const t = createTimeMapper(10, [{ start: 2, end: 4 }], [{ start: 4, end: 6, speed: 2 }]);
  expect(t.totalOutput()).toBe(7);
  const split = splitVideo([], t, 2.5, 30);
  expect(split).toEqual([5]);
  expect(videoClips(split!, t)).toEqual([
    { start: 0, end: 5, visible: { start: 0, end: 2.5 } },
    { start: 5, end: 10, visible: { start: 2.5, end: 7 } },
  ]);
  expect(splitVideo(split!, t, 2.5, 30)).toBeUndefined();
  expect(splitVideo(split!, t, 2.5 + 1 / 120, 30)).toBeUndefined();
  expect(splitVideo(split!, t, 2, 30)).toBeUndefined();
  expect(splitVideo(split!, t, 0, 30)).toBeUndefined();
  expect(splitVideo(split!, t, 7, 30)).toBeUndefined();
  expect(splitVideo(split!, t, 1, 30)).toEqual([1, 5]);
});
