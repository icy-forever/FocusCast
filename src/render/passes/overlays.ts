import type { KeyBubble } from '../../domain/overlays';
import type { NormRect } from '../../domain/model';
import { bindOutputTarget, targetUniforms } from '../gl/context';
import { createProgram } from '../gl/program';
import { ImageTexture } from '../gl/textures';
import { parseHexColor } from '../math/color';
import { outputToTextureUv } from '../math/geometry';
import { QUAD_VERTEX_SHADER } from '../shaders/common';
import { OVERLAYS_FRAGMENT_SHADER } from '../shaders/overlays';
import type { GlEnv, PassFrame, Pass } from './types';

type Box = readonly [number, number, number, number];
const rgba = (color: string, a = 1): readonly number[] => {
  const value = parseHexColor(color);
  return [value.r, value.g, value.b, value.a * a];
};
const enlarge = (r: Box, b: number): Box => [r[0] - b, r[1] - b, r[2] + 2 * b, r[3] + 2 * b];

function canvasBox(r: NormRect, f: PassFrame): Box {
  return [r.x * f.target.width, r.y * f.target.height, r.w * f.target.width, r.h * f.target.height];
}
function sourceBox(r: NormRect, f: PassFrame): Box {
  const a = f.geometry.sourceToOutput;
  return [r.x * a.sx + a.ox, r.y * a.sy + a.oy, r.w * a.sx, r.h * a.sy];
}

function textTile(width: number, height: number, size: number, text: string, color: string, background?: string): OffscreenCanvas {
  const limit = Math.min(1, 1600 / Math.max(width, height));
  const w = Math.max(2, Math.ceil(width * limit));
  const h = Math.max(2, Math.ceil(height * limit));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  size = Math.max(6, size * limit);
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  ctx.textBaseline = 'top';
  const pad = Math.min(w / 4, size * 0.4);
  if (background) {
    ctx.fillStyle = background;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, Math.min(h / 2, size * 0.45));
    ctx.fill();
  }
  ctx.fillStyle = color;
  const max = w - pad * 2;
  let line = '';
  let y = pad;
  const draw = () => { ctx.fillText(line, pad, y); y += size * 1.25; line = ''; };
  for (const ch of Array.from(text).slice(0, 500)) {
    if (y >= h) break;
    if (ch === '\n') draw();
    else if (line.length && ctx.measureText(line + ch).width > max) { draw(); line = ch; }
    else line += ch;
  }
  if (line && y < h) draw();
  return canvas;
}

