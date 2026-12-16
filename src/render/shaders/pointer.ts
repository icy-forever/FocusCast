import { GLSL_COLOR, GLSL_TARGET, GLSL_VERSION } from './common';

export const POINTER_FRAGMENT_SHADER = `${GLSL_VERSION}
${GLSL_TARGET}
${GLSL_COLOR}
uniform vec4 u_clip;
uniform float u_corner;
uniform vec2 u_center;
uniform float u_radius;
uniform float u_feather;
uniform vec4 u_color;
uniform int u_kind;           // 0 spotlight, 1 solid, 2 ripple, 3 pointer
uniform float u_line;
uniform sampler2D u_glyph;
uniform vec2 u_rotation;      // cos, sin
uniform vec2 u_trail;         // output px
uniform float u_cursorSize;
out vec4 outColor;

float roundedDistance(vec2 p) {
  vec2 q = abs(p - u_clip.xy) - u_clip.zw + u_corner;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_corner;
}

vec4 cursorTap(vec2 p) {
  vec2 local = vec2(dot(p, u_rotation), dot(p, vec2(-u_rotation.y, u_rotation.x)));
  vec2 uv = local / u_cursorSize + vec2(0.25);
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) return vec4(0.0);
  vec4 t = texture(u_glyph, uv);
  return vec4(t.rgb * t.a, t.a);
}

void main() {
  vec2 p = targetPx();
  float clip = clamp(0.5 - roundedDistance(p), 0.0, 1.0);
  if (clip <= 0.0) discard;

  if (u_kind == 3) {
    vec2 offset = p - u_center;
    vec4 glyph = cursorTap(offset);
    if (dot(u_trail, u_trail) > 0.25) {
      glyph = 0.72 * glyph + 0.17 * cursorTap(offset + u_trail * 0.45) + 0.11 * cursorTap(offset + u_trail);
    }
    outColor = vec4(linearToSrgb(glyph.rgb / max(glyph.a, 0.00001)), clip * glyph.a * u_color.a);
    return;
  }

  float d = length(p - u_center);
  float opacity;
  if (u_kind == 0) {
    float feather = max(1.0, u_feather * u_radius);
    opacity = smoothstep(max(0.0, u_radius - feather * 0.5), u_radius + feather * 0.5, d);
  } else if (u_kind == 1) {
    opacity = clamp(u_radius + 0.5 - d, 0.0, 1.0);
  } else {
    opacity = clamp(u_line + 0.5 - abs(d - u_radius), 0.0, 1.0);
  }
  outColor = vec4(u_color.rgb, clip * opacity * u_color.a);
}
`;
