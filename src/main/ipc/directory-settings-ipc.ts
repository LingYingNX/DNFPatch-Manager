import { realpath, stat } from "node:fs/promises";
import { win32 } from "node:path";
import { type BrowserWindow, dialog, ipcMain } from "electron";
import {
  createAppSettingsStore,
  readAppSettings,
  withGameDirectory,
  withPatchLibraryDirectory,
  withPatchTools,
  withWallpaperEngineDirectory,
} from "../../core/appearance/appearance-settings";
import type { AsyncMutex } from "../../core/concurrency/async-mutex";
import type { VirtualGroupService } from "../../core/groups/group-service";
import { createInstallService, type InstallService } from "../../core/install/install-service";
import {
  createInstallationStateStore,
  readInstallationState,
} from "../../core/install/installation-state";
import type { StateStoreError } from "../../core/state/atomic-json-store";
import type { AppSettings } from "../../core/state/schemas";
import {
  type ApiResult,
  IPC_CHANNELS,
  SelectPatchToolRequestSchema,
  SetGameDirectoryRequestSchema,
  SetPatchLibraryDirectoryRequestSchema,
  SetPatchToolRequestSchema,
  SetWallpaperEngineDirectoryRequestSchema,
} from "../../shared/ipc-contracts";
import type { PatchToolPaths } from "../../shared/patch-tools";
import { pathKey } from "../../shared/path-key";
import { type AppPaths, type LibraryRoot, parseGameRoot, parseLibraryRoot } from "../app-paths";
import { apiError } from "./api-result";

type SettingsState =
  | { readonly ok: true; readonly value: AppSettings }
  | { readonly ok: false; readonly error: StateStoreError };

export type AppSettingsBinding = {
  readonly getDirectorySnapshot: () => DirectorySettingsSnapshot;
  readonly getInstallService: () => ApiResult<InstallService>;
  readonly getSettings: () => SettingsState;
  readonly updateSettings: (next: AppSettings) => Promise<ApiResult<AppSettings>>;
};
export type DirectorySettingsSnapshot = {
  readonly gameDirectory: ApiResult<{ readonly gameDirectory: string | null }>;
  readonly patchLibraryDirectory: ApiResult<{ readonly patchLibraryDirectory: string }>;
  readonly wallpaperEngineDirectory: ApiResult<{
    readonly wallpaperEngineDirectory: string | null;
  }>;
  readonly patchTools: ApiResult<{ readonly patchTools: PatchToolPaths }>;
};

export type DirectorySettingsIpcOptions = {
  readonly window: BrowserWindow;
  readonly paths: AppPaths;
  readonly mutationMutex: AsyncMutex;
  readonly groups: VirtualGroupService;
  readonly defaultLibraryRoot: LibraryRoot;
  readonly onPatchLibraryChanged?: ((setting: string) => Promise<void>) | undefined;
  /** 用户改 Wallpaper Engine 目录后，通知壁纸目录缓存失效。 */
  readonly onWallpaperEngineDirectoryChanged?: (() => void) | undefined;
};

/** 游戏根目录下必须存在的子目录：贴图、音效与视频补丁的落盘位置。 */
export const GAME_SUBDIRECTORIES = ["ImagePacks2", "SoundPacks", "video"] as const;

/** 校验游戏根目录是否包含全部必需子目录（真实 FS 探测，缺失任一即不通过）。 */
export async function assertGameRootHasSubdirectories(gameRoot: string): Promise<boolean> {
  const checks = await Promise.all(
    GAME_SUBDIRECTORIES.map((name) =>
      stat(win32.join(gameRoot, name))
        .then((metadata) => metadata.isDirectory())
        .catch(() => false),
    ),
  );
  return checks.every((exists) => exists);
}

