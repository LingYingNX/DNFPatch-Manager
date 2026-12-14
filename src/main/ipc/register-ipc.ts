import { stat } from "node:fs/promises";
import { win32 } from "node:path";
import { type BrowserWindow, ipcMain, shell } from "electron";
import type { ZodType } from "zod";
import { dissolveGroupLifecycle } from "../../core/application/library-lifecycle-service";
import { listLiveGroupMembers } from "../../core/groups/live-group-members";
import { readInstallationState } from "../../core/install/installation-state";
import { scanCategory, scanGroup } from "../../core/library/scanner";
import { resolveLibraryPath } from "../../core/paths/library-path";
import { emptyInstallationState, emptyPreviewState } from "../../core/state/schemas";
import {
  AddGroupMembersRequestSchema,
  type ApiResult,
  CreateGroupRequestSchema,
  DeleteRecycleItemsRequestSchema,
  DissolveGroupRequestSchema,
  EmptyRecycleRequestSchema,
  InstallBatchRequestSchema,
  InstallRequestSchema,
  IPC_CHANNELS,
  OpenExternalUrlRequestSchema,
  RecycleBatchRequestSchema,
  RecycleRequestSchema,
  RemoveGroupMembersRequestSchema,
  RestoreRequestSchema,
  RevealPatchRequestSchema,
  ScanGroupRequestSchema,
  ScanRequestSchema,
} from "../../shared/ipc-contracts";
import { isLibraryPatchPath } from "../../shared/library-patch-extensions";
import type { AppPaths, LibraryRoot } from "../app-paths";
import { createDesktopRuntime, type DesktopRuntime } from "../desktop-runtime";
import { collectMissingVideoPreviews } from "../library/video-preview-scheduler";
import { apiError, toApiResult } from "./api-result";
import { registerAppearanceIpc } from "./appearance-ipc";
import { pinCurrentSiblingOrder, registerCategoryCommandIpc } from "./category-command-ipc";
import { registerCategoryStyleIpc } from "./category-style-ipc";
import { registerCategoryTransferIpc } from "./category-transfer-ipc";
import {
  decorateGroupSnapshotWithInstallation,
  decorateGroupSnapshotWithPreviews,
  decorateSnapshotWithInstallation,
  decorateSnapshotWithPreviews,
} from "./decorate-snapshot";
import { registerMoveIpc } from "./move-ipc";
import { registerPresetIpc } from "./preset-ipc";
import { registerPreviewIpc } from "./preview-ipc";
import { registerRecoveryMode } from "./recovery-mode";
import { registerUpdateIpc } from "./update-ipc";
import { createValidatedHandler } from "./validated-handler";
import { registerWindowControlsIpc } from "./window-controls-ipc";

let compatibilityRuntime: DesktopRuntime | null = null;

function register<T, U>(
  channel: string,
  schema: ZodType<T>,
  action: (request: T) => Promise<ApiResult<U>>,
): void {
  ipcMain.removeHandler(channel);
  const handler = createValidatedHandler(schema, action);
  ipcMain.handle(channel, (_event, input: unknown) => handler(input));
}

function isDesktopRuntime(value: DesktopRuntime | AppPaths): value is DesktopRuntime {
  return "dispose" in value;
}

