/**
 * Textures and render targets.
 *
 * All textures are stored with row 0 at the top (UNPACK_FLIP_Y off; offscreen passes write with
 * `flipY: false`), so UV (0, 0) is always the top-left corner.
 */
import type { Size } from '../../domain/layout';
import { mipLevelCount } from '../math/transform';

/** Width and height of anything WebGL can upload, or null when it has no picture yet. */
export function texImageSourceSize(src: TexImageSource): Size | null {
  let width: number;
  let height: number;
  if ('displayWidth' in src) {
    // VideoFrame
    width = src.displayWidth;
    height = src.displayHeight;
  } else if ('videoWidth' in src) {
    // HTMLVideoElement: 0×0 until metadata is loaded; no picture until a frame is decoded.
    if (src.readyState < 2) return null;
    width = src.videoWidth;
    height = src.videoHeight;
  } else if ('naturalWidth' in src) {
    if (!src.complete) return null;
    width = src.naturalWidth;
    height = src.naturalHeight;
  } else {
    width = src.width;
    height = src.height;
  }
  return width > 0 && height > 0 ? { width, height } : null;
}

function setSampling(gl: WebGL2RenderingContext, minFilter: number, magFilter: number): void {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magFilter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

function uploadState(gl: WebGL2RenderingContext): void {
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
}

/**
 * The captured screen frame, re-uploaded every frame. Stored as plain RGBA8 (sRGB values are
 * sampled and written unchanged, so opaque content pixels pass through bit-exact). Allocated with a
 * full mip chain; mipmaps are only generated when a frame is minified past 2:1.
 */
export class FrameTexture {
  private texture: WebGLTexture | null = null;
  private mipsValid = false;
  width = 0;
  height = 0;
  levels = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {}

  upload(src: TexImageSource, size: Readonly<Size>): void {
    const gl = this.gl;
    if (this.texture === null || size.width !== this.width || size.height !== this.height) {
      if (this.texture !== null) gl.deleteTexture(this.texture);
      this.texture = gl.createTexture();
      this.width = size.width;
      this.height = size.height;
      this.levels = mipLevelCount(size.width, size.height);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texStorage2D(gl.TEXTURE_2D, this.levels, gl.RGBA8, size.width, size.height);
      // Shaders pick the level explicitly with textureLod; within a level, bilinear.
      setSampling(gl, gl.LINEAR_MIPMAP_NEAREST, gl.LINEAR);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
    }
    uploadState(gl);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    this.mipsValid = false;
  }

  /** Makes levels 1..n match level 0 when `level` > 0 is about to be sampled. */
  prepareLevel(level: number): void {
    if (level <= 0 || this.mipsValid || this.texture === null) return;
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.texture);
    this.gl.generateMipmap(this.gl.TEXTURE_2D);
    this.mipsValid = true;
  }

  bind(unit: number): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.texture);
  }

  dispose(): void {
    if (this.texture !== null) this.gl.deleteTexture(this.texture);
    this.texture = null;
    this.width = this.height = this.levels = 0;
  }
}

/**
 * A static image (user background picture). SRGB8_ALPHA8, so sampling, filtering and mipmapping
 * happen in linear light; trilinear filtering keeps large photos alias-free at any zoom.
 */
export class ImageTexture {
  private texture: WebGLTexture | null;
  readonly width: number;
  readonly height: number;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    src: TexImageSource,
    size: Readonly<Size>,
  ) {
    this.width = size.width;
    this.height = size.height;
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texStorage2D(gl.TEXTURE_2D, mipLevelCount(size.width, size.height), gl.SRGB8_ALPHA8, size.width, size.height);
    setSampling(gl, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
    uploadState(gl);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  bind(unit: number): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.texture);
  }

  dispose(): void {
    if (this.texture !== null) this.gl.deleteTexture(this.texture);
    this.texture = null;
  }
}

export type TargetFormat = 'rgba8' | 'rgba16f';

/** Offscreen color target: texture + framebuffer, bilinear, clamp-to-edge. */
export class RenderTarget {
  readonly texture: WebGLTexture | null;
  readonly framebuffer: WebGLFramebuffer | null;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    readonly width: number,
    readonly height: number,
    readonly format: TargetFormat,
  ) {
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format === 'rgba16f' ? gl.RGBA16F : gl.RGBA8, width, height);
    setSampling(gl, gl.LINEAR, gl.LINEAR);
    this.framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) {
      this.dispose();
      throw new Error(`Render target ${width}x${height} ${format} is incomplete (0x${status.toString(16)})`);
    }
  }

  bind(unit: number): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.texture);
  }

  dispose(): void {
    this.gl.deleteFramebuffer(this.framebuffer);
    this.gl.deleteTexture(this.texture);
  }
}

/**
 * Reuses render targets between frames. A pass acquires what it needs and releases targets it
 * does not keep; targets it keeps (a cache) stay acquired until released.
 */
export class TargetPool {
  private readonly free: RenderTarget[] = [];
  private readonly used = new Set<RenderTarget>();

  constructor(private readonly gl: WebGL2RenderingContext) {}

  acquire(width: number, height: number, format: TargetFormat): RenderTarget {
    const i = this.free.findIndex((t) => t.width === width && t.height === height && t.format === format);
    const target = i >= 0 ? this.free.splice(i, 1)[0] : undefined;
    const result = target ?? new RenderTarget(this.gl, width, height, format);
    this.used.add(result);
    return result;
  }

  release(target: RenderTarget | null | undefined): void {
    if (!target || !this.used.delete(target)) return;
    this.free.push(target);
  }

  /** Deletes the idle targets (e.g. after a resize made them useless). */
  trim(): void {
    for (const t of this.free.splice(0)) t.dispose();
  }

  dispose(): void {
    this.trim();
    for (const t of this.used) t.dispose();
    this.used.clear();
  }
}
