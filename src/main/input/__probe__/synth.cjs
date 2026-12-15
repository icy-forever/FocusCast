// Developer probe helper (not part of the app): replays a script of synthetic mouse and keyboard
// input with SendInput, with precise timing, in its own process so the probe's event loop stays
// free. Usage: node synth.cjs '<json steps>'. Prints JSON lines: {"mark":label,"hr":ns} for
// `mark` steps and {"done":true,"restored":{x,y}} at the end. Restores the cursor position.
'use strict';
const { createRequire } = require('node:module');
const { join } = require('node:path');

const koffi = createRequire(join(__dirname, '..', '..', '..', '..', 'package.json'))('koffi');
const user32 = koffi.load('user32.dll');

const MOUSEINPUT = koffi.struct({
  dx: 'long', dy: 'long', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
const KEYBDINPUT = koffi.struct({
  wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t', pad: 'uint64',
});
const INPUT_MOUSE = koffi.struct({ type: 'uint32', mi: MOUSEINPUT });
const INPUT_KEY = koffi.struct({ type: 'uint32', ki: KEYBDINPUT });
const INPUT_SIZE = 40; // sizeof(INPUT) on x64
if (koffi.sizeof(INPUT_MOUSE) !== INPUT_SIZE || koffi.sizeof(INPUT_KEY) !== INPUT_SIZE) {
  throw new Error(`unexpected INPUT size ${koffi.sizeof(INPUT_MOUSE)}/${koffi.sizeof(INPUT_KEY)}`);
}
const POINT = koffi.struct({ x: 'long', y: 'long' });
const SendMouse = user32.func('__stdcall', 'SendInput', 'uint32', ['uint32', koffi.pointer(INPUT_MOUSE), 'int']);
const SendKey = user32.func('__stdcall', 'SendInput', 'uint32', ['uint32', koffi.pointer(INPUT_KEY), 'int']);
const GetSystemMetrics = user32.func('__stdcall', 'GetSystemMetrics', 'int', ['int']);
const GetPhysicalCursorPos = user32.func('__stdcall', 'GetPhysicalCursorPos', 'bool', [koffi.out(koffi.pointer(POINT))]);
const SetProcessDpiAwarenessContext = user32.func('__stdcall', 'SetProcessDpiAwarenessContext', 'bool', ['intptr_t']);
SetProcessDpiAwarenessContext(-4); // per-monitor aware v2: all coordinates physical

const MOVE = 0x0001;
const LEFTDOWN = 0x0002;
const LEFTUP = 0x0004;
const RIGHTDOWN = 0x0008;
const RIGHTUP = 0x0010;
const WHEEL = 0x0800;
const HWHEEL = 0x1000;
const VIRTUALDESK = 0x4000;
const ABSOLUTE = 0x8000;
const KEYUP = 0x0002;

const vx = GetSystemMetrics(76);
const vy = GetSystemMetrics(77);
const vw = GetSystemMetrics(78);
const vh = GetSystemMetrics(79);

function mouse(flags, extra = {}) {
  const mi = { dx: 0, dy: 0, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0, ...extra };
  if (SendMouse(1, [{ type: 0, mi }], INPUT_SIZE) !== 1) throw new Error('SendInput (mouse) failed');
}

function moveTo(x, y) {
  // Aim at the pixel centre so the normalized -> pixel mapping lands on (x, y).
  const nx = Math.floor(((x - vx + 0.5) * 65536) / vw);
  const ny = Math.floor(((y - vy + 0.5) * 65536) / vh);
  mouse(MOVE | ABSOLUTE | VIRTUALDESK, { dx: nx, dy: ny });
}

function key(vk, up) {
  const ki = { wVk: vk, wScan: 0, dwFlags: up ? KEYUP : 0, time: 0, dwExtraInfo: 0, pad: 0 };
  if (SendKey(1, [{ type: 1, ki }], INPUT_SIZE) !== 1) throw new Error('SendInput (key) failed');
}

function sleep(ms) {
  const end = process.hrtime.bigint() + BigInt(Math.round(ms * 1e6));
  while (process.hrtime.bigint() < end) {
    // Busy-wait: setTimeout and Atomics.wait are limited by the 15.6 ms system timer.
  }
}

function cursor() {
  const p = {};
  GetPhysicalCursorPos(p);
  return { x: p.x, y: p.y };
}

function print(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const steps = JSON.parse(process.argv[2] ?? '[]');
const original = cursor();
try {
  for (const step of steps) {
    switch (step.op) {
      case 'move':
        moveTo(step.x, step.y);
        break;
      case 'path': {
        const count = Math.max(1, Math.round((step.ms / 1000) * step.hz));
        const interval = 1000 / step.hz;
        for (let i = 1; i <= count; i++) {
          const f = i / count;
          moveTo(Math.round(step.from.x + (step.to.x - step.from.x) * f), Math.round(step.from.y + (step.to.y - step.from.y) * f));
          sleep(interval);
        }
        break;
      }
      case 'down':
        mouse(step.button === 'right' ? RIGHTDOWN : LEFTDOWN);
        break;
      case 'up':
        mouse(step.button === 'right' ? RIGHTUP : LEFTUP);
        break;
      case 'wheel':
        mouse(step.horizontal ? HWHEEL : WHEEL, { mouseData: step.delta >>> 0 });
        break;
      case 'key':
        key(step.vk, step.up === true);
        break;
      case 'sleep':
        sleep(step.ms);
        break;
      case 'mark':
        print({ mark: step.label, hr: process.hrtime.bigint().toString(), cursor: cursor() });
        break;
      default:
        throw new Error(`unknown step ${JSON.stringify(step)}`);
    }
  }
} finally {
  if (process.argv[3] !== 'keep') {
    moveTo(original.x, original.y);
    sleep(30);
  }
  print({ done: true, original, restored: cursor() });
}
