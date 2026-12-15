import { describe, expect, it } from 'vitest';
import { UiohookKey } from 'uiohook-napi';
import { KEY_CODE_NAMES, KEY_CODE_TABLE, keyCodeName, MODIFIER_KEY_NAMES } from './keycodes';

describe('keyCodeName', () => {
  it.each([
    [0x001e, 'KeyA'],
    [0x002c, 'KeyZ'],
    [0x0002, 'Digit1'],
    [0x000b, 'Digit0'],
    [0x003f, 'F5'],
    [0x0058, 'F12'],
    [0x006b, 'F24'],
    [0x0001, 'Escape'],
    [0x001c, 'Enter'],
    [0x0039, 'Space'],
    [0xe04b, 'ArrowLeft'],
    [0xe050, 'ArrowDown'],
    [0x001d, 'ControlLeft'],
    [0x0e1d, 'ControlRight'],
    [0x0e5b, 'MetaLeft'],
    [0x0e1c, 'NumpadEnter'],
    [0xee4f, 'NumpadEnd'],
  ])('maps keycode %i to %s', (code, name) => {
    expect(keyCodeName(code)).toBe(name);
  });

  it('names unknown codes losslessly', () => {
    expect(keyCodeName(0xe0ff)).toBe('Unidentified_E0FF');
    expect(keyCodeName(0)).toBe('Unidentified_0000');
    expect(keyCodeName(-1)).toBe('Unidentified_NaN');
  });

  it('has one name per code', () => {
    const codes = KEY_CODE_TABLE.map(([code]) => code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(KEY_CODE_NAMES.size).toBe(codes.length);
  });

  it('agrees with every key uiohook-napi defines', () => {
    // uiohook-napi's names differ in places (Ctrl vs ControlLeft); only check coverage here.
    for (const [name, code] of Object.entries(UiohookKey)) {
      expect(KEY_CODE_NAMES.has(code), `${name} (0x${code.toString(16)})`).toBe(true);
    }
  });

  it('lists the eight modifier keys', () => {
    expect(MODIFIER_KEY_NAMES.size).toBe(8);
    for (const name of MODIFIER_KEY_NAMES) {
      expect([...KEY_CODE_NAMES.values()]).toContain(name);
    }
  });
});
