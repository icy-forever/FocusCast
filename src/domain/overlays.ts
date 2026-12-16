import type { InputEvent } from './input/events';
import type { Annotation, DeepReadonly, LayoutSegment, NormRect, Style, TimeRange, WebcamLayout } from './model';
import type { TimeMapper } from './timeMapper';

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const between = (n: number, a: number, b: number) => n >= a && n < b;
const blend = (a: number, b: number, u: number) => a + (b - a) * u;
const smooth = (u: number) => u * u * (3 - 2 * u);

export interface AnnotationDraw {
  readonly part: DeepReadonly<Annotation>;
  readonly alpha: number;
}

/** Redaction always covers the full interval. Other marks fade without changing their geometry. */
export function annotationsAt(parts: readonly DeepReadonly<Annotation>[], t: number): AnnotationDraw[] {
  return parts.flatMap((part) => {
    if (!between(t, part.start, part.end)) return [];
    const fade = Math.min(0.2, (part.end - part.start) / 2);
    return [{ part, alpha: part.kind === 'redact' ? 1 : clamp(Math.min(t - part.start, part.end - t) / fade, 0, 1) }];
  });
}

type Key = Extract<InputEvent, { type: 'key' }>;
interface KeyItem { t: number; text: string; printable: boolean }
export interface KeyBubble {
  readonly text: string;
  readonly alpha: number;
  readonly style: DeepReadonly<Style['keystroke']>;
}

const MODIFIER = /^(Control|Shift|Alt|Meta)(Left|Right)?$/;
const SINGLE_SHORTCUT = /^(?:F(?:[1-9]|1[0-2])|Escape)$/;
const KEY_NAMES: Readonly<Record<string, string>> = {
  Escape: 'Esc', Space: '空格', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Tab: 'Tab', Enter: 'Enter', Backspace: 'Backspace', Delete: 'Delete', PageUp: 'PgUp', PageDown: 'PgDn',
};

function keyText(key: Key): { label: string; glyph?: string } {
  const code = key.code;
  if (code === 'Space') return { label: '空格', glyph: ' ' };
  if (/^Key[A-Z]$/.test(code)) {
    const label = code.slice(-1);
    return { label, glyph: key.mods.shift ? label : label.toLowerCase() };
  }
  if (/^Digit[0-9]$/.test(code)) {
    const label = code.slice(-1);
    return { label, glyph: key.mods.shift ? undefined : label };
  }
  if (Object.hasOwn(KEY_NAMES, code)) return { label: KEY_NAMES[code]! };
  // Never display arbitrary payload strings. The event log carries semantic codes, not raw text.
  return { label: /^[A-Za-z0-9_-]{1,22}$/.test(code) ? code : '按键' };
}

/**
 * A key hidden at its trigger time never leaks back through its fade. Visibility also checks the
 * current Source_Time, even if the key started earlier; cut keys are never shown.
 */
