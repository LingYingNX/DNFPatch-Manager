import { stat } from "node:fs/promises";
import { type IpcMainInvokeEvent, ipcMain, nativeImage } from "electron";
import { resolveLibraryPath } from "../../core/paths/library-path";
import {
  type ApiResult,
  IPC_CHANNELS,
  StartPatchDragRequestSchema,
} from "../../shared/ipc-contracts";
import { isLibraryPatchPath } from "../../shared/library-patch-extensions";
import type { LibraryRoot } from "../app-paths";
import { apiError } from "./api-result";

/** 32x32 蓝色 PNG：`webContents.startDrag` 的拖动图标必须是非空 NativeImage，否则拖拽直接失败。 */
const DRAG_ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR4nO3OIQEAAAgDMHoSgeiEgBg3E/OrntukEhAQEBAQEBAQEBAQEBAQSAcenDTAl78xezcAAAAASUVORK5CYII=";

let cachedDragIcon: ReturnType<typeof nativeImage.createFromDataURL> | null = null;

function dragIcon(): ReturnType<typeof nativeImage.createFromDataURL> {
  cachedDragIcon ??= nativeImage.createFromDataURL(DRAG_ICON_DATA_URL);
  return cachedDragIcon;
}

/**
 * 卡片拖出到桌面/QQ 等外部程序：校验补丁都在库内后交给系统原生文件拖拽（复制语义）。
 * 内部 drop 事件在 startDrag 返回后才到达渲染进程，调用方须等本 IPC 结束再清理拖拽状态。
 */
export function registerPatchDragIpc({ libraryRoot }: { readonly libraryRoot: LibraryRoot }): void {
  ipcMain.removeHandler(IPC_CHANNELS.startPatchDrag);
  ipcMain.handle(
    IPC_CHANNELS.startPatchDrag,
    async (
      event: IpcMainInvokeEvent,
      input: unknown,
    ): Promise<ApiResult<{ readonly started: true }>> => {
      const parsed = StartPatchDragRequestSchema.safeParse(input);
      if (!parsed.success) return { ok: false, error: apiError("INVALID_INPUT") };
      const files: string[] = [];
      for (const relativePath of parsed.data.relativePaths) {
        if (!isLibraryPatchPath(relativePath)) {
          return { ok: false, error: apiError("INVALID_INPUT") };
        }
        const source = resolveLibraryPath(libraryRoot, relativePath);
        if (!source.ok) return { ok: false, error: apiError("INVALID_INPUT") };
        try {
          if (!(await stat(source.value)).isFile()) {
            return { ok: false, error: apiError("TARGET_MISSING") };
          }
        } catch {
          return { ok: false, error: apiError("TARGET_MISSING") };
        }
        files.push(source.value);
      }
      const [first] = files;
      if (first === undefined) return { ok: false, error: apiError("INVALID_INPUT") };
      try {
        event.sender.startDrag({ file: first, files, icon: dragIcon() });
      } catch {
        return { ok: false, error: apiError("START_DRAG_FAILED") };
      }
      return { ok: true, value: { started: true } };
    },
  );
}
