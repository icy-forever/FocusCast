/**
 * libuiohook key codes -> stable key code strings for the Input_Event_Log (Requirement 4.6).
 *
 * libuiohook reports a scan-code-like `VC_*` value (uiohook.h). Names follow the W3C
 * `KeyboardEvent.code` values (`KeyA`, `Digit1`, `F5`, `ArrowLeft`, `ControlLeft`, ...), which
 * describe the physical key independent of keyboard layout. Numpad navigation keys pressed with
 * NumLock off have their own libuiohook codes and are named `NumpadEnd`, `NumpadArrowDown`, ...
 * (the uiohook-napi names; W3C has no separate codes for them). Unknown codes map to
 * `Unidentified_XXXX` (hex), so the log stays lossless without guessing.
 *
 * Pure table, no platform dependencies.
 */

const LETTERS: readonly [string, number][] = [
  ['A', 0x001e], ['B', 0x0030], ['C', 0x002e], ['D', 0x0020], ['E', 0x0012], ['F', 0x0021],
  ['G', 0x0022], ['H', 0x0023], ['I', 0x0017], ['J', 0x0024], ['K', 0x0025], ['L', 0x0026],
  ['M', 0x0032], ['N', 0x0031], ['O', 0x0018], ['P', 0x0019], ['Q', 0x0010], ['R', 0x0013],
  ['S', 0x001f], ['T', 0x0014], ['U', 0x0016], ['V', 0x002f], ['W', 0x0011], ['X', 0x002d],
  ['Y', 0x0015], ['Z', 0x002c],
];

const NAMED: readonly [string, number][] = [
  ['Escape', 0x0001],
  ['F1', 0x003b], ['F2', 0x003c], ['F3', 0x003d], ['F4', 0x003e], ['F5', 0x003f], ['F6', 0x0040],
  ['F7', 0x0041], ['F8', 0x0042], ['F9', 0x0043], ['F10', 0x0044], ['F11', 0x0057], ['F12', 0x0058],
  ['F13', 0x005b], ['F14', 0x005c], ['F15', 0x005d], ['F16', 0x0063], ['F17', 0x0064], ['F18', 0x0065],
  ['F19', 0x0066], ['F20', 0x0067], ['F21', 0x0068], ['F22', 0x0069], ['F23', 0x006a], ['F24', 0x006b],
  ['Backquote', 0x0029],
  ['Digit1', 0x0002], ['Digit2', 0x0003], ['Digit3', 0x0004], ['Digit4', 0x0005], ['Digit5', 0x0006],
  ['Digit6', 0x0007], ['Digit7', 0x0008], ['Digit8', 0x0009], ['Digit9', 0x000a], ['Digit0', 0x000b],
  ['Minus', 0x000c], ['Equal', 0x000d], ['Backspace', 0x000e], ['Tab', 0x000f], ['CapsLock', 0x003a],
  ['BracketLeft', 0x001a], ['BracketRight', 0x001b], ['Backslash', 0x002b],
  ['Semicolon', 0x0027], ['Quote', 0x0028], ['Enter', 0x001c],
  ['Comma', 0x0033], ['Period', 0x0034], ['Slash', 0x0035], ['Space', 0x0039],
  ['PrintScreen', 0x0e37], ['ScrollLock', 0x0046], ['Pause', 0x0e45], ['IntlBackslash', 0x0e46],
  ['Insert', 0x0e52], ['Delete', 0x0e53], ['Home', 0x0e47], ['End', 0x0e4f],
  ['PageUp', 0x0e49], ['PageDown', 0x0e51],
  ['ArrowUp', 0xe048], ['ArrowLeft', 0xe04b], ['ArrowRight', 0xe04d], ['ArrowDown', 0xe050],
  ['NumpadClear', 0xe04c],
  ['NumLock', 0x0045], ['NumpadDivide', 0x0e35], ['NumpadMultiply', 0x0037], ['NumpadSubtract', 0x004a],
  ['NumpadEqual', 0x0e0d], ['NumpadAdd', 0x004e], ['NumpadEnter', 0x0e1c], ['NumpadDecimal', 0x0053],
  ['Numpad1', 0x004f], ['Numpad2', 0x0050], ['Numpad3', 0x0051], ['Numpad4', 0x004b], ['Numpad5', 0x004c],
  ['Numpad6', 0x004d], ['Numpad7', 0x0047], ['Numpad8', 0x0048], ['Numpad9', 0x0049], ['Numpad0', 0x0052],
  ['NumpadEnd', 0xee4f], ['NumpadArrowDown', 0xee50], ['NumpadPageDown', 0xee51],
  ['NumpadArrowLeft', 0xee4b], ['NumpadClear', 0xee4c], ['NumpadArrowRight', 0xee4d],
  ['NumpadHome', 0xee47], ['NumpadArrowUp', 0xee48], ['NumpadPageUp', 0xee49],
  ['NumpadInsert', 0xee52], ['NumpadDelete', 0xee53],
  ['ShiftLeft', 0x002a], ['ShiftRight', 0x0036], ['ControlLeft', 0x001d], ['ControlRight', 0x0e1d],
  ['AltLeft', 0x0038], ['AltRight', 0x0e38], ['MetaLeft', 0x0e5b], ['MetaRight', 0x0e5c],
  ['ContextMenu', 0x0e5d],
  ['Power', 0xe05e], ['Sleep', 0xe05f], ['WakeUp', 0xe063],
  ['MediaPlayPause', 0xe022], ['MediaStop', 0xe024], ['MediaTrackPrevious', 0xe010],
  ['MediaTrackNext', 0xe019], ['MediaSelect', 0xe06d], ['Eject', 0xe02c],
  ['AudioVolumeMute', 0xe020], ['AudioVolumeUp', 0xe030], ['AudioVolumeDown', 0xe02e],
  ['LaunchMail', 0xe06c], ['LaunchApp2', 0xe021],
  ['BrowserSearch', 0xe065], ['BrowserHome', 0xe032], ['BrowserBack', 0xe06a],
  ['BrowserForward', 0xe069], ['BrowserStop', 0xe068], ['BrowserRefresh', 0xe067],
  ['BrowserFavorites', 0xe066],
  ['KanaMode', 0x0070], ['IntlRo', 0x0073], ['Convert', 0x0079], ['NonConvert', 0x007b],
  ['IntlYen', 0x007d], ['NumpadComma', 0x007e],
];

/** Every [keycode, name] entry. NumpadClear appears twice (0xE04C and 0xEE4C). */
export const KEY_CODE_TABLE: readonly (readonly [number, string])[] = Object.freeze([
  ...LETTERS.map(([letter, code]) => [code, `Key${letter}`] as const),
  ...NAMED.map(([name, code]) => [code, name] as const),
]);

/** Keycode -> name. */
export const KEY_CODE_NAMES: ReadonlyMap<number, string> = new Map<number, string>(KEY_CODE_TABLE);

/** Stable name for a libuiohook keycode, e.g. 0x001E -> 'KeyA', unknown -> 'Unidentified_E0FF'. */
export function keyCodeName(keycode: number): string {
  const name = KEY_CODE_NAMES.get(keycode);
  if (name !== undefined) return name;
  const hex = Number.isInteger(keycode) && keycode >= 0 ? keycode.toString(16).toUpperCase().padStart(4, '0') : 'NaN';
  return `Unidentified_${hex}`;
}

/** Modifier keys, for callers that need to tell shortcuts from typing. */
export const MODIFIER_KEY_NAMES: ReadonlySet<string> = new Set([
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
]);
