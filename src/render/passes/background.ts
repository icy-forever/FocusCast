/**
 * Backdrop pass: background (Requirements 15.1, 15.2) with the Content_Rect drop shadow (15.4).
 *
 * One full-target draw evaluates the background at every output pixel's scene position (through
 * the inverse scene transform in 'whole' zoom mode), so solid, gradient, wallpaper and image
 * backgrounds stay sharp at any zoom. The shadow (`../shaders/shadow.ts`) is computed in the same
 * draw: both are composited in linear light and quantized once, with dither.
 *
 * Blurred backgrounds are rendered once at reduced resolution, blurred separably, and cached until
 * the background, the canvas size or the image changes; the per-frame draw only samples the cache.
 */
import type { Layout, Size } from '../../domain/layout';
import type { Background, DeepReadonly } from '../../domain/model';
import { bindOutputTarget, targetUniforms, type OutputTarget } from '../gl/context';
import { createProgram } from '../gl/program';
import type { RenderTarget, TargetFormat } from '../gl/textures';
import { backgroundBlurSigmaPx, blurDownscale, linearSampledTaps, MAX_BLUR_PAIRS, MIN_BLUR_SIGMA_PX } from '../math/blur';
import { hexToLinearPremultiplied } from '../math/color';
import { coverFitUv } from '../math/fit';
import { cssGradientLine } from '../math/gradient';
import { packGradientStops, packShadowLayers, packWallpaper } from '../math/pack';
import { shadowLayers } from '../math/shadow';
import { BACKGROUND_FRAGMENT_SHADER, BG_MODE, BG_OUTPUT } from '../shaders/background';
import { BLUR_FRAGMENT_SHADER } from '../shaders/blur';
import { QUAD_VERTEX_SHADER } from '../shaders/common';
import { DEFAULT_WALLPAPER_ID, getWallpaper, type WallpaperDef } from '../wallpapers';
import type { GlEnv, Pass, PassFrame } from './types';

/** Shown while a background image is not registered (yet). */
export const MISSING_IMAGE_COLOR = '#141418';

const UNIT_IMAGE = 1;
const UNIT_CACHE = 2;

function wallpaperFor(id: string): WallpaperDef {
  const def = getWallpaper(id) ?? getWallpaper(DEFAULT_WALLPAPER_ID);
  if (def === undefined) throw new Error(`Default wallpaper "${DEFAULT_WALLPAPER_ID}" is missing`);
  return def;
}

function offscreen(t: RenderTarget): OutputTarget {
  return { framebuffer: t.framebuffer, width: t.width, height: t.height, flipY: false };
}

