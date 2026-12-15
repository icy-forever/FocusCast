/**
 * GLSL ES 3.00 building blocks shared by the pass shaders. Shaders are TypeScript strings so they
 * need no bundler loader and can be composed from these chunks.
 */

export const GLSL_VERSION = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

/**
 * Places the unit quad at a target-px rectangle. Every pass draws with it: full-target passes use
 * the whole target, the content pass only the Content_Rect.
 */
export const QUAD_VERTEX_SHADER = `${GLSL_VERSION}
layout(location = 0) in vec2 a_pos;
uniform vec4 u_quad;     // target px: x, y, w, h
uniform mat3 u_pxToClip;
void main() {
  vec2 p = u_quad.xy + a_pos * u_quad.zw;
  gl_Position = vec4((u_pxToClip * vec3(p, 1.0)).xy, 0.0, 1.0);
}
`;

/** Fragment position in target px (top-left origin, y down, pixel centers at .5). */
export const GLSL_TARGET = `
uniform vec2 u_targetSize;
uniform float u_flipY;
vec2 targetPx() {
  return vec2(gl_FragCoord.x, u_flipY > 0.5 ? u_targetSize.y - gl_FragCoord.y : gl_FragCoord.y);
}
`;

/** Exact sRGB transfer functions (IEC 61966-2-1). */
export const GLSL_COLOR = `
vec3 srgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, vec3(lessThanEqual(c, vec3(0.04045))));
}
vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, vec3(lessThanEqual(c, vec3(0.0031308))));
}
`;

/**
 * Integer hash (pcg3d, Jarzynski & Olano 2020) and the per-pixel noise built on it. Stable per
 * pixel: the same pixel always gets the same value, so exported frames are deterministic and the
 * noise never crawls.
 */
export const GLSL_NOISE = `
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 hash3(uvec3 v) {
  return vec3(pcg3d(v)) * (1.0 / 4294967296.0);
}
// Triangular-PDF noise in [-1, 1], independent per channel.
vec3 tpdfNoise(vec2 fragCoord) {
  uvec2 p = uvec2(fragCoord);
  return hash3(uvec3(p, 0x9E37u)) + hash3(uvec3(p, 0x85EBu)) - 1.0;
}
// sRGB output with ±1/255 TPDF dither: breaks up banding in 8-bit output and H.264.
vec3 ditherSrgb(vec3 srgb, vec2 fragCoord) {
  return srgb + tpdfNoise(fragCoord) * (1.0 / 255.0);
}
`;
