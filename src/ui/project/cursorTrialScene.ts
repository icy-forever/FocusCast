import { buildCursorTrack } from '../../domain/cursorTrack';
import type { InputEvent } from '../../domain/input/events';
import { createDefaultProject, type Style } from '../../domain/model';
import { buildPointerEffects } from '../../domain/pointerEffects';
import { createTimeMapper } from '../../domain/timeMapper';
import { buildProjectScene } from '../../render/projectScene';
import type { FrameContext } from '../../render/types';

export const TRIAL_DURATION = 5;
export const TRIAL_FRAME = { width: 480, height: 240 } as const;
export type TrialTone = 'paper' | 'graphite';

const move = (t: number, x: number, y: number): InputEvent => ({ type: 'move', t, x, y, outside: false });
const press = (type: 'down' | 'up', t: number, x: number, y: number): InputEvent => ({ type, t, x, y, outside: false, button: 'left' });

const LOOP: readonly InputEvent[] = [
  move(0, 0.19, 0.78), move(.64, .21, .72), move(.68, .36, .58), move(.72, .56, .48),
  { type: 'cursorShape', t: .84, shape: 'hand' },
  move(.85, .71, .385), press('down', 1.02, .71, .385), press('up', 1.23, .71, .385),
  { type: 'cursorShape', t: 1.36, shape: 'arrow' },
  move(1.51, .64, .48), move(1.55, .44, .58), move(1.59, .32, .64),
  press('down', 1.78, .32, .64),
  move(1.91, .33, .64), move(1.95, .42, .64), move(1.99, .51, .64), move(2.10, .65, .64), move(2.13, .72, .64),
  press('up', 2.25, .72, .64),
  move(2.54, .68, .72), move(2.58, .56, .74),
  { type: 'wheel', t: 2.77, x: .56, y: .74, outside: false, dx: 0, dy: 120 },
  { type: 'wheel', t: 2.92, x: .56, y: .74, outside: false, dx: 0, dy: 120 },
  { type: 'cursorShape', t: 3.04, shape: 'ibeam' },
  move(3.17, .51, .55), move(3.24, .38, .375), move(3.28, .25, .38),
  press('down', 3.43, .25, .38), press('up', 3.61, .25, .38),
  { type: 'cursorShape', t: 4.34, shape: 'arrow' },
  move(4.51, .175, .57), move(4.55, .19, .68), move(4.59, .19, .78),
];

export function createCursorTrialScene(smoothing: number, idleSeconds: number) {
  const project = createDefaultProject({ sourceFrame: TRIAL_FRAME, duration: TRIAL_DURATION,
    media: { screen: 'synthetic' }, inputLogRef: 'synthetic' });
  const { style } = project;
  style.aspect = 'original';
  style.background = { type: 'solid', color: '#181A17' };
  style.frame.padding = 0; style.frame.cornerRadius = 0; style.frame.shadow.opacity = 0;
  style.motionBlur.enabled = false; style.cursor.smoothing = smoothing; style.cursor.idleHide.seconds = idleSeconds;
  return buildProjectScene(project, LOOP);
}

/** The live pad recalculates only a bounded, tiny transient track, not the open project. */
const LIVE_SPAN = 1.5;
const LIVE_TIME = createTimeMapper(LIVE_SPAN + .01, [], []);
export type PadEvent = Extract<InputEvent, { outside: boolean }>;
export interface LivePadHistory {
  readonly recent: PadEvent[];
  before: PadEvent | undefined;
  heldBefore: Extract<PadEvent, { button: 'left' | 'right' | 'middle' }> | undefined;
}
export function appendPadEvent(history: LivePadHistory, event: PadEvent) {
  history.recent.push(event);
  trimPadHistory(history, event.t - LIVE_SPAN);
}

function trimPadHistory(history: LivePadHistory, start: number) {
  const { recent } = history;
  while (recent.length && (recent[0]!.t < start || recent.length > 128)) {
    const old = recent.shift()!;
    if (old.type === 'down') history.heldBefore = old;
    if (old.type === 'up') history.heldBefore = undefined;
    history.before = old;
  }
}

