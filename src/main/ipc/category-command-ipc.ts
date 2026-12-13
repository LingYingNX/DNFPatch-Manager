import { readdir } from "node:fs/promises";
import { win32 } from "node:path";
import { ipcMain } from "electron";
import type { z } from "zod";
import type { AsyncMutex } from "../../core/concurrency/async-mutex";
import { createCategoryCommands } from "../../core/library/category-commands";
import type { CategoryOrderService } from "../../core/library/category-order-service";
import type { CategoryStyleService } from "../../core/library/category-style-service";
import { readGroupMarker } from "../../core/library/group-marker";
import { resolveLibraryPath } from "../../core/paths/library-path";
import { parentRelativePath } from "../../core/paths/relative-path";
import {
  type ApiResult,
  CreateCategoryRequestSchema,
  DeleteCategoryRequestSchema,
  IPC_CHANNELS,
  RenameCategoryRequestSchema,
} from "../../shared/ipc-contracts";
import type { AppPaths } from "../app-paths";
import { toApiResult } from "./api-result";
import { createValidatedHandler } from "./validated-handler";

type CategoryCommandIpcOptions = {
  readonly deleteCategory?: (
    request: z.infer<typeof DeleteCategoryRequestSchema>,
  ) => Promise<ApiResult<{ readonly relativePath: string }>>;
  readonly renameCategory?: (
    request: z.infer<typeof RenameCategoryRequestSchema>,
  ) => Promise<ApiResult<{ readonly relativePath: string }>>;
  readonly paths: AppPaths;
  readonly categoryOrder?: CategoryOrderService;
  readonly categoryStyle?: CategoryStyleService;
  readonly mutationMutex?: AsyncMutex;
};

async function listChildCategories(
  paths: AppPaths,
  parentRelativePath: string,
): Promise<readonly string[] | null> {
  const parent = resolveLibraryPath(paths.libraryRoot, parentRelativePath);
  if (!parent.ok) return null;
  try {
    const entries = await readdir(parent.value, { withFileTypes: true });
    const children: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if ((await readGroupMarker(win32.join(parent.value, entry.name))) !== null) continue;
      children.push(win32.join(parentRelativePath, entry.name));
    }
    return children;
  } catch {
    return null;
  }
}

// 分类顺序默认按名称排序；改名或新增后名称变了，位置就会跟着变。因此在改动之前，
// 先把同级目录按当前显示顺序固化成显式记录，改动后顺序才锁得住。
// 这里只列当前层目录并沿用已保存顺序，不再为一次改名/新建递归扫描整棵子树。
export async function pinCurrentSiblingOrder(
  paths: AppPaths,
  categoryOrder: CategoryOrderService | undefined,
  parentRelativePath: string,
): Promise<void> {
  if (categoryOrder === undefined) return;
  const allOrders = await categoryOrder.getAll();
  if (!allOrders.ok) return;
  const children = await listChildCategories(paths, parentRelativePath);
  if (children === null || children.length === 0) return;
  const savedOrder = allOrders.value[parentRelativePath] ?? [];
  const positions = new Map(savedOrder.map((path, index) => [path, index]));
  const siblings = [...children].sort((left, right) => {
    const leftPosition = positions.get(left);
    const rightPosition = positions.get(right);
    if (leftPosition !== undefined && rightPosition !== undefined) {
      return leftPosition - rightPosition;
    }
    if (leftPosition !== undefined) return -1;
    if (rightPosition !== undefined) return 1;
    return left.localeCompare(right, "zh-CN");
  });
  const current = await categoryOrder.get(parentRelativePath);
  if (current.ok && siblings.every((path) => current.value.includes(path))) return;
  await categoryOrder.set(parentRelativePath, siblings);
}

export function registerCategoryCommandIpc({
  deleteCategory,
  renameCategory,
  paths,
  categoryOrder,
  categoryStyle,
  mutationMutex,
}: CategoryCommandIpcOptions): void {
  const commands = createCategoryCommands(paths.libraryRoot);

  ipcMain.removeHandler(IPC_CHANNELS.createCategory);
  const create = createValidatedHandler(CreateCategoryRequestSchema, async (request) => {
    const run = async () => {
      // 先固化既有同级顺序，新目录才会追加在末尾，而不是按名称插进中间。
      await pinCurrentSiblingOrder(paths, categoryOrder, request.parentRelativePath);
      const result = await commands.create(request);
      if (!result.ok) return toApiResult(result);
      if (categoryOrder !== undefined) {
        const current = await categoryOrder.get(request.parentRelativePath);
        if (current.ok && !current.value.includes(result.value.relativePath)) {
          const orderResult = await categoryOrder.set(request.parentRelativePath, [
            ...current.value,
            result.value.relativePath,
          ]);
          if (!orderResult.ok) return toApiResult(orderResult);
        }
      }
      return toApiResult(result);
    };
    return mutationMutex === undefined ? run() : mutationMutex.runExclusive(run);
  });
  ipcMain.handle(IPC_CHANNELS.createCategory, (_event, input: unknown) => create(input));

  ipcMain.removeHandler(IPC_CHANNELS.renameCategory);
  const rename = createValidatedHandler(RenameCategoryRequestSchema, async (request) => {
    if (renameCategory !== undefined) return renameCategory(request);
    await pinCurrentSiblingOrder(paths, categoryOrder, parentRelativePath(request.relativePath));
    const result = await commands.rename(request);
    if (!result.ok) return toApiResult(result);
    // 顺序与样式都以相对路径为键，改名后必须同步迁移，否则该分类会退回按名称排序。
    if (categoryOrder !== undefined) {
      const orderResult = await categoryOrder.relocate(
        request.relativePath,
        result.value.relativePath,
      );
      if (!orderResult.ok) return toApiResult(orderResult);
    }
    if (categoryStyle !== undefined) {
      const styleResult = await categoryStyle.relocate(
        request.relativePath,
        result.value.relativePath,
      );
      if (!styleResult.ok) return toApiResult(styleResult);
    }
    return toApiResult(result);
  });
  ipcMain.handle(IPC_CHANNELS.renameCategory, (_event, input: unknown) => rename(input));

  ipcMain.removeHandler(IPC_CHANNELS.deleteCategory);
  const remove = createValidatedHandler(
    DeleteCategoryRequestSchema,
    deleteCategory ??
      (async (request) => {
        const result = await commands.remove(request);
        if (result.ok && categoryStyle !== undefined) {
          const styleResult = await categoryStyle.remove(request.relativePath);
          if (!styleResult.ok) return toApiResult(styleResult);
        }
        return toApiResult(result);
      }),
  );
  ipcMain.handle(IPC_CHANNELS.deleteCategory, (_event, input: unknown) => remove(input));
}
