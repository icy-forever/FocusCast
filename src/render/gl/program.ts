/**
 * Shader program creation with readable errors, and a uniform setter that dispatches on the type
 * the driver reports, so passes can write `program.set('u_color', [r, g, b, a])`.
 *
 * Vertex attributes use explicit `layout(location = N)` in GLSL; no attribute lookup is needed.
 */
import { formatShaderLog } from './shaderError';

export type UniformValue = number | boolean | readonly number[] | Float32Array | Int32Array;

interface UniformInfo {
  location: WebGLUniformLocation;
  type: number;
  size: number;
}

export class ShaderError extends Error {
  override readonly name = 'ShaderError';
}

export interface Program {
  readonly label: string;
  readonly handle: WebGLProgram;
  use(): void;
  /** True when the uniform exists (it may have been optimized away). */
  has(name: string): boolean;
  /** Sets a uniform of the current program; unknown or optimized-out names are ignored. */
  set(name: string, value: UniformValue): void;
  /** `set` for every entry. */
  setAll(values: Readonly<Record<string, UniformValue>>): void;
  dispose(): void;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string, label: string): WebGLShader {
  const shader = gl.createShader(type);
  if (shader === null) throw new ShaderError(`${label}: createShader failed (context lost?)`);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(shader) ?? '';
    gl.deleteShader(shader);
    throw new ShaderError(formatShaderLog(label, source, log));
  }
  return shader;
}

export function createProgram(gl: WebGL2RenderingContext, label: string, vertex: string, fragment: string): Program {
  const vs = compile(gl, gl.VERTEX_SHADER, vertex, `${label} vertex shader`);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fragment, `${label} fragment shader`);
  const handle = gl.createProgram();
  if (handle === null) throw new ShaderError(`${label}: createProgram failed (context lost?)`);
  gl.attachShader(handle, vs);
  gl.attachShader(handle, fs);
  gl.linkProgram(handle);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(handle, gl.LINK_STATUS) && !gl.isContextLost()) {
    const log = gl.getProgramInfoLog(handle) ?? '';
    gl.deleteProgram(handle);
    throw new ShaderError(`${label} failed to link:\n${log.trim()}`);
  }

  const uniforms = new Map<string, UniformInfo>();
  const count = (gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS) as number | null) ?? 0;
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(handle, i);
    if (info === null) continue;
    const location = gl.getUniformLocation(handle, info.name);
    if (location === null) continue;
    // Arrays are reported as "u_name[0]"; register them under the bare name too.
    const entry = { location, type: info.type, size: info.size };
    uniforms.set(info.name, entry);
    if (info.name.endsWith('[0]')) uniforms.set(info.name.slice(0, -3), entry);
  }

  const toFloats = (v: UniformValue): Float32Array =>
    v instanceof Float32Array ? v : new Float32Array(typeof v === 'object' ? Array.from(v) : [Number(v)]);
  const toInts = (v: UniformValue): Int32Array =>
    v instanceof Int32Array ? v : new Int32Array(typeof v === 'object' ? Array.from(v) : [Number(v)]);

  const program: Program = {
    label,
    handle,
    use: () => gl.useProgram(handle),
    has: (name) => uniforms.has(name),
    setAll(values) {
      for (const [name, value] of Object.entries(values)) program.set(name, value);
    },
    set(name, value) {
      const u = uniforms.get(name);
      if (u === undefined) return;
      const loc = u.location;
      switch (u.type) {
        case gl.FLOAT:
          gl.uniform1fv(loc, toFloats(value));
          break;
        case gl.FLOAT_VEC2:
          gl.uniform2fv(loc, toFloats(value));
          break;
        case gl.FLOAT_VEC3:
          gl.uniform3fv(loc, toFloats(value));
          break;
        case gl.FLOAT_VEC4:
          gl.uniform4fv(loc, toFloats(value));
          break;
        case gl.FLOAT_MAT3:
          gl.uniformMatrix3fv(loc, false, toFloats(value));
          break;
        case gl.FLOAT_MAT4:
          gl.uniformMatrix4fv(loc, false, toFloats(value));
          break;
        case gl.INT:
        case gl.BOOL:
        case gl.SAMPLER_2D:
          gl.uniform1iv(loc, toInts(value));
          break;
        case gl.INT_VEC2:
          gl.uniform2iv(loc, toInts(value));
          break;
        default:
          throw new ShaderError(`${label}: unsupported uniform type 0x${u.type.toString(16)} for ${name}`);
      }
    },
    dispose: () => gl.deleteProgram(handle),
  };
  return program;
}
