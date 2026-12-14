import { ipcMain } from "electron";
import type { z } from "zod";
import type { AsyncMutex } from "../../core/concurrency/async-mutex";
import type { CategoryOrderService } from "../../core/library/category-order-service";
import { importPatches } from "../../core/library/import-patches";
import {
  type ApiResult,
  CategoryOrderRequestSchema,
  ImportDroppedPatchesRequestSchema,
  IPC_CHANNELS,
  MoveCategoryRequestSchema,
} from "../../shared/ipc-contracts";
import { isVideoPatchPath } from "../../shared/library-patch-extensions";
import type { AppPaths } from "../app-paths";
import { toApiResult } from "./api-result";
import { createValidatedHandler } from "./validated-handler";

type CategoryTransferDependencies = {
  readonly categoryOrder: CategoryOrderService;
  readonly paths: AppPaths;
  readonly mutationMutex?: AsyncMutex;
  readonly relocateCategory: (
    request: z.infer<typeof MoveCategoryRequestSchema>,
  ) => Promise<ApiResult<{ readonly relativePath: string }>>;
  /** 把 BK2 预览生成交给后台调度器：导入只负责复制，不等待转换。 */
  readonly enqueueVideoPreviews?: ((relativePaths: readonly string[]) => void) | undefined;
};

export function registerCategoryTransferIpc({
  categoryOrder,
  paths,
  mutationMutex,
  relocateCategory,
  enqueueVideoPreviews,
}: CategoryTransferDependencies): void {
  ipcMain.removeHandler(IPC_CHANNELS.importDroppedPatches);
  const importDropped = createValidatedHandler(
    ImportDroppedPatchesRequestSchema,
    async (request) => {
      const run = async () => {
        const result = await importPatches({
          libraryRoot: paths.libraryRoot,
          categoryRelativePath: request.categoryRelativePath,
          sourcePaths: request.sourcePaths,
        });
        if (!result.ok) return toApiResult(result);

        const videoRelativePaths = result.value.importedRelativePaths.filter((relativePath) =>
          isVideoPatchPath(relativePath),
        );
        if (videoRelativePaths.length > 0) {
          // 生成预览是尽力而为：交给后台串行调度，转换器缺失或失败都不影响导入结果。
          enqueueVideoPreviews?.(videoRelativePaths);
        }

        return {
          ok: true as const,
          value: {
            importedCount: result.value.importedRelativePaths.length,
            duplicateCount: result.value.duplicateRelativePaths.length,
          },
        };
      };
      return mutationMutex === undefined ? run() : mutationMutex.runExclusive(run);
    },
  );
  ipcMain.handle(IPC_CHANNELS.importDroppedPatches, (_event, input: unknown) =>
    importDropped(input),
  );

  ipcMain.removeHandler(IPC_CHANNELS.setCategoryOrder);
  const setOrder = createValidatedHandler(CategoryOrderRequestSchema, async (request) => {
    const run = async () => {
      const result = await categoryOrder.set(
        request.parentRelativePath,
        request.orderedChildRelativePaths,
      );
      return result.ok
        ? { ok: true as const, value: { orderedCount: request.orderedChildRelativePaths.length } }
        : toApiResult(result);
    };
    return mutationMutex === undefined ? run() : mutationMutex.runExclusive(run);
  });
  ipcMain.handle(IPC_CHANNELS.setCategoryOrder, (_event, input: unknown) => setOrder(input));

  ipcMain.removeHandler(IPC_CHANNELS.moveCategory);
  const moveCategoryHandler = createValidatedHandler(MoveCategoryRequestSchema, async (request) => {
    return mutationMutex === undefined
      ? relocateCategory(request)
      : mutationMutex.runExclusive(() => relocateCategory(request));
  });
  ipcMain.handle(IPC_CHANNELS.moveCategory, (_event, input: unknown) => moveCategoryHandler(input));
}
