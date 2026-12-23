import { type BrowserWindow, dialog, ipcMain } from "electron";
import type { AsyncMutex } from "../../core/concurrency/async-mutex";
import {
  type AppSettings,
  resetWallpaperControls,
  type WallpaperState,
} from "../../core/state/schemas";
import {
  isEmbeddableWallpaperProject,
  type WallpaperEngineProject,
  wallpaperProtocolUrl,
} from "../../core/wallpapers/wallpaper-engine";
import type { WallpaperEngineCatalog } from "../../core/wallpapers/wallpaper-engine-catalog";
import type { WallpaperService } from "../../core/wallpapers/wallpaper-service";
import {
  type ActiveDynamicWallpaperDto,
  type DynamicWallpaperDto,
  type DynamicWallpaperListDto,
  SetDynamicWallpaperRequestSchema,
  UpdateAppearanceRequestSchema,
  WallpaperImportRequestSchema,
  WallpaperSlotRequestSchema,
} from "../../shared/appearance-contracts";
import { type ApiResult, IPC_CHANNELS } from "../../shared/ipc-contracts";
import { apiError, toApiResult } from "./api-result";
import type { AppSettingsBinding } from "./directory-settings-ipc";
import { createValidatedHandler } from "./validated-handler";

type Dependencies = {
  readonly binding: AppSettingsBinding;
  readonly mutationMutex: AsyncMutex;
  readonly wallpaper: WallpaperService;
  readonly wallpaperEngine: WallpaperEngineCatalog;
  readonly window: BrowserWindow;
};

type WallpaperDto = Pick<WallpaperState, "slots" | "activeSlot"> & {
  readonly dynamic: ActiveDynamicWallpaperDto | null;
};
type AppearanceResult = {
  readonly appearance: AppSettings["appearance"];
  readonly wallpaper: WallpaperDto;
};

function previewUrl(project: WallpaperEngineProject): string | null {
  return project.previewRelativePath === null
    ? null
    : wallpaperProtocolUrl(project.id, project.previewRelativePath);
}

function dynamicDto(project: WallpaperEngineProject | undefined): ActiveDynamicWallpaperDto | null {
  if (project === undefined || !isEmbeddableWallpaperProject(project)) return null;
  const entryRelativePath = project.entryRelativePath;
  if (entryRelativePath === null) return null;
  return {
    id: project.id,
    title: project.title,
    type: project.type === "web" ? "web" : "video",
    previewUrl: previewUrl(project),
    playbackUrl: wallpaperProtocolUrl(project.id, entryRelativePath),
  };
}

function listItemDto(project: WallpaperEngineProject): DynamicWallpaperDto {
  return {
    id: project.id,
    title: project.title,
    type: project.type,
    embeddable: project.embeddable,
    previewUrl: previewUrl(project),
  };
}

async function state(
  binding: AppSettingsBinding,
  wallpaperState: Awaited<ReturnType<WallpaperService["read"]>>,
  wallpaperEngine: WallpaperEngineCatalog,
): Promise<ApiResult<AppearanceResult>> {
  const settings = binding.getSettings();
  if (!settings.ok) return { ok: false, error: apiError(settings.error.code) };
  if (!wallpaperState.ok) return { ok: false, error: apiError(wallpaperState.error.code) };
  const dynamicId = wallpaperState.value.dynamicId;
  const dynamicProject =
    dynamicId === null
      ? undefined
      : (await wallpaperEngine.ensureLoaded()).projects.find((project) => project.id === dynamicId);
  return {
    ok: true,
    value: {
      appearance: settings.value.appearance,
      wallpaper: {
        slots: wallpaperState.value.slots,
        activeSlot: wallpaperState.value.activeSlot,
        dynamic: dynamicDto(dynamicProject),
      },
    },
  };
}

export async function readAppearanceState(
  binding: AppSettingsBinding,
  wallpaper: WallpaperService,
  wallpaperEngine: WallpaperEngineCatalog,
): Promise<ApiResult<AppearanceResult>> {
  return state(binding, await wallpaper.read(), wallpaperEngine);
}

