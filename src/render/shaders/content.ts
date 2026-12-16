/**
 * Screen picture inside the rounded Content_Rect (Requirement 15.4).
 *
 * - Coverage: signed distance to the rounded rect in OUTPUT px, antialiased over exactly one
 *   output pixel at any zoom.
 * - Sampling: the captured frame is sampled once, straight from the source texture, at an explicit
 *   mip level. Catmull-Rom bicubic via 9 bilinear fetches (sharp without the ringing of wider
 *   kernels), or plain bilinear. Every fetch is clamped to the crop rect so cropped-away pixels
 *   never bleed in.
 * - Color: sRGB values pass through unchanged, so fully covered pixels are the source pixels.
 * - Hairline: white at `u_hairline` alpha over the innermost output pixel of the rounded edge.
 */
import { GLSL_TARGET, GLSL_VERSION } from './common';

export const CONTENT_FRAGMENT_SHADER = `${GLSL_VERSION}
${GLSL_TARGET}
uniform sampler2D u_frame;
uniform int u_hasFrame;
uniform vec3 u_placeholder;   // sRGB
uniform vec4 u_clip;          // target px: center xy, half size zw
uniform float u_radius;       // target px
uniform vec4 u_uvMap;         // target px -> frame UV: scale xy, offset zw
uniform vec4 u_uvBounds;      // crop rect in frame UV: u0, v0, u1, v1
uniform float u_lod;
uniform int u_bicubic;
uniform float u_hairline;
uniform vec3 u_blur;           // pan UV xy, fractional zoom during exposure
uniform vec2 u_blurCenter;
out vec4 outColor;

float roundedRectSdf(vec2 p, vec2 halfSize, float r) {
  vec2 q = abs(p) - halfSize + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec3 tap(vec2 uv, vec2 lo, vec2 hi) {
  return textureLod(u_frame, clamp(uv, lo, hi), u_lod).rgb;
}

vec3 sampleFrame(vec2 uv) {
  vec2 size = vec2(textureSize(u_frame, int(u_lod)));
  vec2 texel = 1.0 / size;
  vec2 lo = u_uvBounds.xy + 0.5 * texel;
  vec2 hi = u_uvBounds.zw - 0.5 * texel;
  if (u_bicubic == 0) return tap(uv, lo, hi);

  vec2 pos = uv * size;
  vec2 p1 = floor(pos - 0.5) + 0.5;
  vec2 f = pos - p1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (p1 - 1.0) * texel;
  vec2 t12 = (p1 + w2 / w12) * texel;
  vec2 t3 = (p1 + 2.0) * texel;
  vec3 c =
      tap(vec2(t0.x, t0.y), lo, hi) * (w0.x * w0.y)
    + tap(vec2(t12.x, t0.y), lo, hi) * (w12.x * w0.y)
    + tap(vec2(t3.x, t0.y), lo, hi) * (w3.x * w0.y)
    + tap(vec2(t0.x, t12.y), lo, hi) * (w0.x * w12.y)
    + tap(vec2(t12.x, t12.y), lo, hi) * (w12.x * w12.y)
    + tap(vec2(t3.x, t12.y), lo, hi) * (w3.x * w12.y)
    + tap(vec2(t0.x, t3.y), lo, hi) * (w0.x * w3.y)
    + tap(vec2(t12.x, t3.y), lo, hi) * (w12.x * w3.y)
    + tap(vec2(t3.x, t3.y), lo, hi) * (w3.x * w3.y);
  return clamp(c, 0.0, 1.0);
}

void main() {
  vec2 p = targetPx();
  float d = roundedRectSdf(p - u_clip.xy, u_clip.zw, u_radius);
  float coverage = clamp(0.5 - d, 0.0, 1.0);
  if (coverage <= 0.0) discard;
  vec2 uv = p * u_uvMap.xy + u_uvMap.zw;
  vec3 c = u_hasFrame == 1 ? sampleFrame(uv) : u_placeholder;
  if (u_hasFrame == 1 && dot(u_blur, u_blur) > 0.0) {
    vec2 maxTravel = abs(u_uvMap.xy) * 24.0;
    vec2 motion = clamp(u_blur.xy - (uv - u_blurCenter) * u_blur.z, -maxTravel, maxTravel);
    if (any(greaterThan(abs(motion), abs(u_uvMap.xy) * 0.4))) {
      vec2 texel = 0.5 / vec2(textureSize(u_frame, int(u_lod)));
      vec2 lo = u_uvBounds.xy + texel;
      vec2 hi = u_uvBounds.zw - texel;
      c = 0.4 * c + 0.18 * (tap(uv + 0.25 * motion, lo, hi) + tap(uv - 0.25 * motion, lo, hi))
          + 0.12 * (tap(uv + 0.5 * motion, lo, hi) + tap(uv - 0.5 * motion, lo, hi));
    }
  }
  // Innermost output pixel of the edge: coverage minus the coverage of the rect inset by 1 px.
  float band = coverage - clamp(-0.5 - d, 0.0, 1.0);
  c = mix(c, vec3(1.0), u_hairline * band);
  outColor = vec4(c, coverage);
}
`;
