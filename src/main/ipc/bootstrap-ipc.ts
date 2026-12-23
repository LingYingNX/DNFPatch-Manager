import { type BrowserWindow, ipcMain } from "electron";
import type { CategoryStyleService } from "../../core/library/category-style-service";
import type { PresetService } from "../../core/presets/preset-service";
import type { RecycleService } from "../../core/recycle/recycle-service";
import type { WallpaperEngineCatalog } from "../../core/wallpapers/wallpaper-engine-catalog";
import type { WallpaperService } from "../../core/wallpapers/wallpaper-service";
import type { BootstrapPayload } from "../../shared/bootstrap-contracts";
import type { ApiResult } from "../../shared/ipc-contracts";
import { IPC_CHANNELS } from "../../shared/ipc-contracts";
import type { RecoveryStateDto } from "../../shared/recovery-contracts";
import { toApiResult } from "./api-result";
import { readAppearanceState } from "./appearance-ipc";
import type { AppSettingsBinding } from "./directory-settings-ipc";

type BootstrapIpcOptions = {
  readonly binding: AppSettingsBinding;
  readonly categoryStyle: CategoryStyleService;
  readonly presetService: PresetService;
  readonly recycle: RecycleService;
  readonly recoveryState: RecoveryStateDto;
  readonly wallpaper: WallpaperService;
  readonly wallpaperEngine: WallpaperEngineCatalog;
  readonly window: BrowserWindow;
};

export function registerBootstrapIpc({
  binding,
  categoryStyle,
  presetService,
  recycle,
  recoveryState,
  wallpaper,
  wallpaperEngine,
  window,
}: BootstrapIpcOptions): void {
  ipcMain.removeHandler(IPC_CHANNELS.getBootstrap);
  ipcMain.handle(IPC_CHANNELS.getBootstrap, async (): Promise<ApiResult<BootstrapPayload>> => {
    const directories = binding.getDirectorySnapshot();
    const [categoryStyles, presets, recycleResult, appearance] = await Promise.all([
      categoryStyle.getAll(),
      presetService.list(),
      recycle.list(),
      readAppearanceState(binding, wallpaper, wallpaperEngine),
    ]);
    return {
      ok: true,
      value: {
        gameDirectory: directories.gameDirectory,
        patchLibraryDirectory: directories.patchLibraryDirectory,
        wallpaperEngineDirectory: directories.wallpaperEngineDirectory,
        patchTools: directories.patchTools,
        appearance,
        categoryStyles: toApiResult(categoryStyles),
        presets: presets.ok ? { ok: true, value: [...presets.value] } : toApiResult(presets),
        recycle: recycleResult.ok
          ? { ok: true, value: { items: [...recycleResult.value] } }
          : toApiResult(recycleResult),
        recovery: { ok: true, value: recoveryState },
        windowState: { ok: true, value: { isMaximized: window.isMaximized() } },
      },
    };
  });
}
