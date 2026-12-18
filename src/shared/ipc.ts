/**
 * Typed IPC contract shared by the main process, the preload script and the renderer.
 *
 * This module must stay free of Electron, Node and DOM imports so that every process can load
 * it. Electron objects are passed in through the structural `IpcMainLike` / `IpcRendererLike`
 * interfaces instead.
 *
 * Adding an invoke channel:
 *   1. Add an entry to `InvokeContract` (argument tuple and result type).
 *   2. Add the channel name to `INVOKE_CHANNELS`, the runtime allowlist checked by preload.
 *      The `satisfies` clause fails to compile if the two drift apart.
 *   3. Add a handler with an argument parser in `src/main/ipc/handlers.ts`. `InvokeHandlerMap`
 *      requires one entry per channel, so a missing handler is a compile error.
 */

import type { AvRecorderCommand, AvRecorderMessage, PrivacySettingsKind } from './avCapture';
import type { CaptureCapabilities, PickRegionRequest, Rect, SourceInfo } from './capture';
import type { ProjectModel } from '../domain/model';
import type { MediaKey, PendingMediaResult, ProjectOpenResult, ProjectSaveResult } from './project';
import type { ProjectPreviewResult } from './preview';
import type { PresetAction } from '../domain/presets';
import type { PresetResult } from './presets';
import type { BackgroundImage, BackgroundSelection } from './backgroundAssets';
import type { ProjectHomeState, RecoverResult } from './projectHome';
import type { ExportOptions, ExportPayload, ExportStatus } from './export';
import type { OverlayDragPhase, RecordingCommand, RecordingRequest, RecordingShortcuts, RecordingStatus, ShortcutSettings } from './recording';

// ---------------------------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------------------------

