/**
 * Content pass: the screen picture clipped to the rounded Content_Rect (Requirements 15.4, 15.7).
 *
 * The picture is sampled once from the uploaded frame through the combined viewport + layout +
 * crop mapping (`outputToTextureUv`), never from an intermediate, so zoomed text stays sharp.
 * Filtering by output px per texel s:
 *   - s < 1 (minifying): mip level ⌊log₂(1/s)⌋ (mipmaps generated only then), then bicubic.
 *   - s ≥ 1 (magnifying): bicubic for export; bilinear in preview.
 */
import { bindOutputTarget, targetUniforms } from '../gl/context';
import { createProgram } from '../gl/program';
import { hexToLinearRgb, linearToSrgb } from '../math/color';
import { cropUvRect } from '../math/fit';
import { outputPxPerTexel, outputToTextureUv } from '../math/geometry';
import { mipLevelForScale } from '../math/transform';
import { QUAD_VERTEX_SHADER } from '../shaders/common';
import { CONTENT_FRAGMENT_SHADER } from '../shaders/content';
import type { RenderQuality } from '../types';
import type { GlEnv, Pass, PassFrame } from './types';

/** Alpha of the 1-px white inner hairline along the rounded edge; 0 disables it. */
export const CONTENT_HAIRLINE_ALPHA = 0.08;

/** Neutral fill of Content_Rect when there is no frame to show. */
export const PLACEHOLDER_COLOR = '#1C1C22';

export interface ContentFilter {
  lod: number;
  bicubic: boolean;
}

/** Mip level and filter for a frame drawn at `outPxPerTexel` output px per texel. */
export function chooseContentFilter(outPxPerTexel: number, levels: number, quality: RenderQuality): ContentFilter {
  const lod = mipLevelForScale(outPxPerTexel, levels - 1);
  const magnifying = outPxPerTexel * 2 ** lod > 1 + 1e-6;
  return { lod, bicubic: quality === 'export' || !magnifying };
}

export function createContentPass(env: GlEnv): Pass {
  const { gl, quad } = env;
  const program = createProgram(gl, 'content', QUAD_VERTEX_SHADER, CONTENT_FRAGMENT_SHADER);
  const placeholder = hexToLinearRgb(PLACEHOLDER_COLOR).map(linearToSrgb);

  return {
    id: 'content',
    render(f: PassFrame): void {
      const g = f.geometry;
      const clip = g.contentClip;
      bindOutputTarget(gl, f.target);
      program.use();
      program.setAll({
        ...targetUniforms(f.target),
        // One extra output px around the clip for the antialiased edge.
        u_quad: [clip.x - 1, clip.y - 1, clip.w + 2, clip.h + 2],
        u_clip: [clip.x + clip.w / 2, clip.y + clip.h / 2, clip.w / 2, clip.h / 2],
        u_radius: Math.max(0, Math.min(g.contentRadius, clip.w / 2, clip.h / 2)),
        u_hairline: CONTENT_HAIRLINE_ALPHA,
        u_placeholder: placeholder,
        u_frame: 0,
      });

      const frame = f.frame;
      if (frame !== null) {
        const crop = f.ctx.crop;
        const filter = chooseContentFilter(
          outputPxPerTexel(g, crop, { width: frame.width, height: frame.height }),
          frame.levels,
          f.ctx.quality,
        );
        frame.prepareLevel(filter.lod);
        frame.bind(0);
        const uv = outputToTextureUv(g, crop);
        const bounds = cropUvRect(crop);
        const du = bounds.u1 - bounds.u0;
        const dv = bounds.v1 - bounds.v0;
        const velocity = f.ctx.cameraVelocity;
        const exposure = f.ctx.style.motionBlur.enabled ? f.ctx.style.motionBlur.intensity * (f.ctx.playbackSpeed ?? 1) / 60 : 0;
        const view = f.ctx.viewport;
        program.setAll({
          u_hasFrame: 1,
          u_uvMap: [uv.sx, uv.sy, uv.ox, uv.oy],
          u_uvBounds: [bounds.u0, bounds.v0, bounds.u1, bounds.v1],
          u_lod: filter.lod,
          u_blur: [(velocity?.vx ?? 0) * du * exposure, (velocity?.vy ?? 0) * dv * exposure,
            (velocity?.vScale ?? 0) * exposure / view.scale],
          u_blurCenter: [bounds.u0 + view.cx * du, bounds.v0 + view.cy * dv],
          u_bicubic: filter.bicubic ? 1 : 0,
        });
      } else {
        program.setAll({ u_hasFrame: 0 });
      }

      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      quad.draw();
      gl.disable(gl.BLEND);
    },
    dispose(): void {
      program.dispose();
    },
  };
}
