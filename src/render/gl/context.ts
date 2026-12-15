/**
 * WebGL2 context creation and the render-target abstraction passes draw into.
 */
import { pxToClipMatrix, type Mat3, type TargetInfo } from '../math/transform';

export type CompositorCanvas = HTMLCanvasElement | OffscreenCanvas;

export interface ContextOptions {
  /** Keep the drawing buffer after compositing, for toDataURL/readPixels outside the render task. */
  preserveDrawingBuffer?: boolean;
}

export interface GlCaps {
  /** RGBA16F render targets (EXT_color_buffer_float); otherwise intermediates are RGBA8 sRGB. */
  floatTargets: boolean;
  maxTextureSize: number;
}

/**
 * Opaque canvas, no MSAA (passes antialias analytically), no depth/stencil. Premultiplied alpha is
 * irrelevant with an opaque canvas and is turned off.
 */
export function getWebGL2(canvas: CompositorCanvas, options: ContextOptions = {}): WebGL2RenderingContext {
  const attributes: WebGLContextAttributes = {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    powerPreference: 'high-performance',
  };
  const gl = canvas.getContext('webgl2', attributes) as WebGL2RenderingContext | null;
  if (gl === null) throw new Error('WebGL2 is not available; the compositor needs a WebGL2-capable GPU');
  return gl;
}

export function probeCaps(gl: WebGL2RenderingContext): GlCaps {
  return {
    floatTargets: gl.getExtension('EXT_color_buffer_float') !== null,
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
  };
}

/** Where a pass draws: the canvas (framebuffer null) or an offscreen target. */
export interface OutputTarget extends TargetInfo {
  framebuffer: WebGLFramebuffer | null;
}

export function bindOutputTarget(gl: WebGL2RenderingContext, target: Readonly<OutputTarget>): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
  gl.viewport(0, 0, target.width, target.height);
}

/**
 * Uniforms every pass shader shares (see `GLSL_TARGET`): target size, row order and the
 * target-px → clip matrix for the quad vertex shader.
 */
export function targetUniforms(target: Readonly<OutputTarget>): {
  u_targetSize: [number, number];
  u_flipY: number;
  u_pxToClip: Mat3;
} {
  return {
    u_targetSize: [target.width, target.height],
    u_flipY: target.flipY ? 1 : 0,
    u_pxToClip: pxToClipMatrix(target),
  };
}
