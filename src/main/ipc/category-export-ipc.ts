import { type BrowserWindow, dialog, ipcMain } from "electron";
import { exportCategoryPatches } from "../../core/library/category-export";
import {
  type ApiResult,
  ExportCategoryRequestSchema,
  IPC_CHANNELS,
} from "../../shared/ipc-contracts";
import type { LibraryRoot } from "../app-paths";
import { apiError, toApiResult } from "./api-result";
import { createValidatedHandler } from "./validated-handler";

type CategoryExportResult = {
  readonly canceled: boolean;
  readonly exportedCount: number;
  readonly folderName: string;
};

export function registerCategoryExportIpc({
  window,
  libraryRoot,
}: {
  readonly window: BrowserWindow;
  readonly libraryRoot: LibraryRoot;
}): void {
  ipcMain.removeHandler(IPC_CHANNELS.exportCategory);
  const handler = createValidatedHandler(
    ExportCategoryRequestSchema,
    async (request): Promise<ApiResult<CategoryExportResult>> => {
      const selection = await dialog.showOpenDialog(window, {
        title: "选择导出位置",
        properties: ["openDirectory", "createDirectory"],
      });
      if (selection.canceled) {
        return { ok: true, value: { canceled: true, exportedCount: 0, folderName: "" } };
      }
      const destination = selection.filePaths[0];
      if (destination === undefined) return { ok: false, error: apiError("INVALID_INPUT") };
      const result = await exportCategoryPatches({
        libraryRoot,
        relativePath: request.relativePath,
        destinationDirectory: destination,
      });
      return result.ok
        ? { ok: true, value: { canceled: false, ...result.value } }
        : toApiResult(result);
    },
  );
  ipcMain.handle(IPC_CHANNELS.exportCategory, (_event, input: unknown) => handler(input));
}
