/**
 * One direction of a separable Gaussian blur, reading two discrete taps per bilinear fetch (see
 * `linearSampledTaps`). Source and target have the same size.
 */
import { MAX_BLUR_PAIRS } from '../math/blur';
import { GLSL_TARGET, GLSL_VERSION } from './common';

export const BLUR_FRAGMENT_SHADER = `${GLSL_VERSION}
${GLSL_TARGET}
#define MAX_BLUR_PAIRS ${MAX_BLUR_PAIRS}
uniform sampler2D u_source;
uniform vec2 u_step;                      // blur direction × texel size (UV)
uniform float u_center;
uniform float u_offsets[MAX_BLUR_PAIRS];  // texels
uniform float u_weights[MAX_BLUR_PAIRS];
uniform int u_pairs;
out vec4 outColor;

void main() {
  vec2 uv = targetPx() / u_targetSize;
  vec4 c = texture(u_source, uv) * u_center;
  for (int i = 0; i < MAX_BLUR_PAIRS; i++) {
    if (i >= u_pairs) break;
    vec2 o = u_step * u_offsets[i];
    c += (texture(u_source, uv + o) + texture(u_source, uv - o)) * u_weights[i];
  }
  outColor = c;
}
`;
