import { describe, expect, it } from 'vitest';
import { errorLines, formatShaderLog } from './shaderError';

const SOURCE = ['#version 300 es', 'precision highp float;', 'out vec4 c;', 'void main() {', '  c = vec4(x);', '}'].join('\n');

describe('formatShaderLog', () => {
  it('extracts reported line numbers', () => {
    expect(errorLines("ERROR: 0:5: 'x' : undeclared identifier\nERROR: 0:5: '' : compilation terminated\nWARNING: 0:2: x")).toEqual([2, 5]);
  });

  it('shows the failing line with context and a marker', () => {
    const text = formatShaderLog('content fragment shader', SOURCE, "ERROR: 0:5: 'x' : undeclared identifier");
    expect(text).toContain('content fragment shader failed to compile:');
    expect(text).toContain("> 5 |   c = vec4(x);");
    expect(text).toContain('  3 | out vec4 c;');
    expect(text).toContain('  6 | }');
    expect(text).not.toContain('#version 300 es');
  });

  it('prints the whole numbered source when the log names no line', () => {
    const text = formatShaderLog('x', SOURCE, 'internal error');
    expect(text).toContain('  1 | #version 300 es');
    expect(text).toContain('  6 | }');
  });
});
