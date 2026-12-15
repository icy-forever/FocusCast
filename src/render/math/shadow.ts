/**
 * Content_Rect drop shadow (Requirement 15.4): the user's shadow plus a tighter "contact" shadow
 * close to the frame, which together read as a soft, grounded elevation.
 */
import type { Layout } from '../../domain/layout';
import type { DeepReadonly } from '../../domain/model';

/** Contact layer relative to the main shadow. */
export const CONTACT_SHADOW = Object.freeze({ opacity: 0.35, blur: 0.25, offset: 0.3 });

/**
 * Smallest Gaussian σ used for a shadow layer, px. Keeps the analytic shadow finite for blur 0 (a
 * hard shadow with a half-pixel soft edge).
 */
export const MIN_SHADOW_SIGMA_PX = 0.5;

/** One Gaussian-blurred rounded-rectangle shadow, in the space of the Layout (scene px). */
export interface ShadowLayer {
  offsetX: number;
  offsetY: number;
  /** Gaussian σ. The style's blur is a CSS-style blur radius, σ = blur / 2. */
  sigma: number;
  opacity: number;
}

/** Shadow layers to draw, main first; empty when the shadow is fully transparent. */
export function shadowLayers(shadow: DeepReadonly<Layout['shadow']>): ShadowLayer[] {
  const opacity = Math.min(Math.max(shadow.opacity, 0), 1);
  if (opacity <= 0) return [];
  const sigma = Math.max(MIN_SHADOW_SIGMA_PX, shadow.blurPx / 2);
  return [
    { offsetX: shadow.offsetXPx, offsetY: shadow.offsetYPx, sigma, opacity },
    {
      offsetX: shadow.offsetXPx * CONTACT_SHADOW.offset,
      offsetY: shadow.offsetYPx * CONTACT_SHADOW.offset,
      sigma: Math.max(MIN_SHADOW_SIGMA_PX, (shadow.blurPx * CONTACT_SHADOW.blur) / 2),
      opacity: opacity * CONTACT_SHADOW.opacity,
    },
  ];
}
