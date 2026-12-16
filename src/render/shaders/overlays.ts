import { GLSL_COLOR, GLSL_TARGET, GLSL_VERSION } from './common';

export const OVERLAYS_FRAGMENT_SHADER = `${GLSL_VERSION}
${GLSL_TARGET}
${GLSL_COLOR}
uniform int u_kind;  // 0 raster text, 1 rect outline, 2 arrow, 3 mosaic, 4 gaussian, 5 webcam
uniform vec4 u_box;
uniform vec4 u_color;
uniform vec4 u_clip;
uniform vec4 u_uv;   // output px -> screen/frame UV
uniform vec4 u_bounds;
uniform vec4 u_cam;  // signed cover span / origin offset
uniform vec2 u_from;
uniform vec2 u_to;
uniform float u_line;
uniform float u_radius;
uniform float u_strength;
uniform float u_shadow;
uniform float u_clipRadius;
uniform sampler2D u_picture;
out vec4 outColor;

float rectDistance(vec2 p, vec4 box, float r) {
  vec2 q = abs(p - box.xy - box.zw * 0.5) - box.zw * 0.5 + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float segmentDistance(vec2 p, vec2 a, vec2 b) {
  vec2 d = b - a;
  float amount = clamp(dot(p - a, d) / max(dot(d, d), 0.001), 0.0, 1.0);
  return length(p - a - amount * d);
}

vec3 contentSample(vec2 p) {
  return textureLod(u_picture, clamp(p * u_uv.xy + u_uv.zw, u_bounds.xy, u_bounds.zw), 0.0).rgb;
}

void main() {
  vec2 p = targetPx();
  if (u_kind == 0) {
    vec4 tile = texture(u_picture, (p - u_box.xy) / u_box.zw);
    outColor = vec4(linearToSrgb(tile.rgb), tile.a * u_color.a);
    return;
  }
  if (u_kind == 5) {
    float d = rectDistance(p, u_box, u_radius);
    float fill = clamp(0.5 - d, 0.0, 1.0);
    float shadow = u_shadow > 0.0 ? (1.0 - smoothstep(0.0, u_shadow, max(0.0, d - 2.0))) * 0.26 : 0.0;
    if (fill <= 0.0) { outColor = vec4(0.0, 0.0, 0.0, shadow * u_strength); return; }
    vec2 v = clamp((p - u_box.xy) / u_box.zw, 0.0, 1.0);
    vec3 source = textureLod(u_picture, v * u_cam.xy + u_cam.zw, 0.0).rgb;
    float border = u_line > 0.0 ? clamp(u_line + d + 0.5, 0.0, 1.0) * u_color.a : 0.0;
    outColor = vec4(mix(source, u_color.rgb, border), fill * u_strength);
    return;
  }
  float clip = clamp(0.5 - rectDistance(p, u_clip, u_clipRadius), 0.0, 1.0);
  if (clip <= 0.0) discard;
  if (u_kind == 1 || u_kind == 2) {
    float d;
    if (u_kind == 1) d = abs(rectDistance(p, u_box, 0.0));
    else {
      vec2 dir = normalize(u_to - u_from);
      vec2 normal = vec2(-dir.y, dir.x);
      vec2 head = u_to - dir * u_line * 5.0;
      d = min(segmentDistance(p, u_from, u_to),
        min(segmentDistance(p, u_to, head + normal * u_line * 2.5), segmentDistance(p, u_to, head - normal * u_line * 2.5)));
    }
    outColor = vec4(u_color.rgb, clip * clamp(u_line * 0.5 + 0.5 - d, 0.0, 1.0) * u_color.a);
    return;
  }
  if (u_kind == 3) {
    float cell = u_strength;
    vec2 q = u_box.xy + (floor((p - u_box.xy) / cell) + 0.5) * cell;
    q = clamp(q, u_box.xy + 0.5, u_box.xy + max(u_box.zw - 0.5, 0.5));
    outColor = vec4(contentSample(q), 1.0);
    return;
  }
  vec3 blurred = vec3(0.0);
  float weights = 0.0;
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      vec2 offset = vec2(float(x), float(y));
      float weight = exp(-0.5 * dot(offset, offset));
      blurred += weight * contentSample(p + offset * u_strength);
      weights += weight;
    }
  }
  outColor = vec4(blurred / weights, 1.0);
}
`;
