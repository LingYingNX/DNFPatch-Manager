import { stat } from "node:fs/promises";
import { win32 } from "node:path";
import { type BrowserWindow, ipcMain, shell } from "electron";
import type { ZodType } from "zod";
import { dissolveGroupLifecycle } from "../../core/application/library-lifecycle-service";
import { resolveLibraryPath } from "../../core/paths/library-path";
import { createWallpaperEngineCatalog } from "../../core/wallpapers/wallpaper-engine-catalog";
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
  OpenPatchWithToolRequestSchema,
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
import { apiError, toApiResult } from "./api-result";
import { registerAppearanceIpc } from "./appearance-ipc";
import { registerBootstrapIpc } from "./bootstrap-ipc";
import { pinCurrentSiblingOrder, registerCategoryCommandIpc } from "./category-command-ipc";
import { registerCategoryExportIpc } from "./category-export-ipc";
import { registerCategoryStyleIpc } from "./category-style-ipc";
import { registerCategoryTransferIpc } from "./category-transfer-ipc";
import { registerMoveIpc } from "./move-ipc";
import { registerPatchDragIpc } from "./patch-drag-ipc";
import { launchPatchTool } from "./patch-tool-launcher";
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
      wallpaperEngine: createWallpaperEngineCatalog({
        readDirectory: async () => null,
      }),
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
    libraryLifecycle,
    libraryReadModel,
    mutationMutex,
    paths,
    presetService,
    previews,
    recoveryState,
    recycle,
    videoPreviewScheduler,
    wallpaper,
    wallpaperEngine,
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
  registerAppearanceIpc({
    binding,
    mutationMutex,
    wallpaper: runtime.wallpaper,
    wallpaperEngine: runtime.wallpaperEngine,
    window,
  });
  registerPreviewIpc({ libraryRoot: paths.libraryRoot, mutationMutex, previews, window });
  registerPatchDragIpc({ libraryRoot: paths.libraryRoot });
  registerCategoryExportIpc({ libraryRoot: paths.libraryRoot, window });

  register(IPC_CHANNELS.scan, ScanRequestSchema, async (request) =>
    toApiResult(await libraryReadModel.scanCategoryView(request)),
  );

  register(IPC_CHANNELS.scanGroup, ScanGroupRequestSchema, async ({ groupId }) =>
    toApiResult(await libraryReadModel.scanGroupView(groupId)),
  );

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

  register(IPC_CHANNELS.openPatchWithTool, OpenPatchWithToolRequestSchema, async (request) => {
    if (!isLibraryPatchPath(request.relativePath)) {
      return { ok: false, error: apiError("INVALID_INPUT") };
    }
    const settings = binding.getSettings();
    if (!settings.ok) return { ok: false, error: apiError(settings.error.code) };
    const executable = settings.value.patchTools[request.toolId];
    if (executable === null) return { ok: false, error: apiError("PATCH_TOOL_NOT_CONFIGURED") };
    const source = resolveLibraryPath(paths.libraryRoot, request.relativePath);
    if (!source.ok) return { ok: false, error: apiError("INVALID_INPUT") };
    try {
      const metadata = await stat(source.value);
      if (!metadata.isFile()) return { ok: false, error: apiError("TARGET_MISSING") };
    } catch {
      return { ok: false, error: apiError("TARGET_MISSING") };
    }
    // 工具是外部程序，补丁路径必须作为独立参数传入。
    try {
      if (!(await stat(executable)).isFile()) {
        return { ok: false, error: apiError("PATCH_TOOL_LAUNCH_FAILED") };
      }
    } catch {
      return { ok: false, error: apiError("PATCH_TOOL_LAUNCH_FAILED") };
    }
    if (!launchPatchTool(executable, source.value).ok) {
      return { ok: false, error: apiError("PATCH_TOOL_LAUNCH_FAILED") };
    }
    return { ok: true, value: { opened: true } };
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
  registerBootstrapIpc({
    binding,
    categoryStyle,
    presetService,
    recycle,
    recoveryState,
    wallpaper,
    wallpaperEngine,
    window,
  });
  registerUpdateIpc(window, isPackaged);
  registerRecoveryMode(recoveryState);
}