export function livePadFrame(base: FrameContext, now: number, history: LivePadHistory, style: Style): FrameContext {
  const start = now - LIVE_SPAN;
  trimPadHistory(history, start);
  const prior = history.heldBefore ?? history.before;
  const events: InputEvent[] = [
    ...(prior ? [{ ...prior, t: 0, type: 'move' as const }] : []),
    ...(history.heldBefore && history.before ? [{ ...history.heldBefore, ...history.before, type: 'down' as const,
      t: 0, button: history.heldBefore.button }] : []),
    ...history.recent.map((e) => ({ ...e, t: Math.max(0, e.t - start) })),
  ];
  // Direct manipulation should not fade while a user holds a motionless pointer over the pad.
  const cursor = { ...style.cursor, idleHide: { ...style.cursor.idleHide, enabled: false } };
  const track = buildCursorTrack(events, { duration: LIVE_SPAN + .01, frameSize: TRIAL_FRAME, smoothing: cursor.smoothing });
  const pointer = buildPointerEffects(events, track, {
    style: { cursor, clickEffect: style.clickEffect, spotlight: { ...style.spotlight, enabled: false } },
    crop: base.crop, croppedSize: TRIAL_FRAME, segments: [], time: LIVE_TIME,
  }).at(LIVE_SPAN);
  return { ...base, pointer };
}

export function trialPhase(t: number): string {
  if (t >= 2.73 && t < 3.13) return '滚轮';
  if (t >= 1.78 && t < 2.25) return '拖动';
  if (t >= 1.02 && t < 1.23 || t >= 3.43 && t < 3.61) return '按压';
  if (t >= .85 && t < 1.02 || t >= 3.62 && t < 4.34 || t >= 4.68) return '急停';
  return '移动';
}

/** Small synthetic workspace; never reads project media, session state or real devices. */
export function trialSlate(tone: TrialTone): OffscreenCanvas {
  const slate = new OffscreenCanvas(TRIAL_FRAME.width, TRIAL_FRAME.height);
  const ctx = slate.getContext('2d');
  if (!ctx) throw new Error('No canvas for the cursor trial');
  const light = tone === 'paper';
  ctx.fillStyle = light ? '#ECE9DE' : '#222624';
  ctx.fillRect(0, 0, 480, 240);
  ctx.fillStyle = light ? '#F9F7EF' : '#303531';
  ctx.fillRect(8, 8, 464, 35);
  ctx.fillStyle = light ? '#4D5149' : '#B7BDB4';
  ctx.font = '12px monospace';
  ctx.fillText(light ? 'DOCS / Reading settings' : 'INDEX.TS / Input handlers', 24, 30);
  ctx.font = '10px monospace';
  ctx.fillText('SYNTHETIC', 390, 30);
  ctx.fillStyle = light ? '#F9F7F0' : '#181B19';
  ctx.fillRect(30, 58, 420, 152);
  ctx.strokeStyle = light ? '#BABAAF' : '#545C54';
  ctx.lineWidth = 1; ctx.strokeRect(30.5, 58.5, 419, 151);
  ctx.fillStyle = light ? '#292D25' : '#E7EAE1';
  ctx.font = '600 16px sans-serif';
  ctx.fillText(light ? 'Display options' : 'function replay()', 43, 84);
  ctx.font = '12px monospace';
  ctx.fillText(light ? 'Auto focus · 60 fps' : '  const frame = sample(t);', 43, 104);
  ctx.fillStyle = light ? '#E9D4C0' : '#433028'; ctx.fillRect(299, 80, 88, 26);
  ctx.fillStyle = light ? '#603B23' : '#FFC1A3'; ctx.font = '600 12px sans-serif';
  ctx.fillText(light ? 'Settings' : 'Run tests', 313, 97);
  ctx.fillStyle = light ? '#D3D9CE' : '#47534B';
  ctx.fillRect(104, 148, 264, 12);
  ctx.strokeStyle = light ? '#7A8E7D' : '#97AD9B'; ctx.strokeRect(104.5, 148.5, 263, 11);
  ctx.fillStyle = light ? '#E0DDD2' : '#3D4340';
  ctx.fillRect(62, 178, 180, 4); ctx.fillRect(62, 188, 134, 4);
  ctx.fillStyle = light ? '#495146' : '#A8B3A8';
  ctx.font = '11px monospace'; ctx.fillText('drag / scroll', 277, 183);
  ctx.fillStyle = light ? '#64655C' : '#A0A79E';
  ctx.fillText('CURSOR PROBE', 23, 227);
  return slate;
}