/** Webcam is below annotations and shortcuts; keep all those layers in shared WebGL passes. */
export function createOverlaysPass(env: GlEnv): Pass {
  const { gl, quad } = env;
  const program = createProgram(gl, 'annotations + webcam', QUAD_VERTEX_SHADER, OVERLAYS_FRAGMENT_SHADER);
  const tiles = new Map<string, ImageTexture>();

  function tile(text: string, dst: Box, size: number, color: string, bg: string | undefined, alpha: number): void {
    if (!(dst[2] >= 2 && dst[3] >= 2 && alpha > 0)) return;
    const w = Math.ceil(dst[2]);
    const h = Math.ceil(dst[3]);
    const key = JSON.stringify([text, w, h, Math.round(size), color, bg]);
    let texture = tiles.get(key);
    if (!texture) {
      const image = textTile(w, h, size, text, color, bg);
      texture = new ImageTexture(gl, image, { width: image.width, height: image.height });
      tiles.set(key, texture);
      if (tiles.size > 12) {
        const old = tiles.keys().next().value;
        if (old !== undefined) {
          tiles.get(old)?.dispose();
          tiles.delete(old);
        }
      }
    }
    texture.bind(0);
    program.setAll({ u_kind: 0, u_box: dst, u_quad: dst, u_color: [1, 1, 1, alpha] });
    quad.draw();
  }

  function keys(bubble: KeyBubble, f: PassFrame, short: number): void {
    const font = short * bubble.style.size * 0.026;
    const height = Math.max(18, font * 1.8);
    const width = Math.min(f.target.width * 0.94, Math.max(font * 2.4, (Array.from(bubble.text).length * 0.62 + 0.95) * font));
    const margin = short * 0.036;
    const pos = bubble.style.position;
    const x = pos === 'bottomLeft' ? margin : pos === 'bottomRight' ? f.target.width - width - margin : (f.target.width - width) / 2;
    const y = pos === 'topCenter' ? margin : f.target.height - height - margin;
    const light = bubble.style.theme === 'light';
    tile(bubble.text, [x, y, width, height], font, light ? '#1c1c22' : '#ffffff', light ? '#f5f4f6ee' : '#15151bee', bubble.alpha);
  }

  return {
    id: 'overlays',
    render(f) {
      const { ctx, target, geometry } = f;
      const marks = ctx.annotations ?? [];
      const webcam = ctx.webcam && f.webcam;
      if (!webcam && marks.length === 0 && !ctx.keys) return;
      const short = Math.min(target.width, target.height);
      const clip = geometry.contentClip;
      const box: Box = [clip.x, clip.y, clip.w, clip.h];
      bindOutputTarget(gl, target);
      program.use();
      program.setAll({
        ...targetUniforms(target), u_picture: 0,
        u_clip: box, u_clipRadius: Math.min(geometry.contentRadius, clip.w / 2, clip.h / 2),
      });
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      if (webcam && ctx.webcam && f.webcam) {
        const draw = ctx.webcam;
        const r = canvasBox(draw.rect, f);
        const aspect = r[2] / r[3];
        const native = f.webcam.width / f.webcam.height;
        const u = Math.min(1, aspect / native);
        const v = Math.min(1, native / aspect);
        const border = draw.style.border.width * short * (1 - draw.expanded);
        const radiusFraction = draw.style.shape === 'circle' ? 0.5 : draw.style.shape === 'roundedRect' ? 0.14 : 0;
        const shadow = draw.style.shadow ? short * 0.018 * (1 - draw.expanded) : 0;
        f.webcam.bind(0);
        program.setAll({
          u_kind: 5, u_box: r, u_quad: enlarge(r, Math.max(1, shadow + 2)),
          u_cam: [draw.style.mirror ? -u : u, v, draw.style.mirror ? (1 + u) / 2 : (1 - u) / 2, (1 - v) / 2],
          u_color: rgba(draw.style.border.color), u_line: border, u_shadow: shadow, u_strength: draw.alpha,
          u_radius: Math.min(r[2], r[3]) * radiusFraction * (1 - draw.expanded),
        });
        quad.draw();
      }
      // Draw redaction before other markings so text/arrows don't uncover the original.
      for (const entry of marks) {
        const a = entry.part;
        if (a.kind !== 'redact' || !f.frame) continue;
        const r = sourceBox(a.rect, f);
        const uv = outputToTextureUv(geometry, ctx.crop);
        const bx = 0.5 / f.frame.width;
        const by = 0.5 / f.frame.height;
        program.setAll({
          u_kind: a.style === 'mosaic' ? 3 : 4, u_box: r, u_quad: r, u_uv: [uv.sx, uv.sy, uv.ox, uv.oy],
          u_bounds: [ctx.crop.left + bx, ctx.crop.top + by, 1 - ctx.crop.right - bx, 1 - ctx.crop.bottom - by],
          u_strength: Math.max(1, short * (0.004 + 0.038 * a.strength) * ctx.viewport.scale),
        });
        f.frame.bind(0);
        quad.draw();
      }
      for (const entry of marks) {
        const a = entry.part;
        if (entry.alpha <= 0 || a.kind === 'redact') continue;
        const scale = a.anchor === 'source' ? ctx.viewport.scale : 1;
        if (a.kind === 'text') {
          tile(a.text, a.anchor === 'source' ? sourceBox(a.rect, f) : canvasBox(a.rect, f),
            a.fontSize * short * scale, a.color, undefined, entry.alpha);
        } else if (a.kind === 'rect') {
          const r = sourceBox(a.rect, f);
          const line = a.lineWidth * short * scale;
          program.setAll({ u_kind: 1, u_box: r, u_quad: enlarge(r, line + 1), u_color: rgba(a.color, entry.alpha), u_line: line });
          quad.draw();
        } else {
          const pos = geometry.sourceToOutput;
          const start = [a.from.x * pos.sx + pos.ox, a.from.y * pos.sy + pos.oy] as const;
          const end = [a.to.x * pos.sx + pos.ox, a.to.y * pos.sy + pos.oy] as const;
          const w = Math.abs(end[0] - start[0]);
          const h = Math.abs(end[1] - start[1]);
          if (Math.hypot(w, h) < 0.001) continue;
          const line = a.lineWidth * short * scale;
          const r: Box = [Math.min(start[0], end[0]), Math.min(start[1], end[1]), w, h];
          program.setAll({ u_kind: 2, u_quad: enlarge(r, line * 5 + 1),
            u_color: rgba(a.color, entry.alpha), u_line: line, u_from: start, u_to: end });
          quad.draw();
        }
      }
      if (ctx.keys) keys(ctx.keys, f, short);
      gl.disable(gl.BLEND);
    },
    dispose() {
      for (const image of tiles.values()) image.dispose();
      program.dispose();
    },
  };
}