/** Request/response channels (renderer → main, `ipcRenderer.invoke` / `ipcMain.handle`). */
export interface InvokeContract {
  /** Application version from package.json. Smoke test for the IPC path. */
  'app:getVersion': { args: []; result: string };
  /** Cached result of the FFmpeg / input hook self-check run once at startup. */
  'capture:getCapabilities': { args: []; result: CaptureCapabilities };
  /** Monitors and visible top-level windows with thumbnails (Requirement 1.1). */
  'capture:listSources': { args: []; result: SourceInfo[] };
  /**
   * Opens the region picker overlay. Resolves with the region in physical virtual-desktop
   * pixels, or null if the user cancelled (Requirements 1.2, 1.3).
   */
  'capture:pickRegion': { args: [request: PickRegionRequest]; result: Rect | null };
  /** Region picker overlay only: the confirmed selection, DIP relative to its display. */
  'capture:regionPicked': { args: [rectDip: Rect]; result: void };
  /** Region picker overlay only: the user cancelled. */
  'capture:regionCancelled': { args: []; result: void };
  /**
   * Validates the edited project and schedules an autosave 2 s after the last change
   * (Requirement 5.2). Invalid data is refused with field paths and nothing is written.
   */
  'project:preview': { args: [projectId: string]; result: ProjectPreviewResult };
  'project:chooseBackground': { args: [projectId: string]; result: BackgroundSelection };
  'project:backgroundBytes': { args: [projectId: string, ref: string]; result: BackgroundImage | null };
  'home:projects': { args: []; result: ProjectHomeState };
  'home:open': { args: [cardId: string]; result: ProjectOpenResult };
  'home:thumb': { args: [cardId: string]; result: string | null };
  'home:recover': { args: [cardId: string]; result: RecoverResult };
  'home:trashRecording': { args: [cardId: string]; result: boolean };
  'preset:list': { args: []; result: PresetResult };
  'preset:mutate': { args: [action: PresetAction]; result: PresetResult };
  'preset:import': { args: []; result: PresetResult };
  'preset:export': { args: [id: string]; result: PresetResult };
  'recording:state': { args: []; result: RecordingStatus };
  'recording:start': { args: [request: RecordingRequest]; result: RecordingStatus };
  'recording:arm': { args: [request: RecordingRequest | null]; result: void };
  'recording:shortcuts': { args: [bindings?: RecordingShortcuts]; result: ShortcutSettings };
  'recording:overlayDrag': { args: [phase: OverlayDragPhase]; result: void };
  'recording:command': { args: [command: RecordingCommand]; result: RecordingStatus };
  'project:update': { args: [projectId: string, project: ProjectModel]; result: ProjectSaveResult };
  /** Writes pending changes of the project now. */
  'project:flush': { args: [projectId: string]; result: ProjectSaveResult };
  /** Flushes and closes the project; on a failed write it stays open. */
  'project:close': { args: [projectId: string]; result: ProjectSaveResult };
  /**
   * Opens the project folder at an absolute path. Only folders under the projects root or
   * created/allowed by the main process are accepted ('not_allowed' otherwise).
   */
  'project:openPath': { args: [folder: string]; result: ProjectOpenResult };
  /** Shows the native folder dialog and opens the chosen project; null if cancelled. */
  'project:openDialog': { args: []; result: ProjectOpenResult | null };
  /**
   * Pending open with missing media (Requirement 5.9): shows a native file dialog for `key` and
   * copies the chosen file into the project folder. project.json is written on finish only.
   */
  'project:relinkMedia': { args: [pendingId: string, key: MediaKey]; result: PendingMediaResult };
  /** Pending open: removes a missing optional track (system audio, microphone, webcam). */
  'project:dropMissingTrack': { args: [pendingId: string, key: MediaKey]; result: PendingMediaResult };
  /** Pending open: completes it once no required file is missing. */
  'project:finishOpen': { args: [pendingId: string]; result: ProjectOpenResult };
  /** Pending open: abandons it and deletes the files copied in for it. */
  'project:cancelOpen': { args: [pendingId: string]; result: void };
  /** Opens the Windows microphone or camera privacy page (Requirement 27.5). */
  'av:openPrivacySettings': { args: [kind: PrivacySettingsKind]; result: void };
  /** Hidden recorder window only: long-polls the next command from the main process. */
  'export:start': { args: [projectId: string, options: ExportOptions]; result: ExportStatus };
  'export:status': { args: []; result: ExportStatus };
  'export:cancel': { args: []; result: ExportStatus };
  'export:openResult': { args: [folder: boolean]; result: void };
  'export:workerInit': { args: []; result: ExportPayload };
  'export:workerFrame': { args: [index: number, frame: Uint8Array]; result: void };
  'export:workerDone': { args: [ok: boolean]; result: void };
  'avrec:nextCommand': { args: []; result: AvRecorderCommand };
  /** Hidden recorder window only: main hr clock in ms, for the clock offset handshake. */
  'avrec:clockPing': { args: []; result: number };
  /** Hidden recorder window only: PCM / encoded video chunks and track state. */
  'avrec:post': { args: [message: AvRecorderMessage]; result: void };
}

export type InvokeChannel = keyof InvokeContract;
export type InvokeArgs<C extends InvokeChannel> = InvokeContract[C]['args'];
export type InvokeResult<C extends InvokeChannel> = InvokeContract[C]['result'];

/** Runtime allowlist of invoke channels. Preload refuses every channel not listed here. */
export const INVOKE_CHANNELS = Object.freeze({
  'app:getVersion': true,
  'capture:getCapabilities': true,
  'capture:listSources': true,
  'capture:pickRegion': true,
  'capture:regionPicked': true,
  'capture:regionCancelled': true,
  'project:preview': true,
  'project:chooseBackground': true,
  'project:backgroundBytes': true,
  'home:projects': true,
  'home:open': true,
  'home:thumb': true,
  'home:recover': true,
  'home:trashRecording': true,
  'preset:list': true,
  'preset:mutate': true,
  'preset:import': true,
  'preset:export': true,
  'recording:state': true,
  'recording:start': true,
  'recording:arm': true,
  'recording:shortcuts': true,
  'recording:command': true,
  'recording:overlayDrag': true,
  'project:update': true,
  'project:flush': true,
  'project:close': true,
  'project:openPath': true,
  'project:openDialog': true,
  'project:relinkMedia': true,
  'project:dropMissingTrack': true,
  'project:finishOpen': true,
  'project:cancelOpen': true,
  'av:openPrivacySettings': true,
  'export:start': true,
  'export:status': true,
  'export:cancel': true,
  'export:openResult': true,
  'export:workerInit': true,
  'export:workerFrame': true,
  'export:workerDone': true,
  'avrec:nextCommand': true,
  'avrec:clockPing': true,
  'avrec:post': true,
} as const satisfies Record<InvokeChannel, true>);

