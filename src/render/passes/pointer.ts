import type { CursorDraw } from '../../domain/pointerEffects';
import type { CursorShape } from '../../domain/input/events';
import { bindOutputTarget, targetUniforms } from '../gl/context';
import { createProgram } from '../gl/program';
import { ImageTexture } from '../gl/textures';
import { parseHexColor } from '../math/color';
import { QUAD_VERTEX_SHADER } from '../shaders/common';
import { POINTER_FRAGMENT_SHADER } from '../shaders/pointer';
import type { GlEnv, Pass, PassFrame } from './types';

const LOGICAL_SIZE = 48;
const GLYPHS: Readonly<Record<CursorShape, string>> = {
  arrow: 'M0 0L0 23L5.9 17.1L9.6 25.1L13.5 23.3L9.9 15.6L18.9 15.3Z',
  ibeam: 'M-6-9L6-9L6-6.6H2V6.6H6V9H-6V6.6H-2V-6.6H-6Z',
  hand: 'M-4 10L-7 2Q-6 0 -3 3V-8Q-2-12 1-9V-1Q3-4 5-1Q7-3 9 0Q12-1 13 1V7Q13 11 9 14H0Z',
  resize: 'M-10 0L-5-5V-2H5V-5L10 0L5 5V2H-5V5Z',
  wait: 'M0-10A10 10 0 1 0 10 0H6A6 6 0 1 1 0-6Z',
};

function createGlyph(env: GlEnv, skin: CursorDraw['skin'], shape: CursorShape): ImageTexture {
  const surface = new OffscreenCanvas(2 * LOGICAL_SIZE, 2 * LOGICAL_SIZE);
  const ctx = surface.getContext('2d');
  if (!ctx) throw new Error('Cursor texture needs a 2D raster surface');
  ctx.scale(2, 2);
  ctx.translate(LOGICAL_SIZE / 4, LOGICAL_SIZE / 4); // glyph hotspot at UV (.25, .25)
  const mac = skin === 'macos';
  ctx.fillStyle = mac ? '#18191b' : '#fff';
  ctx.strokeStyle = mac ? '#fff' : '#18191b';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2;
  if (skin === 'dot') {
    ctx.beginPath();
    ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
  } else {
    // The input log stores semantic shapes, not a Windows bitmap or users' custom themes.
    const icon = new Path2D(GLYPHS[shape]);
    ctx.stroke(icon);
    ctx.fill(icon);
  }
  return new ImageTexture(env.gl, surface, { width: surface.width, height: surface.height });
}

/** Draw camera-anchored pointer effects after the screen; overlays above the cursor follow later. */
export function createPointerPass(env: GlEnv): Pass {
  const { gl, quad } = env;
  const program = createProgram(gl, 'pointer effects', QUAD_VERTEX_SHADER, POINTER_FRAGMENT_SHADER);
  const glyphs = new Map<string, ImageTexture>();
  function pointerTexture(cursor: CursorDraw): ImageTexture {
    const key = `${cursor.skin}/${cursor.shape}`;
    let image = glyphs.get(key);
    if (!image) {
      image = createGlyph(env, cursor.skin, cursor.shape);
      glyphs.set(key, image);
    }
    return image;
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
        const size = Math.max(1, cursor.size * LOGICAL_SIZE * rect.sy / f.ctx.layout.sourceSize.height);
        let vx = cursor.movement.x * rect.sx / 120;
        let vy = cursor.movement.y * rect.sy / 120;
        const blur = Math.hypot(vx, vy);
        if (blur > size * 0.5) {
          vx *= size * 0.5 / blur;
          vy *= size * 0.5 / blur;
        }
        const border = size * 1.5 + 1;
        pointerTexture(cursor).bind(0);
        program.setAll({
          u_kind: 3, u_center: at, u_cursorSize: size, u_trail: [vx, vy],
          u_rotation: [Math.cos(cursor.tilt), Math.sin(cursor.tilt)], u_color: [1, 1, 1, cursor.alpha],
          u_quad: [at[0] - border, at[1] - border, 2 * border, 2 * border],
        });
        quad.draw();
      }

      gl.disable(gl.BLEND);
    },
    dispose() {
      for (const img of glyphs.values()) img.dispose();
      program.dispose();
    },
  };
}
