/**
 * Locates the first syntax error in a JSON text (RFC 8259) so a broken project.json can be
 * reported with a line and column (Requirement 5.10). Only called after `JSON.parse` failed:
 * engine error messages differ between versions and do not always include a position.
 */
import type { SourceExcerpt } from '../../shared/project';

export interface JsonSyntaxError {
  /** UTF-16 offset of the offending character (text length for an unexpected end). */
  readonly offset: number;
  /** 1-based line; `\n`, `\r\n` and a lone `\r` each end a line. */
  readonly line: number;
  /** 1-based column in UTF-16 code units. */
  readonly column: number;
  readonly message: string;
}

/** Deeper nesting is reported as an error instead of risking a stack overflow. */
const MAX_DEPTH = 1000;

class SyntaxFailure {
  constructor(
    readonly offset: number,
    readonly message: string,
  ) {}
}

/** Returns the first syntax error in `text`, or undefined when `text` is valid JSON. */
export function findJsonSyntaxError(text: string): JsonSyntaxError | undefined {
  let i = 0;

  const fail = (message: string, at = i): never => {
    throw new SyntaxFailure(at, message);
  };
  const describe = (at: number): string =>
    at >= text.length ? 'end of input' : `character ${JSON.stringify(text[at])}`;
  const skipWhitespace = (): void => {
    while (i < text.length) {
      const c = text.charCodeAt(i);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return;
      i++;
    }
  };
  const isDigit = (at: number): boolean => {
    const c = text.charCodeAt(at);
    return c >= 0x30 && c <= 0x39;
  };
  const isHex = (at: number): boolean => /^[0-9a-fA-F]$/.test(text[at] ?? '');

  const value = (depth: number): void => {
    skipWhitespace();
    if (depth > MAX_DEPTH) fail('Nesting is too deep');
    const c = text[i];
    if (c === '{') return object(depth);
    if (c === '[') return array(depth);
    if (c === '"') return string();
    if (c === 't') return literal('true');
    if (c === 'f') return literal('false');
    if (c === 'n') return literal('null');
    if (c === '-' || isDigit(i)) return number();
    fail(`Unexpected ${describe(i)}; expected a value`);
  };

  const object = (depth: number): void => {
    i++; // {
    skipWhitespace();
    if (text[i] === '}') {
      i++;
      return;
    }
    for (;;) {
      skipWhitespace();
      if (text[i] !== '"') fail(`Unexpected ${describe(i)}; expected a property name in double quotes`);
      string();
      skipWhitespace();
      if (text[i] !== ':') fail(`Unexpected ${describe(i)}; expected ":"`);
      i++;
      value(depth + 1);
      skipWhitespace();
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === '}') {
        i++;
        return;
      }
      fail(`Unexpected ${describe(i)}; expected "," or "}"`);
    }
  };

  const array = (depth: number): void => {
    i++; // [
    skipWhitespace();
    if (text[i] === ']') {
      i++;
      return;
    }
    for (;;) {
      value(depth + 1);
      skipWhitespace();
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === ']') {
        i++;
        return;
      }
      fail(`Unexpected ${describe(i)}; expected "," or "]"`);
    }
  };

  const string = (): void => {
    const start = i;
    i++; // opening quote
    for (;;) {
      if (i >= text.length) fail('Unterminated string', start);
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        i++;
        return;
      }
      if (c < 0x20) fail('Control characters must be escaped inside strings');
      if (c !== 0x5c) {
        i++;
        continue;
      }
      // Backslash escape.
      const escaped = text[i + 1];
      if (escaped !== undefined && '"\\/bfnrt'.includes(escaped)) {
        i += 2;
      } else if (escaped === 'u' && isHex(i + 2) && isHex(i + 3) && isHex(i + 4) && isHex(i + 5)) {
        i += 6;
      } else {
        fail('Invalid escape sequence in string');
      }
    }
  };

  const number = (): void => {
    if (text[i] === '-') i++;
    if (text[i] === '0') {
      i++;
    } else if (isDigit(i)) {
      while (isDigit(i)) i++;
    } else {
      fail(`Unexpected ${describe(i)}; expected a digit`);
    }
    if (text[i] === '.') {
      i++;
      if (!isDigit(i)) fail(`Unexpected ${describe(i)}; expected a digit after the decimal point`);
      while (isDigit(i)) i++;
    }
    if (text[i] === 'e' || text[i] === 'E') {
      i++;
      if (text[i] === '+' || text[i] === '-') i++;
      if (!isDigit(i)) fail(`Unexpected ${describe(i)}; expected a digit in the exponent`);
      while (isDigit(i)) i++;
    }
  };

  const literal = (word: string): void => {
    if (!text.startsWith(word, i)) fail(`Unexpected ${describe(i)}; expected a value`);
    i += word.length;
  };

  try {
    value(0);
    skipWhitespace();
    if (i < text.length) fail(`Unexpected ${describe(i)} after the end of the JSON value`);
    return undefined;
  } catch (error) {
    if (!(error instanceof SyntaxFailure)) throw error;
    return { offset: error.offset, message: error.message, ...lineColumnAt(text, error.offset) };
  }
}

/** Characters kept before and after the error column on a long line. */
const EXCERPT_BEFORE = 48;
const EXCERPT_AFTER = 32;
const ELLIPSIS = '…';

/**
 * The error line with up to `context` lines on each side, for display with a caret under
 * `column` (Requirement 5.10). Long lines (minified JSON) are cut around the error; tabs and
 * other control characters become single spaces so the caret stays aligned.
 */
export function jsonErrorExcerpt(text: string, line: number, column: number, context = 1): SourceExcerpt {
  const all = text.split(/\r\n|\r|\n/).map((l) => l.replace(/[\x00-\x1f\x7f]/g, ' '));
  const errorIndex = Math.min(Math.max(line, 1), all.length) - 1;
  const errorLine = all[errorIndex] ?? '';

  // One window, taken around the error column, for every line, so the columns line up.
  const caret = Math.min(Math.max(column, 1), errorLine.length + 1) - 1;
  const start = Math.max(0, caret - EXCERPT_BEFORE);
  const end = caret + EXCERPT_AFTER;
  const head = start > 0 ? ELLIPSIS : '';

  const lines: { number: number; text: string }[] = [];
  for (let index = Math.max(0, errorIndex - context); index <= Math.min(all.length - 1, errorIndex + context); index++) {
    const raw = all[index] ?? '';
    const tail = raw.length > end ? ELLIPSIS : '';
    lines.push({ number: index + 1, text: `${head}${raw.slice(start, end)}${tail}` });
  }
  return { lines, line: errorIndex + 1, caretColumn: caret - start + head.length + 1 };
}

/** 1-based line and column of `offset` in `text`. */
export function lineColumnAt(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  const end = Math.min(offset, text.length);
  for (let k = 0; k < end; k++) {
    const c = text[k];
    if (c === '\n' || (c === '\r' && text[k + 1] !== '\n')) {
      line++;
      column = 1;
    } else if (c !== '\r') {
      column++;
    }
  }
  return { line, column };
}
