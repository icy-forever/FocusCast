import { describe, expect, it } from 'vitest';
import { findJsonSyntaxError, jsonErrorExcerpt, lineColumnAt } from './jsonSyntax';

function parses(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

describe('findJsonSyntaxError', () => {
  it('accepts valid JSON', () => {
    for (const text of ['{}', '[]', ' 0 ', '-1.5e+10', '"a\\u00e9\\n"', '{"a":[1,true,null,{"b":"c"}]}', '\r\n{\n}\n']) {
      expect(findJsonSyntaxError(text)).toBeUndefined();
    }
  });

  it.each([
    ['trailing comma in an object', '{\n  "a": 1,\n}', 3, 1],
    ['trailing comma in an array', '[1,\n 2,\n]', 3, 1],
    ['missing closing brace', '{\n  "a": 1\n', 3, 1],
    ['unquoted property name', '{\r\n  a: 1\r\n}', 2, 3],
    ['single quotes', "{ 'a': 1 }", 1, 3],
    ['unterminated string', '["abc', 1, 2],
    ['raw line break inside a string', '{\n  "a": "abc\n}', 2, 12],
    ['bad escape', '["\\x41"]', 1, 3],
    ['leading zero', '[01]', 1, 3],
    ['missing exponent digits', '[1e]', 1, 4],
    ['bare word', '{"a": tru}', 1, 7],
    ['text after the value', '{} x', 1, 4],
    ['empty input', '', 1, 1],
  ])('locates %s', (_name, text, line, column) => {
    expect(parses(text)).toBe(false);
    const error = findJsonSyntaxError(text);
    expect(error).toBeDefined();
    expect({ line: error?.line, column: error?.column }).toEqual({ line, column });
    expect(error?.message).not.toBe('');
  });

  it('agrees with JSON.parse on a set of malformed and well-formed inputs', () => {
    const samples = [
      '{"a":1}',
      '{"a":1,}',
      '[1,2',
      '"\t"',
      '"\\t"',
      '-',
      '-0',
      '1.',
      '.5',
      '[1 2]',
      '{"a" 1}',
      'nul',
      'null',
      '{"a":{"b":[{"c":[]}]}}',
      '{"a":{"b":[{"c":[]}]}',
    ];
    for (const text of samples) {
      expect(findJsonSyntaxError(text) === undefined, text).toBe(parses(text));
    }
  });

  it('reports overly deep nesting instead of overflowing the stack', () => {
    expect(findJsonSyntaxError('['.repeat(5000))?.message).toMatch(/too deep/);
  });
});

describe('jsonErrorExcerpt', () => {
  it('returns the error line with one line of context on each side', () => {
    const text = '{\r\n  "a": 1,\r\n  "b": 2,\r\n}\r\n';
    const error = findJsonSyntaxError(text);
    if (error === undefined) throw new Error('expected an error');
    expect(jsonErrorExcerpt(text, error.line, error.column)).toEqual({
      lines: [
        { number: 3, text: '  "b": 2,' },
        { number: 4, text: '}' },
        { number: 5, text: '' },
      ],
      line: 4,
      caretColumn: 1,
    });
  });

  it('clips the context at the start of the file', () => {
    expect(jsonErrorExcerpt('{ x }', 1, 3)).toEqual({ lines: [{ number: 1, text: '{ x }' }], line: 1, caretColumn: 3 });
  });

  it('cuts long lines around the error and keeps the caret on the same character', () => {
    const line = `{"pad":"${'a'.repeat(200)}", oops}`;
    const column = line.indexOf('oops') + 1;
    const excerpt = jsonErrorExcerpt(line, 1, column);
    const shown = excerpt.lines[0]?.text ?? '';
    expect(shown.startsWith('…')).toBe(true);
    expect(shown.length).toBeLessThan(100);
    expect(shown.slice(excerpt.caretColumn - 1).startsWith('oops')).toBe(true);
  });

  it('turns tabs into single spaces so the caret column still matches', () => {
    const excerpt = jsonErrorExcerpt('{\n\t"a": x\n}', 2, 7);
    expect(excerpt.lines[1]).toEqual({ number: 2, text: ' "a": x' });
    expect(excerpt.lines[1]?.text[excerpt.caretColumn - 1]).toBe('x');
  });
});

describe('lineColumnAt', () => {
  it('treats LF, CRLF and a lone CR as one line break each', () => {
    const text = 'a\nb\r\nc\rd';
    expect(lineColumnAt(text, text.indexOf('b'))).toEqual({ line: 2, column: 1 });
    expect(lineColumnAt(text, text.indexOf('c'))).toEqual({ line: 3, column: 1 });
    expect(lineColumnAt(text, text.indexOf('d'))).toEqual({ line: 4, column: 1 });
    expect(lineColumnAt('abc', 2)).toEqual({ line: 1, column: 3 });
  });
});
