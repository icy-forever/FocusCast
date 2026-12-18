import { z } from 'zod';
import { noArgs, type InvokeHandlerMap } from '../../shared/ipc';
import type { RecordingController } from './controller';
import type { RecordingShortcutManager } from './shortcuts';

type Channel = 'recording:state' | 'recording:start' | 'recording:command' | 'recording:arm' | 'recording:shortcuts';

const Source = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['monitor', 'window']), id: z.string().min(1).max(128) }),
  z.strictObject({ kind: z.literal('region'), rect: z.strictObject({
    x: z.number().int().gte(-32768).lte(32768), y: z.number().int().gte(-32768).lte(32768),
    width: z.number().int().min(2).max(32768), height: z.number().int().min(2).max(32768),
  }) }),
]);
const Device = z.strictObject({ enabled: z.boolean(), deviceId: z.string().max(1024).nullable() });
const Options = z.strictObject({
  source: Source, fps: z.literal([30, 60]), countdown: z.literal([0, 3, 5, 10]), keyboard: z.boolean(),
  av: z.strictObject({ systemAudio: z.boolean(), mic: Device, webcam: Device }),
});
const Request = z.tuple([Options]);
const Arm = z.tuple([Options.nullable()]);
const Bindings = z.tuple([z.strictObject({ record: z.string().max(60), pause: z.string().max(60), mark: z.string().max(60).optional() }).optional()]);
const Command = z.tuple([z.enum(['cancel', 'pause', 'resume', 'stop', 'mark', 'retry-save', 'restart', 'discard', 'clear'])]);

export function createRecordingHandlers<E>(controller: RecordingController, keys: RecordingShortcutManager, permitted: (event: E, action: 'read' | 'start' | 'control') => boolean): Pick<InvokeHandlerMap<E>, Channel> {
  function assertPermit(event: E, action: 'read' | 'start' | 'control'): void {
    if (!permitted(event, action)) throw new Error('Recording controls are available only from FocusCast');
  }
  return {
    'recording:state': {
      parseArgs: noArgs,
      handle: (event) => { assertPermit(event, 'read'); return controller.status(); },
    },
    'recording:start': {
      parseArgs: (args) => Request.parse(args),
      handle: (event, request) => { assertPermit(event, 'start'); return controller.start(request); },
    },
    'recording:arm': {
      parseArgs: (args) => Arm.parse(args),
      handle: (event, request) => { assertPermit(event, 'start'); keys.arm(request); },
    },
    'recording:shortcuts': {
      parseArgs: (args) => Bindings.parse(args),
      handle: (event, value) => { assertPermit(event, 'start'); return keys.settings(value); },
    },
    'recording:command': {
      parseArgs: (args) => Command.parse(args),
      handle: (event, action) => { assertPermit(event, 'control'); return controller.command(action); },
    },
  };
}