export async function registerIpc(
  window: BrowserWindow,
  runtimeOrPaths: DesktopRuntime | AppPaths,
  isPackaged: boolean,
  defaultLibraryRoot?: LibraryRoot,
): Promise<void> {
  let runtime: DesktopRuntime;
  if (isDesktopRuntime(runtimeOrPaths)) {
    runtime = runtimeOrPaths;
  } else {
    compatibilityRuntime?.dispose();
    compatibilityRuntime = null;
    runtime = await createDesktopRuntime({
      defaultLibraryRoot: defaultLibraryRoot ?? runtimeOrPaths.libraryRoot,
      onPatchLibraryChanged: undefined,
      paths: runtimeOrPaths,
      window,
    });
    compatibilityRuntime = runtime;
    if (typeof window.once === "function") {
      window.once("closed", () => {
        runtime.dispose();
        if (compatibilityRuntime === runtime) compatibilityRuntime = null;
      });
    }
  }

  const {
    binding,
    categoryDelete,
    categoryOrder,
    categoryRelocation,
    categoryStyle,
    commands,
    groups,
    installationStore,
    libraryLifecycle,
    mutationMutex,
    paths,
    presetService,
    previewAssets,
    previews,
    recoveryState,
    recycle,
    scanCache,
    videoPreviewScheduler,
  } = runtime;
  const { getInstallService } = binding;

  registerWindowControlsIpc(window);
  registerCategoryStyleIpc(categoryStyle);
  registerCategoryTransferIpc({
    categoryOrder,
    mutationMutex,
    paths,
    relocateCategory: async (request) => toApiResult(await categoryRelocation.move(request)),
    enqueueVideoPreviews: (relativePaths) => videoPreviewScheduler.schedule(relativePaths),
  });
  registerCategoryCommandIpc({
    deleteCategory: (request) =>
      mutationMutex.runExclusive(async () => {
        const result = await categoryDelete.remove(request);
        if (!result.ok) return toApiResult(result);
        const styleResult = await categoryStyle.remove(request.relativePath);
        return styleResult.ok ? result : toApiResult(styleResult);
      }),
    renameCategory: (request) =>
      mutationMutex.runExclusive(async () => {
        await pinCurrentSiblingOrder(
          paths,
          categoryOrder,
          win32.dirname(request.relativePath) === "." ? "" : win32.dirname(request.relativePath),
        );
        return toApiResult(await categoryRelocation.rename(request));
      }),
    paths,
    categoryOrder,
    categoryStyle,
    mutationMutex,
  });
  registerPresetIpc({ service: presetService, mutationMutex });
  registerAppearanceIpc({ binding, mutationMutex, wallpaper: runtime.wallpaper, window });
  registerPreviewIpc({ libraryRoot: paths.libraryRoot, mutationMutex, previews, window });

  register(IPC_CHANNELS.scan, ScanRequestSchema, async (request) => {
    const [savedOrders, installation, previewState, groupState] = await Promise.all([
      categoryOrder.getAll(),
      readInstallationState(installationStore),
      previews.read(),
      groups.list(),
    ]);
    if (!savedOrders.ok && !recoveryState.readOnly) {
      return { ok: false, error: apiError(savedOrders.error.code) };
    }
    const groupsForScan = groupState.ok ? groupState.value : null;
    const scanKey = JSON.stringify({
      relativePath: request.relativePath,
      includeDescendants: request.includeDescendants,
      savedOrders: savedOrders.ok ? savedOrders.value : {},
      groups: groupsForScan,
    });
    const scanned = await scanCache.getOrLoad(scanKey, () =>
      scanCategory(paths.libraryRoot, request.relativePath, {
        includeDescendants: request.includeDescendants,
        savedOrders: savedOrders.ok ? savedOrders.value : {},
        ...(groupsForScan === null ? {} : { groupsState: groupsForScan }),
        ...(groupsForScan === null ? { groups } : {}),
      }),
    );
    if (!scanned.ok) {
      return toApiResult(scanned);
    }
    if (!installation.ok && !recoveryState.readOnly) {
      return { ok: false, error: apiError(installation.error.code) };
    }
    if (!previewState.ok && !recoveryState.readOnly) {
      return { ok: false, error: apiError(previewState.error.code) };
    }
    if (!groupState.ok && !recoveryState.readOnly) {
      return { ok: false, error: apiError(groupState.error.code) };
    }
    const groupMemberPaths = new Map<string, readonly string[]>();
    if (groupState.ok) {
      for (const group of groupState.value.groups) {
        const liveMembers = await listLiveGroupMembers(paths.libraryRoot, group);
        if (!liveMembers.ok) {
          return { ok: false, error: apiError("LIBRARY_IO") };
        }
        groupMemberPaths.set(
          group.id,
          liveMembers.value.map((member) => member.relativePath),
        );
      }
    }
    const missingPreviews = collectMissingVideoPreviews(scanned.value.patches);
    videoPreviewScheduler.schedule(
      request.relativePath === ""
        ? missingPreviews.filter((relativePath) => !relativePath.includes("\\"))
        : missingPreviews,
    );
    const installed = decorateSnapshotWithInstallation(
      scanned.value,
      installation.ok ? installation.value.state : emptyInstallationState(),
      groupMemberPaths,
    );
    return toApiResult(
      decorateSnapshotWithPreviews(
        installed,
        previewState.ok ? previewState.value : emptyPreviewState(),
        previewAssets,
      ),
    );
  });

  register(IPC_CHANNELS.scanGroup, ScanGroupRequestSchema, async ({ groupId }) => {
    const [scanned, installation, previewState] = await Promise.all([
      scanGroup(paths.libraryRoot, groupId, { groups }),
      readInstallationState(installationStore),
      previews.read(),
    ]);
    if (!scanned.ok) return toApiResult(scanned);
    if (!installation.ok && !recoveryState.readOnly) {
      return { ok: false, error: apiError(installation.error.code) };
    }
    if (!previewState.ok && !recoveryState.readOnly) {
      return { ok: false, error: apiError(previewState.error.code) };
    }
    const installed = decorateGroupSnapshotWithInstallation(
      scanned.value,
      installation.ok ? installation.value.state : emptyInstallationState(),
    );
    return toApiResult(
      decorateGroupSnapshotWithPreviews(
        installed,
        previewState.ok ? previewState.value : emptyPreviewState(),
        previewAssets,
      ),
    );
  });

  register(IPC_CHANNELS.revealPatch, RevealPatchRequestSchema, async ({ relativePath }) => {
    if (!isLibraryPatchPath(relativePath)) {
      return { ok: false, error: apiError("INVALID_INPUT") };
    }
    const source = resolveLibraryPath(paths.libraryRoot, relativePath);
    if (!source.ok) {
      return { ok: false, error: apiError("INVALID_INPUT") };
    }
    try {
      const metadata = await stat(source.value);
      if (!metadata.isFile()) {
        return { ok: false, error: apiError("TARGET_MISSING") };
      }
      shell.showItemInFolder(source.value);
      return { ok: true, value: { revealed: true } };
    } catch {
      return { ok: false, error: apiError("TARGET_MISSING") };
    }
  });

  register(IPC_CHANNELS.openExternalUrl, OpenExternalUrlRequestSchema, async ({ url }) => {
    try {
      await shell.openExternal(url);
      return { ok: true, value: null };
    } catch {
      return { ok: false, error: apiError("OPEN_EXTERNAL_FAILED") };
    }
  });

  register(IPC_CHANNELS.createGroup, CreateGroupRequestSchema, async (request) =>
    toApiResult(await commands.createGroup({ ...request, libraryRoot: paths.libraryRoot })),
  );

  register(IPC_CHANNELS.addGroupMembers, AddGroupMembersRequestSchema, async (request) =>
    mutationMutex.runExclusive(async () => {
      const result = await groups.addMembers(request.groupId, request.patchRelativePaths);
      return toApiResult(result);
    }),
  );

  register(IPC_CHANNELS.removeGroupMembers, RemoveGroupMembersRequestSchema, async (request) =>
    mutationMutex.runExclusive(async () =>
      toApiResult(await groups.removeMembers(request.groupId, request.patchRelativePaths)),
    ),
  );

  register(IPC_CHANNELS.dissolveGroup, DissolveGroupRequestSchema, async (request) =>
    mutationMutex.runExclusive(async () => {
      const result = await dissolveGroupLifecycle({
        groupId: request.groupId,
        groups,
        previews,
      });
      return toApiResult(result);
    }),
  );

  registerMoveIpc({
    lifecycle: libraryLifecycle,
    mutationMutex,
  });

  register(IPC_CHANNELS.recycleItem, RecycleRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => {
      const result = await libraryLifecycle.recycle(request);
      return result.ok ? { ok: true, value: { id: result.value.entry.id } } : toApiResult(result);
    }),
  );

  register(IPC_CHANNELS.recycleItems, RecycleBatchRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => {
      const result = await libraryLifecycle.recycleMany(request.items);
      return result.ok
        ? { ok: true, value: { ids: result.value.entries.map((entry) => entry.id) } }
        : toApiResult(result);
    }),
  );

  register(IPC_CHANNELS.restoreItem, RestoreRequestSchema, async (request) => {
    const result = await recycle.restore(request);
    return toApiResult(result);
  });

  register(IPC_CHANNELS.deleteRecycleItems, DeleteRecycleItemsRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => toApiResult(await recycle.deleteMany(request))),
  );

  register(IPC_CHANNELS.emptyRecycle, EmptyRecycleRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => toApiResult(await recycle.empty(request))),
  );

  ipcMain.removeHandler(IPC_CHANNELS.listRecycle);
  ipcMain.handle(IPC_CHANNELS.listRecycle, async () => {
    const result = await recycle.list();
    return result.ok ? { ok: true, value: { items: result.value } } : toApiResult(result);
  });

  register(IPC_CHANNELS.enableItem, InstallRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => {
      const install = getInstallService();
      return install.ok ? toApiResult(await install.value.enable(request)) : install;
    }),
  );

  register(IPC_CHANNELS.disableItem, InstallRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => {
      const install = getInstallService();
      return install.ok ? toApiResult(await install.value.disable(request)) : install;
    }),
  );

  register(IPC_CHANNELS.enableItems, InstallBatchRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => {
      const install = getInstallService();
      return install.ok ? toApiResult(await install.value.enableMany(request.items)) : install;
    }),
  );

  register(IPC_CHANNELS.disableItems, InstallBatchRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => {
      const install = getInstallService();
      return install.ok ? toApiResult(await install.value.disableMany(request.items)) : install;
    }),
  );
  registerUpdateIpc(window, isPackaged);
  registerRecoveryMode(recoveryState);
}