export function isInvokeChannel(value: unknown): value is InvokeChannel {
  return typeof value === 'string' && Object.hasOwn(INVOKE_CHANNELS, value);
}

// ---------------------------------------------------------------------------------------------
// Renderer side (used by preload, typed for the UI)
// ---------------------------------------------------------------------------------------------

export type Invoke = <C extends InvokeChannel>(
  channel: C,
  ...args: InvokeArgs<C>
) => Promise<InvokeResult<C>>;

/** The only object preload exposes to the renderer, as `window.api`. */
export interface RendererApi {
  readonly invoke: Invoke;
}

export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}

export function createRendererApi(ipcRenderer: IpcRendererLike): RendererApi {
  const invoke = (channel: unknown, ...args: unknown[]): Promise<unknown> => {
    if (!isInvokeChannel(channel)) {
      return Promise.reject(new Error(`IPC channel is not allowed: ${String(channel)}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  };
  return { invoke: invoke as Invoke };
}

// ---------------------------------------------------------------------------------------------
// Main side
// ---------------------------------------------------------------------------------------------

/**
 * Validates the raw arguments received from the renderer and returns them typed.
 * Renderer input is untrusted: parsers must check shape and ranges and throw on bad input.
 */
export type ArgsParser<A extends readonly unknown[]> = (args: readonly unknown[]) => A;

export interface InvokeHandler<C extends InvokeChannel, E> {
  readonly parseArgs: ArgsParser<InvokeArgs<C>>;
  // Method syntax on purpose: keeps handlers of different channels assignable to the
  // union type used when registering them in a loop.
  handle(event: E, ...args: InvokeArgs<C>): InvokeResult<C> | Promise<InvokeResult<C>>;
}

export type InvokeHandlerMap<E> = { readonly [C in InvokeChannel]: InvokeHandler<C, E> };

export interface IpcMainLike<E> {
  handle(channel: string, listener: (event: E, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

/** Argument parser for channels that take no arguments. */
export function noArgs(args: readonly unknown[]): [] {
  if (args.length !== 0) {
    throw new TypeError(`Expected no arguments, received ${args.length}`);
  }
  return [];
}

/**
 * Registers one handler per contract channel. Each call is rejected unless `isTrustedSender`
 * accepts the event and the channel's parser accepts the arguments.
 *
 * @returns a function that removes all registered handlers.
 */
export function registerInvokeHandlers<E>(
  ipcMain: IpcMainLike<E>,
  handlers: InvokeHandlerMap<E>,
  isTrustedSender: (event: E) => boolean,
): () => void {
  const channels = Object.keys(INVOKE_CHANNELS) as InvokeChannel[];

  const register = <C extends InvokeChannel>(channel: C, handler: InvokeHandler<C, E>): void => {
    ipcMain.handle(channel, async (event, ...rawArgs) => {
      if (!isTrustedSender(event)) {
        throw new Error(`Rejected IPC call on "${channel}" from an untrusted sender`);
      }
      const args = handler.parseArgs(rawArgs);
      return handler.handle(event, ...args);
    });
  };

  for (const channel of channels) {
    register(channel, handlers[channel]);
  }

  return () => {
    for (const channel of channels) {
      ipcMain.removeHandler(channel);
    }
  };
}
