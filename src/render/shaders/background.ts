/**
 * Background + shadow fragment shader (Requirements 15.1, 15.2, 15.4).
 *
 * Every fragment maps its target px p to a scene point q = p · u_pxToScene.xy + u_pxToScene.zw
 * (the inverse scene transform in 'whole' zoom mode, identity in 'content' mode, a resolution
 * change when rendering the blur source). The background is evaluated procedurally at q in linear
 * light with premultiplied alpha over black, darkened by the analytic shadow, then encoded:
 *   OUT_FINAL   sRGB + wallpaper grain + TPDF dither (the canvas)
 *   OUT_LINEAR  linear light (RGBA16F blur intermediates)
 *   OUT_SRGB    sRGB without noise (RGBA8 blur intermediates when float targets are missing)
 */
import { MAX_GRADIENT_STOPS, WALLPAPER_BLOB_COUNT } from '../math/pack';
import { GLSL_COLOR, GLSL_NOISE, GLSL_TARGET, GLSL_VERSION } from './common';
import { GLSL_SHADOW } from './shadow';

export const BG_MODE = Object.freeze({ solid: 0, gradient: 1, wallpaper: 2, image: 3, cached: 4 });
export const BG_OUTPUT = Object.freeze({ final: 0, linear: 1, srgb: 2 });

export const BACKGROUND_FRAGMENT_SHADER = `${GLSL_VERSION}
${GLSL_TARGET}
${GLSL_COLOR}
${GLSL_NOISE}
${GLSL_SHADOW}
#define MAX_STOPS ${MAX_GRADIENT_STOPS}
#define WALLPAPER_BLOBS ${WALLPAPER_BLOB_COUNT}

uniform int u_mode;
uniform int u_output;
uniform vec2 u_sceneSize;
uniform vec4 u_pxToScene;

uniform vec4 u_solid;                        // linear premultiplied
uniform vec4 u_stopColors[MAX_STOPS];        // linear premultiplied
uniform float u_stopPos[MAX_STOPS];
uniform vec2 u_gradStart;
uniform vec2 u_gradDir;
uniform float u_gradLen;
uniform vec3 u_wpBase;
uniform vec4 u_wpBlobs[WALLPAPER_BLOBS];     // center xy (normalized), radius (long edge), strength
uniform vec3 u_wpColors[WALLPAPER_BLOBS];
uniform float u_grain;                       // peak-to-peak, sRGB units
uniform sampler2D u_image;                   // SRGB8_ALPHA8: samples are linear, straight alpha
uniform vec4 u_imageUv;                      // scene UV -> image UV: scale xy, offset zw
uniform sampler2D u_cache;
uniform int u_cacheSrgb;

out vec4 outColor;

vec3 gradientColor(vec2 q) {
  float t = dot(q - u_gradStart, u_gradDir) / u_gradLen;
  vec4 c = u_stopColors[0];
  for (int i = 1; i < MAX_STOPS; i++) {
    float p0 = u_stopPos[i - 1];
    float p1 = u_stopPos[i];
    float f = p1 > p0 ? clamp((t - p0) / (p1 - p0), 0.0, 1.0) : step(p0, t);
    c = mix(c, u_stopColors[i], f);
  }
  return c.rgb;
}

vec3 wallpaperColor(vec2 q) {
  vec3 c = u_wpBase;
  float longEdge = max(u_sceneSize.x, u_sceneSize.y);
  for (int i = 0; i < WALLPAPER_BLOBS; i++) {
    vec4 b = u_wpBlobs[i];
    vec2 d = (q - b.xy * u_sceneSize) / (b.z * longEdge);
    c = mix(c, u_wpColors[i], b.w * exp(-2.0 * dot(d, d)));
  }
  return c;
}

vec3 imageColor(vec2 q) {
  vec4 c = texture(u_image, (q / u_sceneSize) * u_imageUv.xy + u_imageUv.zw);
  return c.rgb * c.a;
}

vec3 cachedColor(vec2 q) {
  vec3 c = texture(u_cache, q / u_sceneSize).rgb;
  return u_cacheSrgb == 1 ? srgbToLinear(c) : c;
}

// Value noise on the scene-pixel lattice: white per pixel at 1x, smooth (not blocky) when zoomed.
float grainNoise(vec2 q) {
  vec2 g = q - 0.5;
  vec2 i = floor(g);
  vec2 f = g - i;
  uvec2 c = uvec2(ivec2(i));
  float a = hash3(uvec3(c, 0x51u)).x;
  float b = hash3(uvec3(c + uvec2(1u, 0u), 0x51u)).x;
  float d = hash3(uvec3(c + uvec2(0u, 1u), 0x51u)).x;
  float e = hash3(uvec3(c + uvec2(1u, 1u), 0x51u)).x;
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y) - 0.5;
}

void main() {
  vec2 p = targetPx();
  vec2 q = p * u_pxToScene.xy + u_pxToScene.zw;
  vec3 lin;
  if (u_mode == ${BG_MODE.solid}) lin = u_solid.rgb;
  else if (u_mode == ${BG_MODE.gradient}) lin = gradientColor(q);
  else if (u_mode == ${BG_MODE.wallpaper}) lin = wallpaperColor(q);
  else if (u_mode == ${BG_MODE.image}) lin = imageColor(q);
  else lin = cachedColor(q);

  lin *= 1.0 - shadowCoverage(q);

  if (u_output == ${BG_OUTPUT.linear}) {
    outColor = vec4(lin, 1.0);
    return;
  }
  vec3 s = linearToSrgb(lin);
  if (u_output == ${BG_OUTPUT.final}) {
    s += grainNoise(q) * u_grain;
    s = ditherSrgb(s, gl_FragCoord.xy);
  }
  outColor = vec4(s, 1.0);
}
`;