export function buildKeyTrack(
  events: readonly Key[], time: TimeMapper, hide: readonly Readonly<TimeRange>[], options: DeepReadonly<Style['keystroke']>,
) {
  const keyframes: KeyItem[] = [];
  const isHidden = (t: number) => hide.some((r) => between(t, r.start, r.end));
  if (options.enabled) {
    for (const event of [...events].sort((a, b) => a.t - b.t)) {
      if (event.t < 0 || event.t > time.duration || event.action !== 'down' || MODIFIER.test(event.code) || isHidden(event.t)) continue;
      const output = time.toOutput(event.t);
      if (output === null) continue;
      const { ctrl, shift, alt, meta } = event.mods;
      const shortcut = ctrl || alt || meta || SINGLE_SHORTCUT.test(event.code);
      if (options.mode === 'shortcuts' && !shortcut) continue;
      const names = [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', meta && 'Win'];
      const k = keyText(event);
      const glyph = shortcut ? undefined : k.glyph;
      const last = keyframes.at(-1);
      const printable = glyph !== undefined;
      const label = printable ? glyph : [...names.filter(Boolean), k.label].join(' + ');
      const text = last?.printable && printable && output - last.t <= 1
        ? (last.text + label).slice(-45) : label;
      keyframes.push({ t: output, text, printable });
    }
  }
  return (source: number): KeyBubble | null => {
    if (!keyframes.length || isHidden(source)) return null;
    const output = time.toOutput(source);
    if (output === null) return null;
    let lo = 0;
    let hi = keyframes.length;
    while (lo < hi) {
      const i = (lo + hi) >>> 1;
      if (keyframes[i]!.t <= output) lo = i + 1;
      else hi = i;
    }
    const key = keyframes[lo - 1];
    if (!key) return null;
    const alpha = clamp(1 - (output - key.t - 1.5) / 0.25, 0, 1);
    return alpha > 0 ? { text: key.text, alpha, style: options } : null;
  };
}

export interface WebcamDraw {
  readonly rect: NormRect;
  readonly alpha: number;
  readonly mode: WebcamLayout;
  readonly style: DeepReadonly<Style['webcam']>;
  readonly expanded: number;
  /** Weight for pulling the screen into the left panel before taking the right panel. */
  readonly split: number;
}

interface WebcamKey { time: number; flags: [number, number, number, number]; mode: WebcamLayout }
const target = (mode: WebcamLayout): WebcamKey['flags'] => [
  mode === 'hidden' ? 0 : 1, mode === 'fullscreen' ? 1 : 0, mode === 'split' ? 1 : 0, mode === 'pip' ? 1 : 0,
];

export function buildWebcamTrack(
  hasVideo: boolean, values: readonly DeepReadonly<LayoutSegment>[], style: DeepReadonly<Style['webcam']>,
) {
  const cuts = [...new Set(values.flatMap((s) => [s.start, s.end]))].sort((a, b) => a - b);
  const keys: WebcamKey[] = [{ time: -1, flags: target('pip'), mode: 'pip' }];
  for (const t of cuts) {
    const mode = values.find((s) => between(t, s.start, s.end))?.layout ?? 'pip';
    const state = keys.at(-1)!;
    if (mode === state.mode) continue;
    const u = smooth(clamp((t - state.time) / 0.4, 0, 1));
    const end = target(state.mode);
    keys.push({ time: t, mode, flags: state.flags.map((v, i) => blend(v, end[i]!, u)) as WebcamKey['flags'] });
  }

  return (t: number, width: number, height: number, zoom: number): WebcamDraw | null => {
    if (!hasVideo) return null;
    let lo = 0;
    let hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (keys[mid]!.time <= t) lo = mid + 1;
      else hi = mid;
    }
    const key = keys[Math.max(0, lo - 1)]!;
    const elapsed = clamp((t - key.time) / 0.4, 0, 1);
    const u = smooth(elapsed);
    const next = target(key.mode);
    const [alpha, full, split] = key.flags.map((v, i) => blend(v, next[i]!, u)) as WebcamKey['flags'];
    if (alpha <= 0) return null;
    const short = Math.min(width, height);
    const reduction = style.shrinkOnZoom ? 1 - 0.4 * clamp((zoom - 1) / 0.1, 0, 1) : 1;
    const size = style.size * reduction * short;
    const w = size / width;
    const h = size / height;
    const margin = 0.035 * short;
    const x = style.position === 'custom'
      ? clamp((style.customPos?.x ?? 0.5) - w / 2, 0, 1 - w)
      : style.position.endsWith('Left') ? margin / width : 1 - w - margin / width;
    const y = style.position === 'custom'
      ? clamp((style.customPos?.y ?? 0.5) - h / 2, 0, 1 - h)
      : style.position.startsWith('top') ? margin / height : 1 - h - margin / height;
    const pip = 1 - full - split;
    return { mode: key.mode, alpha, style, expanded: 1 - pip, split, rect: {
      x: x * pip + 0.5 * split, y: y * pip,
      w: w * pip + full + 0.5 * split, h: h * pip + full + split,
    } };
  };
}