export function registerAppearanceIpc(deps: Dependencies): void {
  ipcMain.removeHandler(IPC_CHANNELS.getAppearance);
  ipcMain.handle(IPC_CHANNELS.getAppearance, async () =>
    readAppearanceState(deps.binding, deps.wallpaper, deps.wallpaperEngine),
  );

  ipcMain.removeHandler(IPC_CHANNELS.updateAppearance);
  const update = createValidatedHandler(
    UpdateAppearanceRequestSchema,
    async (appearance): Promise<ApiResult<{ appearance: AppSettings["appearance"] }>> =>
      deps.mutationMutex.runExclusive(async () => {
        const current = deps.binding.getSettings();
        if (!current.ok) return { ok: false, error: apiError(current.error.code) };
        const result = await deps.binding.updateSettings({ ...current.value, appearance });
        return result.ok ? { ok: true, value: { appearance } } : result;
      }),
  );
  ipcMain.handle(IPC_CHANNELS.updateAppearance, (_event, input: unknown) => update(input));

  const slotAction = (
    channel: string,
    action: (slot: 0 | 1 | 2 | 3 | 4) => Promise<ApiResult<AppearanceResult>>,
  ) => {
    ipcMain.removeHandler(channel);
    const handler = createValidatedHandler(WallpaperSlotRequestSchema, async ({ slot }) =>
      action(slot),
    );
    ipcMain.handle(channel, (_event, input: unknown) => handler(input));
  };
  slotAction(IPC_CHANNELS.activateWallpaper, async (slot) => {
    const result = await deps.mutationMutex.runExclusive(() => deps.wallpaper.activate(slot));
    return result.ok
      ? state(deps.binding, await deps.wallpaper.read(), deps.wallpaperEngine)
      : toApiResult(result);
  });
  slotAction(IPC_CHANNELS.deleteWallpaper, async (slot) => {
    const result = await deps.mutationMutex.runExclusive(() => deps.wallpaper.delete(slot));
    return result.ok
      ? state(deps.binding, await deps.wallpaper.read(), deps.wallpaperEngine)
      : toApiResult(result);
  });

  ipcMain.removeHandler(IPC_CHANNELS.listDynamicWallpapers);
  ipcMain.handle(
    IPC_CHANNELS.listDynamicWallpapers,
    async (): Promise<ApiResult<DynamicWallpaperListDto>> => {
      const snapshot = await deps.wallpaperEngine.scan();
      return {
        ok: true,
        value: {
          installed: snapshot.projects.length > 0,
          configured: snapshot.configured,
          items: snapshot.projects.filter(isEmbeddableWallpaperProject).map(listItemDto),
        },
      };
    },
  );

  ipcMain.removeHandler(IPC_CHANNELS.setDynamicWallpaper);
  const setDynamic = createValidatedHandler(
    SetDynamicWallpaperRequestSchema,
    async ({ id }): Promise<ApiResult<AppearanceResult>> =>
      deps.mutationMutex.runExclusive(async () => {
        if (id !== null) {
          let snapshot = await deps.wallpaperEngine.ensureLoaded();
          let project = snapshot.projects.find((candidate) => candidate.id === id);
          if (project === undefined) {
            snapshot = await deps.wallpaperEngine.scan();
            project = snapshot.projects.find((candidate) => candidate.id === id);
          }
          if (project === undefined) {
            return { ok: false, error: apiError("WALLPAPER_ENGINE_ITEM_MISSING") };
          }
          if (!isEmbeddableWallpaperProject(project)) {
            return { ok: false, error: apiError("WALLPAPER_ENGINE_NOT_EMBEDDABLE") };
          }
        }
        const result = await deps.wallpaper.setDynamic(id);
        if (!result.ok) return toApiResult(result);
        return state(deps.binding, await deps.wallpaper.read(), deps.wallpaperEngine);
      }),
  );
  ipcMain.handle(IPC_CHANNELS.setDynamicWallpaper, (_event, input: unknown) => setDynamic(input));

  ipcMain.removeHandler(IPC_CHANNELS.importWallpaper);
  const importWallpaper = createValidatedHandler(WallpaperImportRequestSchema, async ({ slot }) => {
    const selection = await dialog.showOpenDialog(deps.window, {
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"] }],
    });
    if (selection.canceled)
      return state(deps.binding, await deps.wallpaper.read(), deps.wallpaperEngine);
    const sourcePath = selection.filePaths[0];
    if (sourcePath === undefined) return { ok: false, error: apiError("INVALID_INPUT") };
    const result = await deps.mutationMutex.runExclusive(async (): Promise<ApiResult<null>> => {
      const current = deps.binding.getSettings();
      if (!current.ok) return { ok: false, error: apiError(current.error.code) };
      const updated = await deps.binding.updateSettings({
        ...current.value,
        appearance: resetWallpaperControls(current.value.appearance),
      });
      if (!updated.ok) return { ok: false, error: updated.error };

      const imported = await deps.wallpaper.importAndActivate({ slot, sourcePath });
      if (imported.ok) return { ok: true, value: null };

      const restored = await deps.binding.updateSettings(current.value);
      return restored.ok
        ? { ok: false, error: apiError(imported.error.code) }
        : { ok: false, error: apiError("ROLLBACK_FAILED") };
    });
    return result.ok
      ? state(deps.binding, await deps.wallpaper.read(), deps.wallpaperEngine)
      : result;
  });
  ipcMain.handle(IPC_CHANNELS.importWallpaper, (_event, input: unknown) => importWallpaper(input));
}
