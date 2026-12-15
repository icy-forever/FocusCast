/**
 * State of the compositor dev harness, mirrored in the hash query so a view can be reproduced and
 * scripted: `#/dev/compositor?bg=wallpaper&wp=aurora&scale=2.5&cx=0.9&cy=0.1&mode=content`.
 */
import { createDefaultStyle, type AspectRatio, type Background, type Style } from '../../domain/model';

export const COMPOSITOR_HARNESS_PATH = '/dev/compositor';

export const BACKGROUND_KINDS = ['gradient', 'solid', 'wallpaper', 'image'] as const;
export type BackgroundKind = (typeof BACKGROUND_KINDS)[number];

export const ASPECTS: readonly AspectRatio[] = ['16:9', '9:16', '1:1', '4:3', 'original'];
export const SHORT_EDGES = [360, 540, 720, 1080] as const;
export const SOURCE_SIZES = ['1920x1080', '2560x1440', '3840x2160'] as const;
export type SourceSizeKey = (typeof SOURCE_SIZES)[number];

/** Image background keys registered with the compositor. */
export const PHOTO_IMAGE_KEY = 'harness:photo';
export const FILE_IMAGE_KEY = 'harness:file';

export interface HarnessState {
  aspect: AspectRatio;
  edge: number;
  bg: BackgroundKind;
  solid: string;
  angle: number;
  stops: [string, string, string];
  wp: string;
  image: 'photo' | 'file';
  blur: number;
  padding: number;
  radius: number;
  shadowBlur: number;
  shadowOpacity: number;
  shadowX: number;
  shadowY: number;
  mode: Style['zoomMode'];
  scale: number;
  cx: number;
  cy: number;
  cropL: number;
  cropR: number;
  cropT: number;
  cropB: number;
  source: SourceSizeKey;
  frame: boolean;
  quality: 'preview' | 'export';
}

function defaults(): HarnessState {
  const style = createDefaultStyle();
  const bg = style.background;
  const stops: [string, string, string] =
    bg.type === 'gradient' && bg.stops.length === 3
      ? [bg.stops[0]?.color ?? '#1B1340', bg.stops[1]?.color ?? '#5B3FD6', bg.stops[2]?.color ?? '#E77FB8']
      : ['#1B1340', '#5B3FD6', '#E77FB8'];
  return {
    aspect: style.aspect,
    edge: 1080,
    bg: 'gradient',
    solid: '#202028',
    angle: bg.type === 'gradient' ? bg.angle : 140,
    stops,
    wp: 'aurora',
    image: 'photo',
    blur: 0,
    padding: style.frame.padding,
    radius: style.frame.cornerRadius,
    shadowBlur: style.frame.shadow.blur,
    shadowOpacity: style.frame.shadow.opacity,
    shadowX: style.frame.shadow.offsetX,
    shadowY: style.frame.shadow.offsetY,
    mode: style.zoomMode,
    scale: 1,
    cx: 0.5,
    cy: 0.5,
    cropL: 0,
    cropR: 0,
    cropT: 0,
    cropB: 0,
    source: '2560x1440',
    frame: true,
    quality: 'export',
  };
}

export const DEFAULT_HARNESS_STATE: Readonly<HarnessState> = Object.freeze(defaults());

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function num(raw: string | null, fallback: number, min: number, max: number): number {
  const v = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(v) ? Math.min(Math.max(v, min), max) : fallback;
}

function pick<T extends string>(raw: string | null, allowed: readonly T[], fallback: T): T {
  return allowed.find((a) => a === raw) ?? fallback;
}

function color(raw: string | null, fallback: string): string {
  return raw !== null && COLOR_RE.test(`#${raw}`) ? `#${raw.toUpperCase()}` : fallback;
}

