import { ipcMain } from "electron";
import { createLibraryLifecycleService } from "../../core/application/library-lifecycle-service";
import type { AsyncMutex } from "../../core/concurrency/async-mutex";
import type { VirtualGroupService } from "../../core/groups/group-service";
import type { InstallService } from "../../core/install/install-service";
import { moveLibraryItem } from "../../core/library/move-library-item";
import { moveLibraryItems } from "../../core/library/move-library-items";
import type { PresetService } from "../../core/presets/preset-service";
import type { PreviewService } from "../../core/previews/preview-service";
import type { RecycleService } from "../../core/recycle/recycle-service";
import {
  type ApiResult,
  IPC_CHANNELS,
  MoveItemRequestSchema,
  MoveItemsRequestSchema,
} from "../../shared/ipc-contracts";
import type { AppPaths } from "../app-paths";
import { toApiResult } from "./api-result";
import { createValidatedHandler } from "./validated-handler";

type MoveIpcDependencies = {
  readonly getInstallService: () => ApiResult<InstallService>;
  readonly groups: VirtualGroupService;
  readonly paths: AppPaths;
  readonly previews: PreviewService;
  readonly presets: PresetService;
  readonly recycle: RecycleService;
  readonly mutationMutex: AsyncMutex;
};

export function registerMoveIpc({
  getInstallService,
  groups,
  mutationMutex,
  paths,
  previews,
  presets,
  recycle,
}: MoveIpcDependencies): void {
  ipcMain.removeHandler(IPC_CHANNELS.moveItem);
  const moveItem = createValidatedHandler(MoveItemRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => {
      const install = getInstallService();
      if (install.ok) {
        const lifecycle = createLibraryLifecycleService({
          groups,
          libraryRoot: paths.libraryRoot,
          install: install.value,
          previews,
          presets,
          recycle,
        });
        return toApiResult(await lifecycle.move(request));
      }
      if (install.error.code !== "GAME_DIRECTORY_REQUIRED") return install;
      return toApiResult(
        await moveLibraryItem({ ...request, libraryRoot: paths.libraryRoot }, { groups, presets }),
      );
    }),
  );
  ipcMain.handle(IPC_CHANNELS.moveItem, (_event, input: unknown) => moveItem(input));

  ipcMain.removeHandler(IPC_CHANNELS.moveItems);
  const moveItems = createValidatedHandler(MoveItemsRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => {
      const install = getInstallService();
      if (!install.ok) {
        if (install.error.code !== "GAME_DIRECTORY_REQUIRED") return install;
        return toApiResult(
          await moveLibraryItems(
            { ...request, libraryRoot: paths.libraryRoot },
            { groups, presets },
          ),
        );
      }
      const lifecycle = createLibraryLifecycleService({
        groups,
        libraryRoot: paths.libraryRoot,
        install: install.value,
        previews,
        presets,
        recycle,
      });
      return toApiResult(await lifecycle.moveMany(request));
    }),
  );
  ipcMain.handle(IPC_CHANNELS.moveItems, (_event, input: unknown) => moveItems(input));
}
