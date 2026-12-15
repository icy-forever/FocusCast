/**
 * Texture-coordinate helpers. Texture UVs have their origin at the top-left texel corner, v grows
 * downward: frames are uploaded without UNPACK_FLIP_Y, so row 0 of the image is v = 0.
 */
import type { Size } from '../../domain/layout';
import type { Crop } from '../../domain/model';

/** Per-axis affine map uv' = uv · scale + offset. */
export interface UvTransform {
  scaleU: number;
  scaleV: number;
  offsetU: number;
  offsetV: number;
}

export interface UvRect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

/**
 * "Cover" fit (CSS `object-fit: cover`): the image is scaled uniformly until it covers the target
 * and centered; the overflow is cut off. Maps target UV [0, 1]² → image UV.
 */
export function coverFitUv(image: Readonly<Size>, target: Readonly<Size>): UvTransform {
  const imageAspect = image.width / image.height;
  const targetAspect = target.width / target.height;
  if (!(imageAspect > 0 && targetAspect > 0 && Number.isFinite(imageAspect) && Number.isFinite(targetAspect))) {
    return { scaleU: 1, scaleV: 1, offsetU: 0, offsetV: 0 };
  }
  if (imageAspect > targetAspect) {
    // Wider than the target: full height, crop left and right.
    const scaleU = targetAspect / imageAspect;
    return { scaleU, scaleV: 1, offsetU: (1 - scaleU) / 2, offsetV: 0 };
  }
  const scaleV = imageAspect / targetAspect;
  return { scaleU: 1, scaleV, offsetU: 0, offsetV: (1 - scaleV) / 2 };
}

/** Region of the captured frame that remains after the crop (the Source_Frame), in texture UV. */
export function cropUvRect(crop: Readonly<Crop>): UvRect {
  return { u0: crop.left, v0: crop.top, u1: 1 - crop.right, v1: 1 - crop.bottom };
}
