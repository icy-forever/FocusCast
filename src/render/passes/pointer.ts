import type { CursorDraw } from '../../domain/pointerEffects';
import type { CursorGlyph } from '../../domain/pointerAppearance';
import { bindOutputTarget, targetUniforms } from '../gl/context';
import { createProgram } from '../gl/program';
import { parseHexColor } from '../math/color';
import { GLYPH_ORIGIN, GLYPH_SIZE, POINTER_PATHS, glyphHotspotUv } from '../pointerGlyph';
import { QUAD_VERTEX_SHADER } from '../shaders/common';
import { POINTER_FRAGMENT_SHADER } from '../shaders/pointer';
import type { GlEnv, Pass, PassFrame } from './types';

/** Each vector is rasterized once as independent fill, outline and soft-shadow masks. */
function createGlyphMask(gl: WebGL2RenderingContext, glyph: CursorGlyph): WebGLTexture {
  const pixels = 2 * GLYPH_SIZE;
  const surface = new OffscreenCanvas(pixels, pixels);
  const ctx = surface.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Cursor texture needs a 2D raster surface');
  ctx.scale(2, 2);
  ctx.translate(GLYPH_ORIGIN, GLYPH_ORIGIN);
  ctx.fillStyle = ctx.strokeStyle = '#fff';
  ctx.lineJoin = 'round';
  ctx.lineWidth = glyph === 'ring' ? 1.35 : 2;
  const path = new Path2D(POINTER_PATHS[glyph]);
  const out = new Uint8Array(4 * pixels * pixels);
  function store(channel: number) {
    const data = ctx!.getImageData(0, 0, pixels, pixels).data;
    for (let i = 0; i < data.length; i += 4) out[i + channel] = data[i + 3]!;
    ctx!.clearRect(-GLYPH_ORIGIN, -GLYPH_ORIGIN, GLYPH_SIZE, GLYPH_SIZE);
  }
  ctx.fill(path, 'evenodd'); store(0);
  ctx.stroke(path); store(1);
  ctx.save();
  ctx.translate(1.2, 2.4);
  ctx.filter = 'blur(3px)';
  ctx.fill(path, 'evenodd');
  ctx.stroke(path);
  ctx.restore();
  store(2);
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  const texture = gl.createTexture();
  if (!texture) throw new Error('Unable to allocate cursor texture');
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  // Coverage values are linear, not encoded colors. Editing the palette is uniforms only.
  gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(pixels)) + 1, gl.RGBA8, pixels, pixels);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, pixels, pixels, gl.RGBA, gl.UNSIGNED_BYTE, out);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.generateMipmap(gl.TEXTURE_2D);
  return texture;
}

/** Draw camera-anchored pointer effects after the screen; overlays above the cursor follow later. */
export function createPointerPass(env: GlEnv): Pass {
  const { gl, quad } = env;
  const program = createProgram(gl, 'pointer effects', QUAD_VERTEX_SHADER, POINTER_FRAGMENT_SHADER);
  const glyphs = new Map<CursorGlyph, WebGLTexture>();
  function bindCursorMask(cursor: CursorDraw) {
    const glyph = cursor.appearance.glyph;
    let image = glyphs.get(glyph);
    if (!image) {
      image = createGlyphMask(gl, glyph);
      glyphs.set(glyph, image);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, image);
  }

  return {
    id: 'pointer',
    render(f: PassFrame) {
      const state = f.ctx.pointer;
      if (!state || !(state.cursor || state.clicks.length || state.spotlight)) return;
      const clip = f.geometry.contentClip;
      const rect = f.geometry.sourceToOutput;
      const toCanvas = ({ x, y }: { x: number; y: number }) => [x * rect.sx + rect.ox, y * rect.sy + rect.oy] as const;
      const short = Math.min(f.target.width, f.target.height);
      bindOutputTarget(gl, f.target);
      program.use();
      program.setAll({
        ...targetUniforms(f.target),
        u_clip: [clip.x + clip.w / 2, clip.y + clip.h / 2, clip.w / 2, clip.h / 2],
        u_corner: Math.min(f.geometry.contentRadius, clip.w / 2, clip.h / 2),
        u_glyph: 0,
      });
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      if (state.spotlight) {
        const spot = state.spotlight;
        program.setAll({
          u_kind: 0, u_quad: [clip.x, clip.y, clip.w, clip.h], u_center: toCanvas(spot.position),
          u_color: [0, 0, 0, spot.opacity], u_feather: spot.feather,
          u_radius: spot.radius * (f.geometry.mode === 'whole' ? f.target.width : clip.w),
        });
        quad.draw();
      }
      for (const click of state.clicks) {
        const at = toCanvas(click.position);
        const u = click.progress;
        const zoom = f.ctx.viewport.scale;
        const radius = click.style === 'ripple' ? short * zoom * (0.005 + 0.025 * (2 * u - u * u)) : short * zoom * 0.014;
        const line = Math.max(1, short / 650);
        const border = radius + line + 1;
        const { r, g, b, a } = parseHexColor(click.color);
        program.setAll({
          u_kind: click.style === 'ripple' ? 2 : 1, u_center: at, u_line: line, u_radius: radius,
          u_color: [r, g, b, a * (1 - u) ** 1.5],
          u_quad: [at[0] - border, at[1] - border, 2 * border, 2 * border],
        });
        quad.draw();
      }
      if (state.cursor) {
        const cursor = state.cursor;
        const at = toCanvas(cursor.position);
        const size = Math.max(1, cursor.size * GLYPH_SIZE * rect.sy / f.ctx.layout.sourceSize.height);
        let vx = cursor.movement.x * rect.sx / 120;
        let vy = cursor.movement.y * rect.sy / 120;
        const blur = Math.hypot(vx, vy);
        if (blur > size * 0.5) {
          vx *= size * 0.5 / blur;
          vy *= size * 0.5 / blur;
        }
        const { r, g, b, a } = parseHexColor(cursor.appearance.fill);
        const stroke = parseHexColor(cursor.appearance.stroke);
        // Draw bounds include the rotated square and its backward blur tail. The logical
        // hotspot (including an adjusted hotspot) always maps to the recorded source point.
        const anchor = glyphHotspotUv(cursor.appearance.hotspot);
        const border = Math.SQRT2 * size * Math.max(anchor[0], anchor[1], 1 - anchor[0], 1 - anchor[1])
          + Math.hypot(vx, vy) + 1;
        bindCursorMask(cursor);
        program.setAll({
          u_kind: 3, u_center: at, u_cursorSize: size, u_trail: [vx, vy], u_hotspot: anchor,
          u_fill: [r, g, b, a], u_stroke: [stroke.r, stroke.g, stroke.b, stroke.a], u_shadow: cursor.appearance.shadow,
          u_rotation: [Math.cos(cursor.tilt), Math.sin(cursor.tilt)], u_color: [1, 1, 1, cursor.alpha],
          u_quad: [at[0] - border, at[1] - border, 2 * border, 2 * border],
        });
        quad.draw();
      }

      gl.disable(gl.BLEND);
    },
    dispose() {
      for (const img of glyphs.values()) gl.deleteTexture(img);
      program.dispose();
    },
  };
}
