/**
 * Analytic drop shadow of a rounded rectangle: the exact Gaussian blur along x (closed form via
 * erf) integrated numerically along y. After Evan Wallace, "Fast Rounded Rectangle Shadows"
 * (2015). No blur passes, so the shadow stays crisp and smooth at any zoom.
 *
 * Linked into the background shader so that background and shadow are composited in linear light
 * and quantized to 8 bits once, with dither (a separate blended pass would band in the soft falloff).
 */
import { MAX_SHADOW_LAYERS } from '../math/pack';

export const GLSL_SHADOW = `
#define MAX_SHADOWS ${MAX_SHADOW_LAYERS}
#define SHADOW_SAMPLES 6
uniform int u_shadowCount;
uniform vec4 u_shadowRect;              // center xy, half size zw (scene px)
uniform float u_shadowRadius;           // corner radius (scene px)
uniform vec4 u_shadows[MAX_SHADOWS];    // offset xy, sigma, opacity

vec2 erf2(vec2 x) {
  vec2 s = sign(x);
  vec2 a = abs(x);
  x = 1.0 + (0.278393 + (0.230389 + 0.078108 * (a * a)) * a) * a;
  x *= x;
  return s - s / (x * x);
}

float gaussian(float x, float sigma) {
  return exp(-(x * x) / (2.0 * sigma * sigma)) / (2.5066282746 * sigma);
}

// Blurred coverage along x of the box slice at height y.
float roundedBoxShadowX(float x, float y, float sigma, float corner, vec2 halfSize) {
  float delta = min(halfSize.y - corner - abs(y), 0.0);
  float curved = halfSize.x - corner + sqrt(max(0.0, corner * corner - delta * delta));
  vec2 integral = 0.5 + 0.5 * erf2((x + vec2(-curved, curved)) * (0.70710678 / sigma));
  return integral.y - integral.x;
}

// Coverage of the blurred box centered at the origin, at point p.
float roundedBoxShadow(vec2 halfSize, vec2 p, float sigma, float corner) {
  float low = p.y - halfSize.y;
  float high = p.y + halfSize.y;
  float start = clamp(-3.0 * sigma, low, high);
  float end = clamp(3.0 * sigma, low, high);
  float stepSize = (end - start) / float(SHADOW_SAMPLES);
  float y = start + stepSize * 0.5;
  float value = 0.0;
  for (int i = 0; i < SHADOW_SAMPLES; i++) {
    value += roundedBoxShadowX(p.x, p.y - y, sigma, corner, halfSize) * gaussian(y, sigma) * stepSize;
    y += stepSize;
  }
  return value;
}

// Combined opacity of all shadow layers at scene point q (black shadow, so color *= 1 - result).
float shadowCoverage(vec2 q) {
  float covered = 0.0;
  for (int i = 0; i < MAX_SHADOWS; i++) {
    if (i >= u_shadowCount) break;
    vec4 s = u_shadows[i];
    float m = roundedBoxShadow(u_shadowRect.zw, q - (u_shadowRect.xy + s.xy), s.z, u_shadowRadius);
    covered = 1.0 - (1.0 - covered) * (1.0 - clamp(m, 0.0, 1.0) * s.w);
  }
  return covered;
}
`;