/** Parses the harness hash; null when the hash is another route. Unknown values fall back to defaults. */
export function parseHarnessHash(hash: string): HarnessState | null {
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  const q = body.indexOf('?');
  if ((q === -1 ? body : body.slice(0, q)) !== COMPOSITOR_HARNESS_PATH) return null;
  const p = new URLSearchParams(q === -1 ? '' : body.slice(q + 1));
  const d = DEFAULT_HARNESS_STATE;
  return {
    aspect: pick(p.get('aspect'), ASPECTS, d.aspect),
    edge: SHORT_EDGES.find((e) => String(e) === p.get('edge')) ?? d.edge,
    bg: pick(p.get('bg'), BACKGROUND_KINDS, d.bg),
    solid: color(p.get('solid'), d.solid),
    angle: num(p.get('angle'), d.angle, 0, 360),
    stops: [color(p.get('s0'), d.stops[0]), color(p.get('s1'), d.stops[1]), color(p.get('s2'), d.stops[2])],
    wp: p.get('wp') ?? d.wp,
    image: pick(p.get('image'), ['photo', 'file'] as const, d.image),
    blur: num(p.get('blur'), d.blur, 0, 1),
    padding: num(p.get('padding'), d.padding, 0, 0.25),
    radius: num(p.get('radius'), d.radius, 0, 0.1),
    shadowBlur: num(p.get('sblur'), d.shadowBlur, 0, 0.2),
    shadowOpacity: num(p.get('sop'), d.shadowOpacity, 0, 1),
    shadowX: num(p.get('sx'), d.shadowX, -0.2, 0.2),
    shadowY: num(p.get('sy'), d.shadowY, -0.2, 0.2),
    mode: pick(p.get('mode'), ['whole', 'content'] as const, d.mode),
    scale: num(p.get('scale'), d.scale, 1, 5),
    cx: num(p.get('cx'), d.cx, 0, 1),
    cy: num(p.get('cy'), d.cy, 0, 1),
    cropL: num(p.get('cl'), d.cropL, 0, 0.45),
    cropR: num(p.get('cr'), d.cropR, 0, 0.45),
    cropT: num(p.get('ct'), d.cropT, 0, 0.45),
    cropB: num(p.get('cb'), d.cropB, 0, 0.45),
    source: pick(p.get('source'), SOURCE_SIZES, d.source),
    frame: p.get('frame') !== '0',
    quality: pick(p.get('quality'), ['preview', 'export'] as const, d.quality),
  };
}

/** Hash for a state; only values that differ from the defaults are written. */
export function harnessHash(s: Readonly<HarnessState>): string {
  const d = DEFAULT_HARNESS_STATE;
  const p = new URLSearchParams();
  const put = (key: string, value: string | number | boolean, def: string | number | boolean) => {
    if (value !== def) p.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
  };
  const hex = (c: string) => c.replace('#', '');
  put('aspect', s.aspect, d.aspect);
  put('edge', s.edge, d.edge);
  put('bg', s.bg, d.bg);
  put('solid', hex(s.solid), hex(d.solid));
  put('angle', s.angle, d.angle);
  s.stops.forEach((c, i) => put(`s${i}`, hex(c), hex(d.stops[i] ?? '')));
  put('wp', s.wp, d.wp);
  put('image', s.image, d.image);
  put('blur', s.blur, d.blur);
  put('padding', s.padding, d.padding);
  put('radius', s.radius, d.radius);
  put('sblur', s.shadowBlur, d.shadowBlur);
  put('sop', s.shadowOpacity, d.shadowOpacity);
  put('sx', s.shadowX, d.shadowX);
  put('sy', s.shadowY, d.shadowY);
  put('mode', s.mode, d.mode);
  put('scale', s.scale, d.scale);
  put('cx', s.cx, d.cx);
  put('cy', s.cy, d.cy);
  put('cl', s.cropL, d.cropL);
  put('cr', s.cropR, d.cropR);
  put('ct', s.cropT, d.cropT);
  put('cb', s.cropB, d.cropB);
  put('source', s.source, d.source);
  put('frame', s.frame, d.frame);
  put('quality', s.quality, d.quality);
  const query = p.toString();
  return `#${COMPOSITOR_HARNESS_PATH}${query ? `?${query}` : ''}`;
}

/** The Style the harness renders: defaults with the harness's background and frame settings. */
export function harnessStyle(s: Readonly<HarnessState>): Style {
  const style = createDefaultStyle();
  let background: Background;
  switch (s.bg) {
    case 'solid':
      background = { type: 'solid', color: s.solid };
      break;
    case 'gradient':
      background = {
        type: 'gradient',
        angle: s.angle,
        stops: s.stops.map((c, i) => ({ color: c, pos: i / 2 })),
        blur: s.blur,
      };
      break;
    case 'wallpaper':
      background = { type: 'wallpaper', id: s.wp, blur: s.blur };
      break;
    case 'image':
      background = { type: 'image', path: s.image === 'file' ? FILE_IMAGE_KEY : PHOTO_IMAGE_KEY, blur: s.blur };
      break;
  }
  return {
    ...style,
    aspect: s.aspect,
    zoomMode: s.mode,
    background,
    frame: {
      padding: s.padding,
      cornerRadius: s.radius,
      shadow: { blur: s.shadowBlur, opacity: s.shadowOpacity, offsetX: s.shadowX, offsetY: s.shadowY },
    },
  };
}

export function parseSourceSize(key: SourceSizeKey): { width: number; height: number } {
  const [w, h] = key.split('x').map(Number);
  return { width: w ?? 2560, height: h ?? 1440 };
}
