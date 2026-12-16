/**
 * WebGL2 compositor (design.md "Compositor"): one `render(frame, ctx)` used by both the preview
 * player and the offscreen export renderer (Requirement 22.1), so what is previewed is what is
 * exported.
 *
 * A frame is drawn by running passes in z-order into the canvas:
 *   1. background — background (solid / gradient / wallpaper / image, optional blur) and the
 *      Content_Rect drop shadow, through the scene transform in 'whole' zoom mode.
 *   2. content    — the screen picture clipped to the rounded Content_Rect.
 * Later layers (spotlight, click effects, cursor, webcam, annotations, keystrokes) are additional
 * `PassFactory`s inserted into `DEFAULT_PASSES` (see `passes/types.ts`).
 *
 * Context loss: on `webglcontextlost` every GL object is dropped; on `webglcontextrestored` the
 * passes are created again and registered images are re-uploaded from the sources kept here.
 * `render` is a no-op while the context is lost.
 */
import { getWebGL2, probeCaps, type CompositorCanvas, type OutputTarget } from './gl/context';
import { createQuad } from './gl/quad';
import { FrameTexture, ImageTexture, TargetPool, texImageSourceSize } from './gl/textures';
import { computeFrameGeometry } from './math/geometry';
import { flipRowsInPlace } from './math/pixels';
import { createBackgroundPass } from './passes/background';
import { createContentPass } from './passes/content';
import { createPointerPass } from './passes/pointer';
import { createOverlaysPass } from './passes/overlays';
import type { GlEnv, Pass, PassFactory, PassFrame } from './passes/types';
import type { Compositor, FrameContext, FrameSource } from './types';

/** Passes in drawing order (bottom to top). */
export const DEFAULT_PASSES: readonly PassFactory[] = Object.freeze([createBackgroundPass, createContentPass, createPointerPass, createOverlaysPass]);

export interface CompositorOptions {
  /** Keep the drawing buffer after compositing (needed for `toDataURL` or late readback). */
  preserveDrawingBuffer?: boolean;
  /** Pass list override, mainly for tests and harnesses. Defaults to DEFAULT_PASSES. */
  passes?: readonly PassFactory[];
}

interface GlState {
  env: GlEnv;
  passes: Pass[];
  frameTexture: FrameTexture;
  webcamTexture: FrameTexture;
  images: Map<string, ImageTexture>;
}

interface ImageSource {
  source: TexImageSource;
  version: number;
}

export function createCompositor(canvas: CompositorCanvas, options: CompositorOptions = {}): Compositor {
  const gl = getWebGL2(canvas, { preserveDrawingBuffer: options.preserveDrawingBuffer ?? false });
  const factories = options.passes ?? DEFAULT_PASSES;
  const imageSources = new Map<string, ImageSource>();
  let nextImageVersion = 1;
  let state: GlState | null = null;
  let lost = gl.isContextLost();
  let disposed = false;

  function destroyState(deleteObjects: boolean): void {
    const s = state;
    state = null;
    if (s === null || !deleteObjects) return;
    for (const pass of s.passes) pass.dispose();
    s.frameTexture.dispose();
    s.webcamTexture.dispose();
    for (const texture of s.images.values()) texture.dispose();
    s.env.pool.dispose();
    s.env.quad.dispose();
  }

  function createState(): GlState {
    const images = new Map<string, ImageTexture>();
    const env: GlEnv = {
      gl,
      caps: probeCaps(gl),
      quad: createQuad(gl),
      pool: new TargetPool(gl),
      images: {
        get(key) {
          const existing = images.get(key);
          if (existing !== undefined) return existing;
          const entry = imageSources.get(key);
          const size = entry === undefined ? null : texImageSourceSize(entry.source);
          if (entry === undefined || size === null) return undefined;
          const texture = new ImageTexture(gl, entry.source, size);
          images.set(key, texture);
          return texture;
        },
        version: (key) => imageSources.get(key)?.version ?? 0,
      },
    };
    const passes: Pass[] = [];
    try {
      for (const factory of factories) passes.push(factory(env));
    } catch (error) {
      for (const pass of passes) pass.dispose();
      env.pool.dispose();
      env.quad.dispose();
      throw error;
    }
    return { env, passes, frameTexture: new FrameTexture(gl), webcamTexture: new FrameTexture(gl), images };
  }

  const onLost = (event: Event) => {
    // Without preventDefault the browser never restores the context.
    event.preventDefault();
    lost = true;
    destroyState(false);
  };
  const onRestored = () => {
    lost = false;
  };
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  function assertUsable(): void {
    if (disposed) throw new Error('Compositor has been disposed');
  }

  function resize(width: number, height: number): void {
    assertUsable();
    if (!(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0)) {
      throw new RangeError(`Canvas size must be positive integers, got ${width}x${height}`);
    }
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
    state?.env.pool.trim();
  }

  return {
    get contextLost() {
      return lost;
    },
    resize,
    render(frame: FrameSource | null, ctx: FrameContext, webcam?: FrameSource | null): void {
      assertUsable();
      if (lost || gl.isContextLost()) return;
      const { width, height } = ctx.layout.canvas;
      resize(width, height);
      state ??= createState();

      let uploaded: FrameTexture | null = null;
      const size = frame === null ? null : texImageSourceSize(frame);
      if (frame !== null && size !== null) {
        state.frameTexture.upload(frame, size);
        uploaded = state.frameTexture;
      }

      let second: FrameTexture | null = null;
      const secondary = ctx.webcam && webcam ? texImageSourceSize(webcam) : null;
      if (secondary && webcam) {
        state.webcamTexture.upload(webcam, secondary);
        second = state.webcamTexture;
      }
      const target: OutputTarget = { framebuffer: null, width, height, flipY: true };
      const passFrame: PassFrame = {
        ctx,
        geometry: computeFrameGeometry(ctx.layout, ctx.viewport, ctx.style.zoomMode),
        target,
        frame: uploaded, webcam: second,
      };
      for (const pass of state.passes) pass.render(passFrame);
    },
    setImageAsset(key: string, image: TexImageSource): void {
      assertUsable();
      imageSources.set(key, { source: image, version: nextImageVersion++ });
      const old = state?.images.get(key);
      if (old !== undefined) {
        old.dispose();
        state?.images.delete(key);
      }
    },
    removeImageAsset(key: string): void {
      assertUsable();
      imageSources.delete(key);
      const old = state?.images.get(key);
      if (old !== undefined) {
        old.dispose();
        state?.images.delete(key);
      }
    },
    readPixels(): Uint8Array {
      assertUsable();
      const width = gl.drawingBufferWidth;
      const height = gl.drawingBufferHeight;
      const pixels = new Uint8Array(width * height * 4);
      if (lost || gl.isContextLost()) return pixels;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return flipRowsInPlace(pixels, width, height);
    },
    dispose(): void {
      if (disposed) return;
      destroyState(!lost && !gl.isContextLost());
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      imageSources.clear();
      disposed = true;
    },
  };
}
