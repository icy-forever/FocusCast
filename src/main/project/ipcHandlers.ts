/**
 * IPC handlers for the `project:*` channels. Spread into the map built by
 * src/main/ipc/handlers.ts. Generic over the event type so tests need no Electron.
 *
 * File and folder paths never come from the renderer for anything but `project:openPath`
 * (which the store restricts to the projects root): the open and relink dialogs run in main.
 */
import { z } from 'zod';
import type { ProjectModel } from '../../domain/model';
import type { InvokeHandlerMap } from '../../shared/ipc';
import { MEDIA_KEYS, type MediaKey } from '../../shared/project';
import type { ProjectStore } from './store';
import { loadProjectPreview } from './previewMedia';

export type ProjectInvokeChannel =
  | 'project:preview'
  | 'project:update'
  | 'project:flush'
  | 'project:close'
  | 'project:openPath'
  | 'project:openDialog'
  | 'project:relinkMedia'
  | 'project:dropMissingTrack'
  | 'project:finishOpen'
  | 'project:cancelOpen';

/** The store methods reachable from the renderer. */
export type ProjectIpcStore = Pick<
  ProjectStore,
  'resolveMedia' | 'update' | 'flush' | 'close' | 'open' | 'allowDir' | 'relinkMedia' | 'dropMissingTrack' | 'finishOpen' | 'cancelOpen'
>;

/** Native dialogs shown by the main process, parented to the calling window. */
export interface ProjectDialogs<E> {
  /** Absolute folder the user picked, or undefined when cancelled. */
  pickProjectFolder(event: E): Promise<string | undefined>;
  /** Absolute file the user picked as a replacement for `key`, or undefined when cancelled. */
  pickMediaFile(event: E, key: MediaKey, defaultDir: string): Promise<string | undefined>;
}

const ProjectIdSchema = z.uuid('Expected a project id');
const PendingIdSchema = z.uuid('Expected a pending open id');
const MediaKeySchema = z.enum(MEDIA_KEYS as [MediaKey, ...MediaKey[]]);

/** Longest Windows path (extended-length form). */
const MAX_PATH_LENGTH = 32_767;

const FolderPathSchema = z
  .string()
  .min(1, 'Expected a folder path')
  .max(MAX_PATH_LENGTH, 'Folder path is too long')
  .refine((value) => !value.includes('\0'), 'Folder path must not contain NUL characters');

/**
 * The project payload is only checked for being an object here: the store validates it fully
 * and answers with field paths (`{ ok: false, errors }`) instead of rejecting the call.
 */
const UpdateArgsSchema = z.tuple([ProjectIdSchema, z.looseObject({})]);
const ProjectIdArgsSchema = z.tuple([ProjectIdSchema]);
const OpenPathArgsSchema = z.tuple([FolderPathSchema]);
const PendingIdArgsSchema = z.tuple([PendingIdSchema]);
const PendingMediaArgsSchema = z.tuple([PendingIdSchema, MediaKeySchema]);
const NoArgsSchema = z.tuple([]);

function parseArgsWith<T>(schema: z.ZodType<T>, args: readonly unknown[]): T {
  const result = schema.safeParse(args);
  if (!result.success) throw new TypeError(`Invalid arguments: ${z.prettifyError(result.error)}`);
  return result.data;
}

export function createProjectInvokeHandlers<E>(
  store: ProjectIpcStore,
  dialogs: ProjectDialogs<E>,
  remember: (folder: string) => Promise<void> = async () => undefined,
  getFfmpeg?: () => Promise<string>,
): Pick<InvokeHandlerMap<E>, ProjectInvokeChannel> {
  return {
    'project:preview': {
      parseArgs: (args) => parseArgsWith(ProjectIdArgsSchema, args),
      handle: (_event, projectId) => loadProjectPreview(projectId, (id, key) => store.resolveMedia(id, key), true, getFfmpeg),
    },
    'project:update': {
      parseArgs: (args) => {
        const [projectId, project] = parseArgsWith(UpdateArgsSchema, args);
        // Typed as ProjectModel for the contract; `store.update` re-validates every field.
        return [projectId, project as unknown as ProjectModel];
      },
      handle: (_event, projectId, project) => store.update(projectId, project),
    },
    'project:flush': {
      parseArgs: (args) => parseArgsWith(ProjectIdArgsSchema, args),
      handle: (_event, projectId) => store.flush(projectId),
    },
    'project:close': {
      parseArgs: (args) => parseArgsWith(ProjectIdArgsSchema, args),
      handle: (_event, projectId) => store.close(projectId),
    },
    'project:openPath': {
      parseArgs: (args) => parseArgsWith(OpenPathArgsSchema, args),
      // The store only opens folders under the projects root or ones main created/allowed.
      handle: (_event, folder) => store.open(folder),
    },
    'project:openDialog': {
      parseArgs: (args) => parseArgsWith(NoArgsSchema, args),
      handle: async (event) => {
        const folder = await dialogs.pickProjectFolder(event);
        if (folder === undefined) return null;
        // The user chose this folder in a native dialog, so it may lie outside the root.
        // A folder that vanished in the meantime is reported by `open` as not_found.
        await store.allowDir(folder).catch(() => undefined);
        const result = await store.open(folder);
        if (result.ok) await remember(result.dir);
        return result;
      },
    },
    'project:relinkMedia': {
      parseArgs: (args) => parseArgsWith(PendingMediaArgsSchema, args),
      handle: (event, pendingId, key) =>
        store.relinkMedia(pendingId, key, ({ dir }) => dialogs.pickMediaFile(event, key, dir)),
    },
    'project:dropMissingTrack': {
      parseArgs: (args) => parseArgsWith(PendingMediaArgsSchema, args),
      handle: (_event, pendingId, key) => store.dropMissingTrack(pendingId, key),
    },
    'project:finishOpen': {
      parseArgs: (args) => parseArgsWith(PendingIdArgsSchema, args),
      handle: async (_event, pendingId) => {
        const result = await store.finishOpen(pendingId);
        if (result.ok) await remember(result.dir);
        return result;
      },
    },
    'project:cancelOpen': {
      parseArgs: (args) => parseArgsWith(PendingIdArgsSchema, args),
      handle: (_event, pendingId) => store.cancelOpen(pendingId),
    },
  };
}
