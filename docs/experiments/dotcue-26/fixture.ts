// Self-generated, anonymous, deterministic desktop actions. Not a captured input log.
import type { InputEvent, Mods } from '../../../src/domain/input/events';
import type { Point } from '../../../src/domain/layout';

export const duration = 14;
export const frameSize = { width: 1280, height: 720 };
export const crop = { left: 0, right: 0, top: 0, bottom: 0 };
export type Surface = 'editor' | 'settings' | 'settings-scrolled' | 'peer';
export type Boundary = { t: number; surface: Surface | null; cause: 'verified' | 'switch' | 'scroll' | 'uncertain' };
/** Optional independently verified surface continuity, NOT a FocusCast input event. */
export const boundaries: readonly Boundary[] = [
  { t: 0, surface: 'editor', cause: 'verified' },
  { t: 1.14, surface: 'settings', cause: 'switch' },
  { t: 5.15, surface: null, cause: 'scroll' },
  { t: 5.85, surface: 'settings-scrolled', cause: 'verified' },
  { t: 7.65, surface: null, cause: 'uncertain' },
  { t: 8.05, surface: 'peer', cause: 'switch' },
  { t: 10.2, surface: 'editor', cause: 'switch' },
  // Same window identity as the opening frame, but NOT label/position continuity.
] as const;

export const edits = {
  cuts: [{ id: 'cut-1', start: 5.95, end: 6.5 }],
  speeds: [{ id: 'speed-1', start: 1.4, end: 4.4, speed: 2 }],
} as const;

export type Operation = { id: string; label: string; t: number; x: number; y: number };
export const operations: readonly Operation[] = [
  { id: 'settings', label: '打开设置', t: 1.03, x: .83, y: .18 },
  { id: 'option-1', label: '第一次点选', t: 1.82, x: .37, y: .34 },
  { id: 'option-2', label: '第二次点选', t: 2.13, x: .37, y: .34 },
  { id: 'option-3', label: '第三次点选', t: 2.56, x: .37, y: .34 },
  { id: 'input', label: '输入文字', t: 3.31, x: .43, y: .56 },
  { id: 'removed', label: '已剪掉的点击', t: 6.22, x: .37, y: .34 },
  { id: 'after-scroll', label: '滚动后的新内容', t: 6.84, x: .37, y: .34 },
  { id: 'drag', label: '开始长拖动', t: 8.52, x: .18, y: .28 },
  { id: 'return', label: '返回编辑器后定位', t: 10.64, x: .83, y: .18 },
] as const;

const mods: Mods = { ctrl: false, alt: false, shift: false, meta: false };
const points = [
  [0.1, .28, .29], [.87, .81, .19], [1.5, .38, .34], [2.96, .46, .49],
  [3.46, .45, .55], [3.95, .90, .83], [4.42, .81, .77],
  [5.04, .80, .65], [5.28, .84, .80], [5.48, .13, .86], [5.74, .74, .82],
  [6.47, .38, .34], [7.28, .13, .91], [7.88, .87, .82], [8.25, .2, .29],
  [8.62, .24, .33], [8.82, .37, .45], [9.02, .56, .57], [9.22, .71, .66], [9.45, .88, .78],
  [9.58, .89, .80], [10.15, .85, .78], [10.38, .83, .24], [11.2, .36, .67], [13.6, .36, .67],
] as const;
export const events: readonly InputEvent[] = ([
  ...points.map(([t, x, y]) => ({ t, type: 'move', x, y, outside: false } as const)),
  ...operations.flatMap(({ id, t, x, y }): InputEvent[] => [
    { t, type: 'down', button: 'left', x, y, outside: false },
    id === 'drag'
      ? { t: 9.46, type: 'up', button: 'left', x: .88, y: .78, outside: false }
      : { t: t + .06, type: 'up', button: 'left', x, y, outside: false },
  ]),
  ...[3.62, 3.85, 4.13, 4.34].flatMap((t): InputEvent[] => [
    { t, type: 'key', action: 'down', code: 'SyntheticKey', mods },
    { t: t + .05, type: 'key', action: 'up', code: 'SyntheticKey', mods },
  ]),
  { t: 5.15, type: 'wheel', x: .8, y: .7, dx: 0, dy: 180, outside: false },
  { t: 5.43, type: 'wheel', x: .2, y: .8, dx: 0, dy: 140, outside: false },
  // Same rectangle does not prove same window/content; true switch is in optional cue stream.
  { t: 0, type: 'windowRect', x: 0, y: 0, w: 1280, h: 720 },
  { t: 7.66, type: 'windowRect', x: 200, y: 60, w: 1280, h: 720 },
] satisfies InputEvent[]).sort((a, b) => a.t - b.t);

export type Task = {
  id: string; label: string; at: number; point: Point; expected: string | null;
};
export const tasks: readonly Task[] = [
  { id: 'open', label: '打开设置', at: 1.12, point: { x: .83, y: .18 }, expected: 'settings' },
  { id: 'first', label: '重复落点：第一次', at: 4.55, point: { x: .37, y: .34 }, expected: 'option-1' },
  { id: 'second', label: '重复落点：第二次', at: 4.55, point: { x: .37, y: .34 }, expected: 'option-2' },
  { id: 'third', label: '重复落点：第三次', at: 4.55, point: { x: .37, y: .34 }, expected: 'option-3' },
  { id: 'input', label: '输入框', at: 4.55, point: { x: .43, y: .56 }, expected: 'input' },
  { id: 'scroll', label: '滚动失稳，不应贴旧按钮', at: 5.45, point: { x: .37, y: .34 }, expected: null },
  { id: 'trim', label: '删去的落点不能定位', at: 6.6, point: { x: .37, y: .34 }, expected: null },
  { id: 'new-content', label: '滚动后确认的新落点', at: 7.2, point: { x: .37, y: .34 }, expected: 'after-scroll' },
  { id: 'unconfirmed', label: '信号不足', at: 7.87, point: { x: .37, y: .34 }, expected: null },
  { id: 'peer', label: '新窗长拖动', at: 9.55, point: { x: .18, y: .28 }, expected: 'drag' },
  { id: 'return', label: '返回编辑器后区分旧设置', at: 10.91, point: { x: .83, y: .18 }, expected: 'return' },
] as const;

export type Goal = { id: string; from: number; to: number; points: readonly Point[]; maxDrift?: number };
export const goals: readonly Goal[] = [
  { id: 'settings-menu', from: 1.08, to: 1.40, points: [{ x: .83, y: .18 }, { x: .56, y: .42 }] },
  { id: 'dense-clicks', from: 1.81, to: 2.68, points: [{ x: .37, y: .34 }] },
  { id: 'typing', from: 3.62, to: 4.43, points: [{ x: .43, y: .56 }], maxDrift: .09 },
  { id: 'drag', from: 8.53, to: 9.45, points: [{ x: .18, y: .28 }, { x: .88, y: .78 }] },
  { id: 'return-wide', from: 10.2, to: 10.50, points: [{ x: .06, y: .06 }, { x: .94, y: .94 }] },
] as const;