async function resolveExistingDirectory(value: string): Promise<string | null> {
  try {
    const resolved = await realpath(value);
    return (await stat(resolved)).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

export async function registerDirectorySettingsIpc({
  window,
  paths,
  mutationMutex,
  groups,
  defaultLibraryRoot,
  onPatchLibraryChanged,
  onWallpaperEngineDirectoryChanged,
}: DirectorySettingsIpcOptions): Promise<AppSettingsBinding> {
  const store = createAppSettingsStore(win32.join(paths.dataRoot, "settings.json"));
  const installationStore = createInstallationStateStore(
    win32.join(paths.dataRoot, "installation-state.json"),
  );
  let state: SettingsState = await readAppSettings(store);

  const saveSettings = async (next: AppSettings): Promise<ApiResult<AppSettings>> => {
    const written = await store.write(next);
    if (!written.ok) return { ok: false, error: apiError(written.error.code) };
    state = { ok: true, value: next };
    return { ok: true, value: next };
  };

  const guardInstallationInUse = async (
    changed: boolean,
    errorCode: string,
  ): Promise<ApiResult<never> | null> => {
    if (!changed) return null;
    const installation = await readInstallationState(installationStore);
    if (!installation.ok) return { ok: false, error: apiError(installation.error.code) };
    return installation.value.state.records.length > 0
      ? { ok: false, error: apiError(errorCode) }
      : null;
  };

  const currentGameDirectory = (): ApiResult<{ readonly gameDirectory: string | null }> =>
    state.ok
      ? { ok: true, value: { gameDirectory: state.value.gameDirectory } }
      : { ok: false, error: apiError(state.error.code) };

  const currentPatchLibraryDirectory = (): ApiResult<{
    readonly patchLibraryDirectory: string;
  }> =>
    state.ok
      ? {
          ok: true,
          value: {
            patchLibraryDirectory:
              state.value.patchLibraryDirectory === null
                ? defaultLibraryRoot
                : state.value.patchLibraryDirectory,
          },
        }
      : { ok: false, error: apiError(state.error.code) };

  const persistGameDirectory = async (
    nextDirectory: string,
  ): Promise<ApiResult<{ readonly gameDirectory: string | null }>> =>
    mutationMutex.runExclusive(async () => {
      if (!state.ok) return currentGameDirectory();
      const blocked = await guardInstallationInUse(
        pathKey(state.value.gameDirectory ?? "") !== pathKey(nextDirectory),
        "GAME_DIRECTORY_IN_USE",
      );
      if (blocked !== null) return blocked;
      const saved = await saveSettings(withGameDirectory(state.value, nextDirectory));
      return saved.ok ? currentGameDirectory() : saved;
    });

  const currentWallpaperEngineDirectory = (): ApiResult<{
    readonly wallpaperEngineDirectory: string | null;
  }> =>
    state.ok
      ? {
          ok: true,
          value: { wallpaperEngineDirectory: state.value.wallpaperEngineDirectory },
        }
      : { ok: false, error: apiError(state.error.code) };

  const persistWallpaperEngineDirectory = async (
    nextDirectory: string | null,
  ): Promise<ApiResult<{ readonly wallpaperEngineDirectory: string | null }>> =>
    mutationMutex.runExclusive(async () => {
      if (!state.ok) return currentWallpaperEngineDirectory();
      const saved = await saveSettings(withWallpaperEngineDirectory(state.value, nextDirectory));
      if (!saved.ok) return saved;
      onWallpaperEngineDirectoryChanged?.();
      return { ok: true, value: { wallpaperEngineDirectory: nextDirectory } };
    });

  const persistPatchLibraryDirectory = async (
    nextDirectory: string,
  ): Promise<ApiResult<{ readonly patchLibraryDirectory: string }>> =>
    mutationMutex.runExclusive(async () => {
      if (!state.ok) return currentPatchLibraryDirectory();
      const currentDirectory =
        state.value.patchLibraryDirectory === null
          ? defaultLibraryRoot
          : state.value.patchLibraryDirectory;
      const changed = pathKey(currentDirectory) !== pathKey(nextDirectory);
      const blocked = await guardInstallationInUse(changed, "PATCH_LIBRARY_IN_USE");
      if (blocked !== null) return blocked;
      const saved = await saveSettings(withPatchLibraryDirectory(state.value, nextDirectory));
      if (!saved.ok) return saved;
      if (changed) await onPatchLibraryChanged?.(nextDirectory);
      return { ok: true, value: { patchLibraryDirectory: nextDirectory } };
    });

  const resolveGameDirectory = async (value: string): Promise<string | null> => {
    const resolved = await resolveExistingDirectory(value);
    return resolved === null ? null : parseGameRoot(resolved);
  };

  const resolvePatchLibraryDirectory = async (value: string): Promise<string | null> => {
    const resolved = await resolveExistingDirectory(value);
    return resolved === null ? null : parseLibraryRoot(resolved);
  };

  const currentPatchTools = (): ApiResult<{ readonly patchTools: PatchToolPaths }> =>
    state.ok
      ? { ok: true, value: { patchTools: state.value.patchTools } }
      : { ok: false, error: apiError(state.error.code) };

  const persistPatchTool = async (
    toolId: keyof PatchToolPaths,
    path: string | null,
  ): Promise<ApiResult<{ readonly patchTools: PatchToolPaths }>> =>
    mutationMutex.runExclusive(async () => {
      if (!state.ok) return currentPatchTools();
      const patchTools: PatchToolPaths = { ...state.value.patchTools, [toolId]: path };
      const saved = await saveSettings(withPatchTools(state.value, patchTools));
      return saved.ok ? { ok: true, value: { patchTools } } : saved;
    });

  /** 只接受确实存在的 exe 文件；空串表示清除。 */
  const resolveToolExecutable = async (value: string): Promise<string | null> => {
    if (value.length === 0) return null;
    try {
      const resolved = await realpath(value);
      const metadata = await stat(resolved);
      return metadata.isFile() && win32.extname(resolved).toLocaleLowerCase() === ".exe"
        ? resolved
        : null;
    } catch {
      return null;
    }
  };

  ipcMain.removeHandler(IPC_CHANNELS.getGameDirectory);
  ipcMain.handle(IPC_CHANNELS.getGameDirectory, async () => currentGameDirectory());

  ipcMain.removeHandler(IPC_CHANNELS.setGameDirectory);
  ipcMain.handle(IPC_CHANNELS.setGameDirectory, async (_event, input: unknown) => {
    const parsed = SetGameDirectoryRequestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: apiError("INVALID_INPUT") };
    const nextDirectory = await resolveGameDirectory(parsed.data.gameDirectory);
    if (nextDirectory === null) return { ok: false, error: apiError("INVALID_INPUT") };
    if (!(await assertGameRootHasSubdirectories(nextDirectory))) {
      return { ok: false, error: apiError("GAME_ROOT_MISSING") };
    }
    return persistGameDirectory(nextDirectory);
  });

  ipcMain.removeHandler(IPC_CHANNELS.selectGameDirectory);
  ipcMain.handle(IPC_CHANNELS.selectGameDirectory, async () => {
    const selection = await dialog.showOpenDialog(window, { properties: ["openDirectory"] });
    if (selection.canceled) return currentGameDirectory();
    const selected = selection.filePaths[0];
    if (selected === undefined) return { ok: false, error: apiError("INVALID_INPUT") };
    const nextDirectory = await resolveGameDirectory(selected);
    if (nextDirectory === null) return { ok: false, error: apiError("INVALID_INPUT") };
    if (!(await assertGameRootHasSubdirectories(nextDirectory))) {
      return { ok: false, error: apiError("GAME_ROOT_MISSING") };
    }
    return persistGameDirectory(nextDirectory);
  });

  ipcMain.removeHandler(IPC_CHANNELS.getWallpaperEngineDirectory);
  ipcMain.handle(IPC_CHANNELS.getWallpaperEngineDirectory, async () =>
    currentWallpaperEngineDirectory(),
  );

  ipcMain.removeHandler(IPC_CHANNELS.selectWallpaperEngineDirectory);
  ipcMain.handle(IPC_CHANNELS.selectWallpaperEngineDirectory, async () => {
    const selection = await dialog.showOpenDialog(window, { properties: ["openDirectory"] });
    if (selection.canceled) return currentWallpaperEngineDirectory();
    const selected = selection.filePaths[0];
    if (selected === undefined) return { ok: false, error: apiError("INVALID_INPUT") };
    const resolved = await resolveExistingDirectory(selected);
    return resolved === null
      ? { ok: false, error: apiError("WALLPAPER_ENGINE_DIRECTORY_INVALID") }
      : persistWallpaperEngineDirectory(resolved);
  });

  ipcMain.removeHandler(IPC_CHANNELS.setWallpaperEngineDirectory);
  ipcMain.handle(IPC_CHANNELS.setWallpaperEngineDirectory, async (_event, input: unknown) => {
    const parsed = SetWallpaperEngineDirectoryRequestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: apiError("INVALID_INPUT") };
    const requested = parsed.data.wallpaperEngineDirectory.trim();
    if (requested.length === 0) return persistWallpaperEngineDirectory(null);
    const resolved = await resolveExistingDirectory(requested);
    return resolved === null
      ? { ok: false, error: apiError("WALLPAPER_ENGINE_DIRECTORY_INVALID") }
      : persistWallpaperEngineDirectory(resolved);
  });

  ipcMain.removeHandler(IPC_CHANNELS.getPatchLibraryDirectory);
  ipcMain.handle(IPC_CHANNELS.getPatchLibraryDirectory, async () => currentPatchLibraryDirectory());

  ipcMain.removeHandler(IPC_CHANNELS.setPatchLibraryDirectory);
  ipcMain.handle(IPC_CHANNELS.setPatchLibraryDirectory, async (_event, input: unknown) => {
    const parsed = SetPatchLibraryDirectoryRequestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: apiError("PATCH_LIBRARY_INVALID") };
    const requested = parsed.data.patchLibraryDirectory.trim();
    if (requested.length === 0) return persistPatchLibraryDirectory("");
    const nextDirectory = await resolvePatchLibraryDirectory(requested);
    return nextDirectory === null
      ? { ok: false, error: apiError("PATCH_LIBRARY_INVALID") }
      : persistPatchLibraryDirectory(nextDirectory);
  });

  ipcMain.removeHandler(IPC_CHANNELS.selectPatchLibraryDirectory);
  ipcMain.handle(IPC_CHANNELS.selectPatchLibraryDirectory, async () => {
    const selection = await dialog.showOpenDialog(window, { properties: ["openDirectory"] });
    if (selection.canceled) return currentPatchLibraryDirectory();
    const selected = selection.filePaths[0];
    if (selected === undefined) {
      return { ok: false, error: apiError("PATCH_LIBRARY_INVALID") };
    }
    const nextDirectory = await resolvePatchLibraryDirectory(selected);
    return nextDirectory === null
      ? { ok: false, error: apiError("PATCH_LIBRARY_INVALID") }
      : persistPatchLibraryDirectory(nextDirectory);
  });

  ipcMain.removeHandler(IPC_CHANNELS.getPatchTools);
  ipcMain.handle(IPC_CHANNELS.getPatchTools, async () => currentPatchTools());

  ipcMain.removeHandler(IPC_CHANNELS.setPatchTool);
  ipcMain.handle(IPC_CHANNELS.setPatchTool, async (_event, input: unknown) => {
    const parsed = SetPatchToolRequestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: apiError("INVALID_INPUT") };
    const requested = parsed.data.path.trim();
    const executable = await resolveToolExecutable(requested);
    if (requested.length > 0 && executable === null) {
      return { ok: false, error: apiError("PATCH_TOOL_INVALID") };
    }
    return persistPatchTool(parsed.data.toolId, executable);
  });

  ipcMain.removeHandler(IPC_CHANNELS.selectPatchTool);
  ipcMain.handle(IPC_CHANNELS.selectPatchTool, async (_event, input: unknown) => {
    const parsed = SelectPatchToolRequestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: apiError("INVALID_INPUT") };
    const selection = await dialog.showOpenDialog(window, {
      filters: [{ name: "可执行文件", extensions: ["exe"] }],
      properties: ["openFile"],
    });
    if (selection.canceled) return currentPatchTools();
    const selected = selection.filePaths[0];
    if (selected === undefined) return { ok: false, error: apiError("INVALID_INPUT") };
    const executable = await resolveToolExecutable(selected);
    return executable === null
      ? { ok: false, error: apiError("PATCH_TOOL_INVALID") }
      : persistPatchTool(parsed.data.toolId, executable);
  });

  return {
    getDirectorySnapshot: () => ({
      gameDirectory: currentGameDirectory(),
      patchLibraryDirectory: currentPatchLibraryDirectory(),
      wallpaperEngineDirectory: currentWallpaperEngineDirectory(),
      patchTools: currentPatchTools(),
    }),
    getSettings: () => state,
    async updateSettings(next) {
      return saveSettings(next);
    },
    getInstallService: () => {
      if (!state.ok) return { ok: false, error: apiError(state.error.code) };
      if (state.value.gameDirectory === null) {
        return { ok: false, error: apiError("GAME_DIRECTORY_REQUIRED") };
      }
      return {
        ok: true,
        value: createInstallService({
          ...paths,
          gameRoot: parseGameRoot(state.value.gameDirectory),
          groups,
        }),
      };
    },
  };
}
