/**
 * Pass interface. The compositor runs its passes in order, each drawing into the same output
 * target. A pass owns its GL objects; it is created from a `GlEnv` after the context exists and is
 * created again after a context loss (its old objects are already gone then).
 *
 * Adding a layer (cursor, click effects, spotlight, …) = write a `PassFactory` and insert it into
 * `DEFAULT_PASSES` in `../compositor.ts` at its z-position. Everything a pass needs per frame is in
 * `PassFrame`; extend `FrameContext` for new per-frame data.
 */
import type { GlCaps, OutputTarget } from '../gl/context';
import type { Quad } from '../gl/quad';
import type { FrameTexture, ImageTexture, TargetPool } from '../gl/textures';
import type { FrameGeometry } from '../math/geometry';
import type { FrameContext } from '../types';

/** Registered images (user backgrounds), uploaded lazily. */
export interface ImageAssets {
  get(key: string): ImageTexture | undefined;
  /** Changes whenever the image for `key` is replaced; 0 when absent. Use it in cache keys. */
  version(key: string): number;
}

export interface GlEnv {
  readonly gl: WebGL2RenderingContext;
  readonly caps: GlCaps;
  /** Unit quad at attribute 0, for `QUAD_VERTEX_SHADER`. */
  readonly quad: Quad;
  /** Shared offscreen targets. */
  readonly pool: TargetPool;
  readonly images: ImageAssets;
}

export interface PassFrame {
  readonly ctx: FrameContext;
  readonly geometry: FrameGeometry;
  /** The canvas. Passes bind it (and set blend state) themselves. */
  readonly target: OutputTarget;
  /** The screen frame uploaded for this render, or null for the placeholder. */
  readonly frame: FrameTexture | null;
  readonly webcam?: FrameTexture | null;
}

export interface Pass {
  readonly id: string;
  render(frame: PassFrame): void;
  dispose(): void;
}

export type PassFactory = (env: GlEnv) => Pass;