export function createBackgroundPass(env: GlEnv): Pass {
  const { gl, quad, pool } = env;
  const program = createProgram(gl, 'background', QUAD_VERTEX_SHADER, BACKGROUND_FRAGMENT_SHADER);
  const blur = createProgram(gl, 'background blur', QUAD_VERTEX_SHADER, BLUR_FRAGMENT_SHADER);
  const intermediate: TargetFormat = env.caps.floatTargets ? 'rgba16f' : 'rgba8';
  let cache: { key: string; target: RenderTarget } | null = null;

  const unbind = (unit: number) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, null);
  };

  /** Selects the background source and sets its uniforms. The background program must be in use. */
  function setSource(bg: DeepReadonly<Background>, scene: Readonly<Size>): void {
    switch (bg.type) {
      case 'solid':
        program.setAll({ u_mode: BG_MODE.solid, u_solid: hexToLinearPremultiplied(bg.color) });
        return;
      case 'gradient': {
        const line = cssGradientLine(bg.angle, scene);
        const stops = packGradientStops(bg.stops);
        program.setAll({
          u_mode: BG_MODE.gradient,
          u_stopColors: stops.colors,
          u_stopPos: stops.positions,
          u_gradStart: [line.start.x, line.start.y],
          u_gradDir: [line.dir.x, line.dir.y],
          u_gradLen: Math.max(line.length, 1e-6),
        });
        return;
      }
      case 'wallpaper': {
        const wp = packWallpaper(wallpaperFor(bg.id));
        program.setAll({ u_mode: BG_MODE.wallpaper, u_wpBase: wp.base, u_wpBlobs: wp.blobs, u_wpColors: wp.blobColors });
        return;
      }
      case 'image': {
        const image = env.images.get(bg.path);
        if (image === undefined) {
          program.setAll({ u_mode: BG_MODE.solid, u_solid: hexToLinearPremultiplied(MISSING_IMAGE_COLOR) });
          return;
        }
        const uv = coverFitUv(image, scene);
        image.bind(UNIT_IMAGE);
        program.setAll({ u_mode: BG_MODE.image, u_imageUv: [uv.scaleU, uv.scaleV, uv.offsetU, uv.offsetV] });
        return;
      }
    }
  }

  function setShadow(layout: DeepReadonly<Layout>): void {
    const r = layout.contentRect;
    const shadows = packShadowLayers(shadowLayers(layout.shadow));
    program.setAll({
      u_shadowCount: shadows.count,
      u_shadows: shadows.layers,
      u_shadowRect: [r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2],
      u_shadowRadius: Math.max(0, Math.min(layout.cornerRadiusPx, r.w / 2, r.h / 2)),
    });
  }

  function dropCache(): void {
    if (cache !== null) pool.release(cache.target);
    cache = null;
  }

  function blurPass(source: RenderTarget, dest: RenderTarget, step: [number, number]): void {
    const out = offscreen(dest);
    bindOutputTarget(gl, out);
    source.bind(0);
    blur.setAll({ ...targetUniforms(out), u_quad: [0, 0, out.width, out.height], u_step: step });
    quad.draw();
  }

  /** The blurred background texture for this style and canvas size, from cache when possible. */
  function blurred(bg: DeepReadonly<Exclude<Background, { type: 'solid' }>>, scene: Readonly<Size>, sigma: number): RenderTarget {
    const imageVersion = bg.type === 'image' ? env.images.version(bg.path) : 0;
    const key = `${JSON.stringify(bg)}|${scene.width}x${scene.height}|${imageVersion}`;
    if (cache !== null && cache.key === key) return cache.target;
    dropCache();

    const d = blurDownscale(sigma);
    const w = Math.max(1, Math.ceil(scene.width / d));
    const h = Math.max(1, Math.ceil(scene.height / d));
    const a = pool.acquire(w, h, intermediate);
    const b = pool.acquire(w, h, intermediate);

    // 1. Unblurred background at the reduced resolution, no shadow, no grain or dither.
    const outA = offscreen(a);
    bindOutputTarget(gl, outA);
    gl.disable(gl.BLEND);
    program.use();
    unbind(UNIT_IMAGE);
    unbind(UNIT_CACHE);
    program.setAll({
      ...targetUniforms(outA),
      u_quad: [0, 0, w, h],
      u_sceneSize: [scene.width, scene.height],
      u_pxToScene: [scene.width / w, scene.height / h, 0, 0],
      u_image: UNIT_IMAGE,
      u_cache: UNIT_CACHE,
      u_output: intermediate === 'rgba16f' ? BG_OUTPUT.linear : BG_OUTPUT.srgb,
      u_grain: 0,
      u_shadowCount: 0,
    });
    setSource(bg, scene);
    quad.draw();

    // 2. Separable Gaussian: horizontal a → b, vertical b → a.
    const taps = linearSampledTaps(sigma / d);
    const offsets = new Float32Array(MAX_BLUR_PAIRS);
    const weights = new Float32Array(MAX_BLUR_PAIRS);
    offsets.set(taps.offsets.slice(0, MAX_BLUR_PAIRS));
    weights.set(taps.weights.slice(0, MAX_BLUR_PAIRS));
    blur.use();
    blur.setAll({
      u_source: 0,
      u_center: taps.center,
      u_offsets: offsets,
      u_weights: weights,
      u_pairs: Math.min(taps.offsets.length, MAX_BLUR_PAIRS),
    });
    blurPass(a, b, [1 / w, 0]);
    blurPass(b, a, [0, 1 / h]);
    unbind(0);
    pool.release(b);

    cache = { key, target: a };
    return a;
  }

  return {
    id: 'background',
    render(f: PassFrame): void {
      const { layout, style } = f.ctx;
      const scene = layout.canvas;
      const bg = style.background;
      const sigma = bg.type === 'solid' ? 0 : backgroundBlurSigmaPx(bg.blur, scene);
      let cached: RenderTarget | null = null;
      if (bg.type !== 'solid' && sigma >= MIN_BLUR_SIGMA_PX) cached = blurred(bg, scene, sigma);
      else dropCache();

      const st = f.geometry.backdrop;
      bindOutputTarget(gl, f.target);
      gl.disable(gl.BLEND);
      program.use();
      unbind(UNIT_IMAGE);
      unbind(UNIT_CACHE);
      program.setAll({
        ...targetUniforms(f.target),
        u_quad: [0, 0, f.target.width, f.target.height],
        u_sceneSize: [scene.width, scene.height],
        u_pxToScene: [1 / st.scale, 1 / st.scale, -st.tx / st.scale, -st.ty / st.scale],
        u_image: UNIT_IMAGE,
        u_cache: UNIT_CACHE,
        u_output: BG_OUTPUT.final,
        u_grain: bg.type === 'wallpaper' ? wallpaperFor(bg.id).grain : 0,
      });
      if (cached !== null) {
        cached.bind(UNIT_CACHE);
        program.setAll({ u_mode: BG_MODE.cached, u_cacheSrgb: intermediate === 'rgba8' ? 1 : 0 });
      } else {
        setSource(bg, scene);
      }
      setShadow(layout);
      quad.draw();
      unbind(UNIT_IMAGE);
      unbind(UNIT_CACHE);
    },
    dispose(): void {
      dropCache();
      program.dispose();
      blur.dispose();
    },
  };
}
