import type { TimeMapper } from '../../domain/timeMapper';

export type ManualMark = { readonly id: string; readonly t: number; readonly label: string };
export type VisibleMark = ManualMark & { readonly output: number };

/** Stored marks are immutable source-time positions. Cutting hides them without destroying them. */
export function visibleMarks(marks: readonly ManualMark[], time: TimeMapper): VisibleMark[] {
  return marks.flatMap((mark) => {
    const output = time.toOutput(mark.t);
    return output === null ? [] : [{ ...mark, output }];
  }).sort((a, b) => a.output - b.output || a.t - b.t);
}

export function groupMarks(marks: readonly VisibleMark[], total: number, axisWidth: number): VisibleMark[][] {
  const gap = Math.max(0, total) * 15 / Math.max(1, axisWidth);
  const groups: VisibleMark[][] = [];
  for (const mark of marks) {
    const current = groups.at(-1);
    if (current && mark.output - current[0]!.output < gap) current.push(mark);
    else groups.push([mark]);
  }
  return groups;
}

/** Use a dead zone so smooth playback does not horizontally scroll every frame. */
export function followScroll(head: number, left: number, width: number, maximum: number): number {
  if (width <= 0 || maximum <= 0) return 0;
  if (head >= left + width * .12 && head <= left + width * .9) return left;
  return Math.max(0, Math.min(maximum, head - .33 * width));
}
