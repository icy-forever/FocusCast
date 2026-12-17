/**
 * Deterministic draw states for recorded pointers. Position and press/idle/tilt use Source_Time;
 * click ages use Output_Time. Raw keyboard/event metadata never reaches this module's output.
 */
import { captureToSource, type Crop, type Point, type Size } from './coords';
import type { CursorTrack } from './cursorTrack';
import type { CursorShape, InputEvent, MouseButton } from './input/events';
import type { DeepReadonly, Style, ZoomSegment } from './model';
import type { TimeMapper } from './timeMapper';
import { DEFAULT_PRESS, pickPointerStyle, resolveCursorAppearance, type CursorAppearance, type PointerStyle } from './pointerAppearance';

export interface CursorDraw {
  readonly position: Point;
  readonly movement: Point;
  readonly shape: CursorShape;
  readonly skin: Style['cursor']['style'];
  readonly appearance: CursorAppearance;
  readonly alpha: number;
  readonly tilt: number;
  readonly size: number;
}

export interface ClickDraw {
  readonly position: Point;
  readonly progress: number;
  readonly style: Exclude<Style['clickEffect']['style'], 'none'>;
  readonly color: string;
}

export interface SpotlightDraw {
  readonly position: Point;
  readonly radius: number;
  readonly opacity: number;
  readonly feather: number;
}

export interface PointerDrawStates {
  readonly cursor: CursorDraw | null;
  readonly clicks: readonly ClickDraw[];
  readonly spotlight: SpotlightDraw | null;
}

export interface TimedClick {
  readonly output: number;
  readonly position: Point;
  readonly button: MouseButton;
}

interface AnimationKey { readonly t: number; readonly from: number; readonly to: number; readonly duration: number }

