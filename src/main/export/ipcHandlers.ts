import type { IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { noArgs, type InvokeHandlerMap } from '../../shared/ipc';
import type { ExportService } from './service';

const Options = z.discriminatedUnion('format', [
  z.strictObject({ format: z.literal('mp4'), shortEdge: z.literal([720, 1080, 1440, 2160]),
    fps: z.literal([30, 60]), quality: z.enum(['standard', 'high', 'veryhigh']), muteSpeed: z.boolean() }),
  z.strictObject({ format: z.literal('gif'), width: z.number().int().min(320).max(1920),
    fps: z.literal([10, 15, 20, 25]) }),
]);
const Start = z.tuple([z.uuid(), Options]);
const Result = z.tuple([z.boolean()]);
const Frame = z.tuple([z.number().int().nonnegative(), z.instanceof(Uint8Array).refine((view) => view.byteLength <= 96 * 1024 * 1024)]);
type Channel = 'export:start' | 'export:status' | 'export:cancel' | 'export:openResult' | 'export:workerInit' | 'export:workerFrame' | 'export:workerDone';

export function createExportHandlers(service: ExportService, fromEditor: (e: IpcMainInvokeEvent) => boolean): Pick<InvokeHandlerMap<IpcMainInvokeEvent>, Channel> {
  function editor(event: IpcMainInvokeEvent): void {
    if (!fromEditor(event)) throw new Error('Only an editor can control offline export');
  }
  return {
    'export:start': {
      parseArgs: (args) => Start.parse(args),
      handle: (event, id, options) => { editor(event); return service.start(event.sender, id, options); },
    },
    'export:status': { parseArgs: noArgs, handle: (event) => { editor(event); return service.status(); } },
    'export:cancel': { parseArgs: noArgs, handle: (event) => { editor(event); return service.cancel(); } },
    'export:openResult': {
      parseArgs: (args) => Result.parse(args),
      handle: (event, folder) => { editor(event); return service.openResult(folder); },
    },
    'export:workerInit': { parseArgs: noArgs, handle: (event) => service.init(event.sender) },
    'export:workerFrame': { parseArgs: (args) => Frame.parse(args), handle: (event, i, bytes) => service.accept(event.sender, i, bytes) },
    'export:workerDone': { parseArgs: (args) => Result.parse(args), handle: (event, ok) => service.complete(event.sender, ok) },
  };
}
