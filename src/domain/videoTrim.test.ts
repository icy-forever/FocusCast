import { expect, it } from 'vitest';
import { createTimeMapper } from './timeMapper';
import { trimSourceAt } from './videoTrim';

it('maps drift along edited time and lets edge handles recover previously trimmed footage', () => {
  const time = createTimeMapper(16, [{ start: 0, end: 2 }, { start: 5, end: 7 }, { start: 13, end: 16 }], [{ start: 2, end: 5, speed: 2 }]);
  const total = time.totalOutput();
  expect(trimSourceAt(time,'start',0)).toBe(2);
  expect(trimSourceAt(time,'start',.75)).toBe(3.5);
  expect(trimSourceAt(time,'start',-.75)).toBe(.5);
  expect(trimSourceAt(time,'end',total)).toBe(13);
  expect(trimSourceAt(time,'end',total - 1)).toBe(12);
  expect(trimSourceAt(time,'end',total + 1)).toBe(14);
  expect(trimSourceAt(time,'start',total * 100)).toBeLessThan(13);
  expect(trimSourceAt(time,'end',-500)).toBeGreaterThan(2);
  const all = createTimeMapper(1,[{start:0,end:1}],[]);
  expect(trimSourceAt(all,'start',0)).toBeUndefined();
  expect(trimSourceAt(time,'end',NaN)).toBeUndefined();
});