const CLICK_EPS = 1e-9; // Source/Output round-trips can move an exact event by a few ulps.
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function countAtOrBefore<T>(list: readonly T[], t: number, timestamp: (value: T) => number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (timestamp(list[mid]!) <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function keyValue(key: AnimationKey, t: number): number {
  const u = key.duration > 0 ? clamp((t - key.t) / key.duration, 0, 1) : 1;
  return key.from + (key.to - key.from) * u;
}

function envelope(initial: number) {
  const keys: AnimationKey[] = [];
  return {
    change(t: number, to: number, duration: number): void {
      const prev = keys.at(-1);
      const from = prev ? keyValue(prev, t) : initial;
      if (prev?.to === to && (duration > 0 || from === to)) return;
      keys.push({ t, from, to, duration });
    },
    at(t: number): number {
      const key = keys[countAtOrBefore(keys, t, (k) => k.t) - 1];
      return key ? keyValue(key, t) : initial;
    },
  };
}

type PointerEvent = Extract<InputEvent, { outside: boolean }>;

interface PointerOptions {
  readonly style: DeepReadonly<Pick<Style, 'cursor' | 'clickEffect' | 'spotlight'>>;
  readonly crop: Readonly<Crop>;
  readonly croppedSize: Readonly<Size>;
  readonly segments: readonly DeepReadonly<ZoomSegment>[];
  readonly time: TimeMapper;
}

export function buildPointerEffects(events: readonly InputEvent[], track: CursorTrack, opts: PointerOptions) {
  const { style, crop, croppedSize, time } = opts;
  const pointer = events.filter((e): e is PointerEvent => 'outside' in e).sort((a, b) => a.t - b.t);
  const shapes = events.filter((e) => e.type === 'cursorShape').sort((a, b) => a.t - b.t);
  const presses = envelope(0);
  const idle = envelope(1);
  const spot = envelope(style.spotlight.scope === 'always' ? 1 : 0);
  const held = new Set<MouseButton>();
  const clicks: TimedClick[] = [];
  const pressesAtSource: { t: number; position: Point; outside: boolean }[] = [];
  const initialPaint = pickPointerStyle(style);
  let lastActivity = 0;
  let lastPoint: Point | undefined;
  for (const sample of pointer) {
    const buttonEvent = sample.type === 'down' || sample.type === 'up';
    if (buttonEvent || lastPoint?.x !== sample.x || lastPoint?.y !== sample.y) {
      const fadeStart = lastActivity + style.cursor.idleHide.seconds;
      if (sample.t > fadeStart) {
        idle.change(fadeStart, 0, 0.3);
        idle.change(sample.t, 1, 0.15);
      }
      // A press itself should be visible at its exact logged position, even after idle fade.
      if (sample.type === 'down') idle.change(sample.t, 1, 0);
      lastActivity = sample.t;
    }
    lastPoint = sample;
    if (sample.type === 'down') {
      held.add(sample.button);
      const position = captureToSource(sample, crop);
      const { x, y } = position;
      const outside = sample.outside || position.outside;
      const output = time.toOutput(sample.t);
      pressesAtSource.push({ t: sample.t, position: { x, y }, outside });
      if (sample.t <= time.duration && output !== null && !outside) {
        clicks.push({ button: sample.button, position: { x, y }, output });
      }
    } else if (sample.type === 'up') {
      held.delete(sample.button);
    }
    if (buttonEvent) presses.change(sample.t, held.size ? 1 : 0, 0.1);
  }
  idle.change(lastActivity + style.cursor.idleHide.seconds, 0, 0.3);
  if (style.spotlight.scope === 'zoomOnly') {
    for (const segment of opts.segments) {
      spot.change(segment.start, 1, 0.3);
      spot.change(segment.end, 0, 0.3);
    }
  }

  function clickedBetween(after: number, through: number): readonly TimedClick[] {
    const a = countAtOrBefore(clicks, after, (c) => c.output);
    const b = countAtOrBefore(clicks, through, (c) => c.output);
    return clicks.slice(a, b);
  }

  return {
    clickedBetween,
    at(sourceT: number, override: number | PointerStyle = initialPaint): PointerDrawStates {
      const paint = typeof override === 'number' ? initialPaint : override;
      const size = typeof override === 'number' ? override : paint.cursor.size;
      const output = time.toOutput(sourceT);
      const clickStyle = paint.clickEffect.style;
      const effects: ClickDraw[] = output === null || clickStyle === 'none' ? []
        : clickedBetween(output - paint.clickEffect.duration, output).map((click) => ({
          position: click.position, style: clickStyle,
          progress: clamp((output - click.output) / paint.clickEffect.duration, 0, 1),
          color: click.button === 'right' ? paint.clickEffect.rightColor : paint.clickEffect.leftColor,
        }));
      // Same-tick move/up telemetry can follow a down. Pin the last down for that instant
      // instead: one frame cannot display two different pointer positions at the same time.
      const press = pressesAtSource[countAtOrBefore(pressesAtSource, sourceT + CLICK_EPS, (p) => p.t) - 1];
      const exact = press && Math.abs(press.t - sourceT) <= CLICK_EPS ? press : undefined;
      const position = exact?.position ?? captureToSource(track.positionAt(sourceT), crop);
      const outside = exact ? exact.outside : ('outside' in position && position.outside === true) ||
        track.outsideAt(sourceT) || captureToSource(track.rawPositionAt(sourceT), crop).outside;
      const alpha = paint.cursor.hidden || outside || pointer.length === 0
        ? 0 : paint.cursor.idleHide.enabled ? idle.at(sourceT) : 1;
      if (alpha <= 0) return { cursor: null, clicks: effects, spotlight: null };
      const shape = shapes[countAtOrBefore(shapes, sourceT, (s) => s.t) - 1]?.shape ?? 'arrow';
      const before = captureToSource(track.positionAt(sourceT - 0.3), crop);
      const settle = clamp(1 - track.stillDurationAt(sourceT) / 0.3, 0, 1);
      const tilt = paint.cursor.tilt.enabled
        ? (Math.PI / 180) * paint.cursor.tilt.maxDeg * settle * clamp((position.x - before.x) * croppedSize.width / 220, -1, 1)
        : 0;
      const velocity = track.velocityAt(sourceT);
      const speed = time.speedAt(sourceT);
      const strength = paint.cursor.motionBlur ? speed : 0;
      const opacity = style.spotlight.opacity * alpha * spot.at(sourceT);
      return {
        cursor: {
          position: { x: position.x, y: position.y }, shape, skin: paint.cursor.style,
          appearance: resolveCursorAppearance(paint.cursor, shape),
          tilt, alpha, size: size * (1 - (paint.cursor.press ?? DEFAULT_PRESS) * presses.at(sourceT)),
          movement: {
            x: strength * velocity.vx / (1 - crop.left - crop.right),
            y: strength * velocity.vy / (1 - crop.top - crop.bottom),
          },
        },
        clicks: effects,
        spotlight: style.spotlight.enabled && opacity > 0 ? {
          position: { x: position.x, y: position.y },
          radius: style.spotlight.radius, feather: style.spotlight.feather, opacity,
        } : null,
      };
    },
  };
}
