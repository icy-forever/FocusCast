/** Plain project data shared by Studio's drafts and the preview/export renderers. */
import type { CursorShape } from './input/events';
import type { DeepReadonly, Style } from './model';
import { CURSOR_HOTSPOT, CURSOR_PRESS } from './model/cursorSize';

export type PointerStyle = DeepReadonly<Pick<Style, 'cursor' | 'clickEffect'>>;
export interface PointerStylePatch {
  cursor?: Partial<Style['cursor']>;
  clickEffect?: Partial<Style['clickEffect']>;
}
export type CursorSkin = Style['cursor']['style'];
export type CursorGlyph = CursorShape | 'dart' | 'dot' | 'ring';
type Point = Readonly<{ x: number; y: number }>;

export const DEFAULT_PRESS = CURSOR_PRESS.initial;
export const DEFAULT_HOTSPOT: Point = Object.freeze({ x: CURSOR_HOTSPOT.initial, y: CURSOR_HOTSPOT.initial });

interface CursorPalette { readonly fill: string; readonly stroke: string; readonly shadow: number }
const CLASSIC: CursorPalette = { fill: '#FFFFFF', stroke: '#18191B', shadow: 0 };
const PALETTES: Readonly<Record<CursorSkin, CursorPalette>> = {
  system: CLASSIC, windows: CLASSIC, macos: { fill: '#18191B', stroke: '#FFFFFF', shadow: 0 }, dot: CLASSIC,
  dart: { fill: '#F5F3EB', stroke: '#27211D', shadow: 0.28 },
  ring: { fill: '#FF6838', stroke: '#191510', shadow: 0.18 },
};

export interface CursorAppearance extends CursorPalette {
  readonly glyph: CursorGlyph;
  readonly hotspot: Point;
}

export function resolveCursorAppearance(style: PointerStyle['cursor'], shape: CursorShape): CursorAppearance {
  const palette = PALETTES[style.style];
  const glyph = style.style === 'dot' || style.style === 'ring' ? style.style
    : style.style === 'dart' && shape === 'arrow' ? 'dart' : shape;
  return {
    glyph, fill: style.fill ?? palette.fill, stroke: style.stroke ?? palette.stroke,
    shadow: style.shadow ?? palette.shadow, hotspot: style.hotspot ?? DEFAULT_HOTSPOT,
  };
}

export function pickPointerStyle(style: PointerStyle): PointerStyle {
  return { cursor: style.cursor, clickEffect: style.clickEffect };
}

export function applyPointerStylePatch(style: Style, patch: PointerStylePatch | undefined): Style {
  if (!patch) return style;
  // An explicit undefined restores a skin default. Omit it before persistence rather than
  // leaving undefined keys that compare differently before and after JSON round-trips.
  const { fill, stroke, shadow, hotspot, press, ...cursor } = { ...style.cursor, ...patch.cursor };
  return { ...style, cursor: {
    ...cursor, ...(fill === undefined ? {} : { fill }), ...(stroke === undefined ? {} : { stroke }),
    ...(shadow === undefined ? {} : { shadow }), ...(hotspot === undefined ? {} : { hotspot }),
    ...(press === undefined ? {} : { press }),
  }, clickEffect: { ...style.clickEffect, ...patch.clickEffect } };
}

/** Late-bound paint parameters are excluded from structural snapshot comparisons. */
export function sceneInputStyle(previous: Style, current: Style): Style {
  return { ...current, cursor: {
    ...previous.cursor, smoothing: current.cursor.smoothing,
    idleHide: { ...previous.cursor.idleHide, seconds: current.cursor.idleHide.seconds },
  }, clickEffect: { ...previous.clickEffect, sound: current.clickEffect.sound } };
}

/** A visible style override cannot masquerade as a changed track, idle envelope or audio model. */
export function framePointerStyle(base: Style, dynamic: number | PointerStyle | undefined): Style {
  if (dynamic === undefined) return base;
  if (typeof dynamic === 'number') {
    return dynamic === base.cursor.size ? base : { ...base, cursor: { ...base.cursor, size: dynamic } };
  }
  return { ...base, cursor: {
    ...dynamic.cursor, smoothing: base.cursor.smoothing,
    idleHide: { ...dynamic.cursor.idleHide, seconds: base.cursor.idleHide.seconds },
  }, clickEffect: { ...dynamic.clickEffect, sound: base.clickEffect.sound } };
}

/** Reuse pointer appearance from a full preset, leaving the target's independent click audio. */
export function pointerPresetPatch(preset: PointerStyle, target: PointerStyle): PointerStylePatch {
  return {
    cursor: { fill: undefined, stroke: undefined, shadow: undefined, hotspot: undefined, press: undefined, ...preset.cursor },
    clickEffect: { ...preset.clickEffect, sound: { ...target.clickEffect.sound } },
  };
}
