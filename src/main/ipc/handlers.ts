import { app, type IpcMainInvokeEvent } from 'electron';
import type { OverlayDragPhase } from '../../shared/recording';
import type { CaptureCapabilities, SourceInfo } from '../../shared/capture';
import { noArgs, type InvokeHandlerMap } from '../../shared/ipc';
import { createAvInvokeHandlers, type AvIpcDeps } from '../capture/avIpcHandlers';
import type { ExportService } from '../export/service';
import { createExportHandlers } from '../export/ipcHandlers';
import type { RecordingShortcutManager } from '../recording/shortcuts';
import type { RecordingController } from '../recording/controller';
import { createRecordingHandlers } from '../recording/ipcHandlers';
import type { RegionPickerService } from '../capture/regionPicker';
import { parsePickRegionArgs, parseRegionPickedArgs } from '../capture/regionPickerArgs';
import type { ProjectCatalog } from '../project/catalog';
import type { BackgroundAssets } from '../project/backgroundAssets';
import { createBackgroundHandlers } from '../project/backgroundAssetsIpc';
import { createCatalogHandlers } from '../project/catalogIpc';
import { createPresetHandlers } from '../project/presetIpc';
import type { PresetService } from '../project/presets';
import { createProjectInvokeHandlers, type ProjectDialogs, type ProjectIpcStore } from '../project/ipcHandlers';

/** Main-process services the handlers read from. */
export interface InvokeHandlerDeps {
  /** Cached startup self-check; see src/main/capture/capabilities.ts. */
  readonly getCaptureCapabilities: () => Promise<CaptureCapabilities>;
  /** Monitor and window listing; see src/main/capture/sources.ts. */
  readonly listCaptureSources: () => Promise<SourceInfo[]>;
  /** Region picker overlay; see src/main/capture/regionPicker.ts. */
  readonly regionPicker: RegionPickerService;
  /** Project storage; see src/main/project/store.ts. */
  readonly projectStore: ProjectIpcStore;
  /** Native open dialogs for projects and relinked media; see src/main/project/dialogs.ts. */
  readonly projectDialogs: ProjectDialogs<IpcMainInvokeEvent>;
  /** Audio/webcam capture and the privacy-settings link; see src/main/capture/avCapture.ts. */
  readonly av: AvIpcDeps;
  readonly recording: RecordingController;
  readonly shortcuts: RecordingShortcutManager;
  readonly exporter: ExportService;
  readonly presets: PresetService;
  readonly catalog: ProjectCatalog;
  readonly backgroundAssets: BackgroundAssets;
  readonly canControlExport: (event: IpcMainInvokeEvent) => boolean;
  readonly dragRecordingOverlay: (sender: number, phase: OverlayDragPhase) => boolean;
  readonly canControlRecording: (event: IpcMainInvokeEvent, action: 'read' | 'start' | 'control') => boolean;
}

/** One handler per channel in `InvokeContract`; the type makes a missing one a compile error. */
export function createInvokeHandlers(
  deps: InvokeHandlerDeps,
): InvokeHandlerMap<IpcMainInvokeEvent> {
  return {
    'app:getVersion': {
      parseArgs: noArgs,
      handle: () => app.getVersion(),
    },
    'capture:getCapabilities': {
      parseArgs: noArgs,
      handle: () => deps.getCaptureCapabilities(),
    },
    'capture:listSources': {
      parseArgs: noArgs,
      handle: () => deps.listCaptureSources(),
    },
    'capture:pickRegion': {
      parseArgs: parsePickRegionArgs,
      handle: (event, request) => deps.regionPicker.pick(request, event.sender),
    },
    'capture:regionPicked': {
      parseArgs: parseRegionPickedArgs,
      handle: (event, rectDip) => deps.regionPicker.confirm(event.sender, rectDip),
    },
    'capture:regionCancelled': {
      parseArgs: noArgs,
      handle: (event) => deps.regionPicker.cancel(event.sender),
    },
    ...createProjectInvokeHandlers<IpcMainInvokeEvent>(deps.projectStore, deps.projectDialogs, deps.catalog.remember,
      async () => (await deps.getCaptureCapabilities()).ffmpegPath),
    ...createAvInvokeHandlers(deps.av),
    'recording:overlayDrag': {
      parseArgs(args) {
        const p = args[0];
        if (args.length !== 1 || (p !== 'begin' && p !== 'move' && p !== 'end')) throw new Error('Invalid recording overlay drag');
        return [p];
      },
      handle(event, phase) {
        if (!deps.dragRecordingOverlay(event.sender.id, phase)) throw new Error('Only the recording overlay may drag its window');
      },
    },
    ...createRecordingHandlers(deps.recording, deps.shortcuts, deps.canControlRecording),
    ...createExportHandlers(deps.exporter, deps.canControlExport),
    ...createPresetHandlers(deps.presets, deps.canControlExport),
    ...createCatalogHandlers(deps.catalog, deps.canControlExport),
    ...createBackgroundHandlers(deps.backgroundAssets, deps.canControlExport),
  };
}
