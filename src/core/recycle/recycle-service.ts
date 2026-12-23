import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { win32 } from "node:path";
import type { DataRoot, LibraryRoot } from "../../main/app-paths";
import { pathKey } from "../../shared/path-key";
import { err, ok, type Result } from "../../shared/result";
import { mapWithConcurrency } from "../concurrency/bounded-map";
import {
  executeFileTransaction,
  type FileTransactionError,
  type FileTransactionStep,
} from "../filesystem/file-transaction";
import { isNotFoundError, pathExists } from "../filesystem/path-exists";
import type { VirtualGroupService, VirtualGroupServiceError } from "../groups/group-service";
import { findMatchingMediaPreviews } from "../library/library-preview";
import { type LibraryPathError, resolveLibraryPath } from "../paths/library-path";
import type { PreviewService, PreviewServiceError } from "../previews/preview-service";
import type { StateStoreError } from "../state/atomic-json-store";
import { emptyRecycleManifest, type RecycleEntry, type RecycleManifest } from "../state/schemas";
import { prepareRecycleItems, type RecycleItemsPlan, resolveRecyclePath } from "./recycle-items";
import {
  createRecycleManifestStore,
  readRecycleManifest,
  restoreRecycleManifest,
  writeRecycleManifest,
} from "./recycle-manifest";

const DELETE_CONCURRENCY = 4;

export type RecycleBatchContext = {
  readonly createId: () => string;
  readonly libraryRoot: LibraryRoot;
  readonly manifestFile: string;
  readonly now: () => Date;
  readonly recycleRoot: string;
  readonly store: ReturnType<typeof createRecycleManifestStore>;
  readonly groups?: VirtualGroupService | undefined;
  readonly previews?: PreviewService | undefined;
};

type RecycleServiceOptions = {
  readonly libraryRoot: LibraryRoot;
  readonly dataRoot: DataRoot;
  readonly createId?: () => string;
  readonly now?: () => Date;
  readonly groups?: VirtualGroupService;
  readonly previews?: PreviewService;
  readonly executeTransaction?: typeof executeFileTransaction;
};

export type RecycleItem =
  | {
      readonly kind: "patch";
      readonly relativePath: string;
    }
  | {
      readonly kind: "group";
      readonly groupId: string;
    };

export type RecycleServiceError =
  | LibraryPathError
  | VirtualGroupServiceError
  | FileTransactionError
  | StateStoreError
  | PreviewServiceError
  | { readonly code: "SOURCE_TYPE_MISMATCH"; readonly relativePath: string }
  | { readonly code: "RECYCLE_ITEM_NOT_FOUND"; readonly id: string }
  | { readonly code: "TARGET_CONFLICT"; readonly relativePath: string }
  | { readonly code: "CONFIRMATION_REQUIRED" }
  | { readonly code: "GROUP_SERVICE_REQUIRED" }
  | { readonly code: "RECYCLE_IO" };

export interface RecycleService {
  prepareRecycleMany(
    items: readonly RecycleItem[],
  ): Promise<Result<RecycleItemsPlan, RecycleServiceError>>;
  recycleMany(
    items: readonly RecycleItem[],
  ): Promise<Result<{ readonly entries: readonly RecycleEntry[] }, RecycleServiceError>>;
  list(): Promise<
    Result<readonly (RecycleEntry & { readonly size: number | null })[], StateStoreError>
  >;
  recycle(
    request:
      | {
          readonly kind: "patch";
          readonly relativePath: string;
        }
      | {
          readonly kind: "group";
          readonly groupId: string;
        },
  ): Promise<Result<{ readonly entry: RecycleEntry }, RecycleServiceError>>;
  restore(request: {
    readonly id: string;
  }): Promise<Result<{ readonly relativePath: string }, RecycleServiceError>>;
  deleteMany(request: {
    readonly ids: readonly string[];
  }): Promise<Result<{ readonly deletedIds: readonly string[] }, RecycleServiceError>>;
  empty(request: {
    readonly confirmed: boolean;
  }): Promise<Result<{ readonly removedCount: number }, RecycleServiceError>>;
}

export function createRecycleService(options: RecycleServiceOptions): RecycleService {
  const createId = options.createId ?? randomUUID;
  const now = options.now ?? (() => new Date());
  const manifestFile = win32.join(options.dataRoot, "recycle-bin.json");
  const recycleRoot = win32.join(options.dataRoot, "recycle-bin");
  const store = createRecycleManifestStore(manifestFile);
  const executeTransaction = options.executeTransaction ?? executeFileTransaction;
  const context: RecycleBatchContext = {
    createId,
    libraryRoot: options.libraryRoot,
    manifestFile,
    now,
    recycleRoot,
    store,
    groups: options.groups,
    previews: options.previews,
  };

  return {
    prepareRecycleMany: (items) => prepareRecycleItems(context, items),
    async recycleMany(items) {
      const planned = await prepareRecycleItems(context, items);
      if (!planned.ok) return planned;
      const transaction = await executeTransaction(planned.value.steps);
      if (!transaction.ok) return transaction;
      await planned.value.cleanup();
      return ok({ entries: planned.value.entries });
    },
    async list() {
      const snapshot = await readRecycleManifest(store);
      if (!snapshot.ok) return snapshot;
      const items = await Promise.all(
        snapshot.value.manifest.items.map(async (entry) => {
          const recycledPath = resolveRecyclePath(recycleRoot, entry.recycledRelativePath);
          if (recycledPath === null) return { ...entry, size: null };
          try {
            const metadata = await stat(recycledPath);
            return { ...entry, size: metadata.isFile() ? metadata.size : null };
          } catch (error) {
            if (isNotFoundError(error)) return { ...entry, size: null };
            throw error;
          }
        }),
      );
      return ok(items);
    },

    async recycle(request) {
      const result = await this.recycleMany([request]);
      if (!result.ok) return result;
      const entry = result.value.entries[0];
      return entry === undefined ? err({ code: "RECYCLE_IO" }) : ok({ entry });
    },

    async restore(request) {
      const snapshot = await readRecycleManifest(store);
      if (!snapshot.ok) {
        return snapshot;
      }
      const entry = snapshot.value.manifest.items.find((item) => item.id === request.id);
      if (entry === undefined) {
        return err({ code: "RECYCLE_ITEM_NOT_FOUND", id: request.id });
      }
      const target = resolveLibraryPath(options.libraryRoot, entry.originalRelativePath);
      if (!target.ok) {
        return target;
      }
      const recycledPath = resolveRecyclePath(recycleRoot, entry.recycledRelativePath);
      if (recycledPath === null) {
        return err({ code: "RECYCLE_IO" });
      }

      try {
        if (await pathExists(target.value)) {
          return err({ code: "TARGET_CONFLICT", relativePath: entry.originalRelativePath });
        }
        if (!(await pathExists(recycledPath))) {
          return err({ code: "RECYCLE_IO" });
        }
        await mkdir(win32.dirname(target.value), { recursive: true });
        const nextManifest: RecycleManifest = {
          ...snapshot.value.manifest,
          items: snapshot.value.manifest.items.filter((item) => item.id !== entry.id),
        };
        const previewPlan = options.previews
          ? await options.previews.prepareRestore(entry)
          : ok({ steps: [] });
        if (!previewPlan.ok) return previewPlan;
        const steps: FileTransactionStep[] = [
          {
            apply: () => rename(recycledPath, target.value),
            compensate: () => rename(target.value, recycledPath),
          },
          {
            apply: () => writeRecycleManifest(store, nextManifest),
            compensate: () => writeRecycleManifest(store, snapshot.value.manifest),
          },
          ...previewPlan.value.steps,
        ];
        const transaction = await executeFileTransaction(steps);
        if (!transaction.ok) {
          return transaction;
        }
        await rm(win32.dirname(recycledPath), { force: true, recursive: true });
        return ok({ relativePath: entry.originalRelativePath });
      } catch (error) {
        if (error instanceof Error) {
          return err({ code: "RECYCLE_IO" });
        }
        throw error;
      }
    },

    async deleteMany(request) {
      const ids = [...new Set(request.ids)];
      if (ids.length === 0) return err({ code: "RECYCLE_IO" });
      const snapshot = await readRecycleManifest(store);
      if (!snapshot.ok) {
        return snapshot;
      }
      const requestedIds = new Set(ids);
      const entries = snapshot.value.manifest.items.filter((item) => requestedIds.has(item.id));
      if (entries.length !== ids.length) {
        return err({ code: "RECYCLE_ITEM_NOT_FOUND", id: request.ids[0] ?? "" });
      }

      try {
        await mapWithConcurrency(entries, DELETE_CONCURRENCY, async (entry) => {
          const recycledPath = resolveRecyclePath(recycleRoot, entry.recycledRelativePath);
          // 文件已被手动清理或上次删除只完成了一半：按已删除处理并移出清单，
          // 否则条目会永远卡在回收站里。
          if (recycledPath !== null && (await pathExists(recycledPath))) {
            await rm(win32.dirname(recycledPath), { force: true, recursive: true });
          }
        });
        const deletedIds = entries.map((entry) => entry.id);
        const nextManifest: RecycleManifest = {
          ...snapshot.value.manifest,
          items: snapshot.value.manifest.items.filter((item) => !requestedIds.has(item.id)),
        };
        const previewPlan = options.previews
          ? await options.previews.prepareDeleteMany(entries)
          : ok({ steps: [], cleanup: async () => {} });
        if (!previewPlan.ok) return previewPlan;
        const steps: FileTransactionStep[] = [
          {
            apply: () => writeRecycleManifest(store, nextManifest),
            compensate: () => writeRecycleManifest(store, snapshot.value.manifest),
          },
          ...previewPlan.value.steps,
        ];
        const transaction = await executeFileTransaction(steps);
        if (!transaction.ok) {
          return transaction;
        }
        await previewPlan.value.cleanup();
        const previewRemovals = new Map<string, string>();
        for (const entry of entries) {
          if (entry.kind !== "patch") continue;
          const directory = win32.dirname(entry.originalRelativePath);
          const baseName = win32.basename(
            entry.originalRelativePath,
            win32.extname(entry.originalRelativePath),
          );
          const key = `${pathKey(directory)}\u0000${baseName.toLocaleLowerCase()}`;
          if (!previewRemovals.has(key)) {
            previewRemovals.set(key, entry.originalRelativePath);
          }
        }
        await mapWithConcurrency(
          [...previewRemovals.values()],
          DELETE_CONCURRENCY,
          (relativePath) => removeMatchingLibraryPreview(options.libraryRoot, relativePath),
        );
        return ok({ deletedIds });
      } catch (error) {
        if (error instanceof Error) {
          return err({ code: "RECYCLE_IO" });
        }
        throw error;
      }
    },

    async empty(request) {
      if (!request.confirmed) {
        return err({ code: "CONFIRMATION_REQUIRED" });
      }
      const stagingPrefix = `${win32.basename(recycleRoot)}.empty-`;
      const dataRoot = win32.dirname(recycleRoot);
      const staleEntries = await readdir(dataRoot, { withFileTypes: true }).catch(() => []);
      for (const entry of staleEntries) {
        if (!entry.isDirectory() || !entry.name.startsWith(stagingPrefix)) continue;
        try {
          await rm(win32.join(dataRoot, entry.name), { force: true, recursive: true });
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          console.error("Unable to remove stale recycle staging directory", error);
        }
      }
      const snapshot = await readRecycleManifest(store);
      if (!snapshot.ok) {
        return snapshot;
      }

      try {
        const previewPlan = options.previews
          ? await options.previews.prepareDeleteMany(snapshot.value.manifest.items)
          : ok({ steps: [], cleanup: async () => {} });
        if (!previewPlan.ok) return previewPlan;
        const stagingRoot = `${recycleRoot}.empty-${randomUUID()}`;
        const steps: FileTransactionStep[] = [...previewPlan.value.steps];
        if (await pathExists(recycleRoot)) {
          if (await pathExists(stagingRoot)) {
            return err({ code: "RECYCLE_IO" });
          }
          steps.push({
            apply: () => rename(recycleRoot, stagingRoot),
            compensate: () => rename(stagingRoot, recycleRoot),
          });
        }
        steps.push({
          apply: () => writeRecycleManifest(store, emptyRecycleManifest()),
          compensate: () => restoreRecycleManifest(store, manifestFile, snapshot.value),
        });
        const transaction = await executeFileTransaction(steps);
        if (!transaction.ok) {
          return transaction;
        }
        try {
          await previewPlan.value.cleanup();
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          console.error("Unable to clean up recycled preview assets", error);
        }
        try {
          await rm(stagingRoot, { force: true, recursive: true });
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          // 清单已经清空，不能把已完成的清空报成失败；残留的 staging 目录下次可人工清理。
          console.error("Unable to remove recycle staging directory", error);
        }
        for (const item of snapshot.value.manifest.items) {
          if (item.kind !== "patch") continue;
          try {
            await removeMatchingLibraryPreview(options.libraryRoot, item.originalRelativePath);
          } catch (error) {
            if (!(error instanceof Error)) throw error;
            console.error("Unable to remove library preview", error);
          }
        }
        return ok({ removedCount: snapshot.value.manifest.items.length });
      } catch (error) {
        if (error instanceof Error) {
          return err({ code: "RECYCLE_IO" });
        }
        throw error;
      }
    },
  };
}

async function removeMatchingLibraryPreview(
  libraryRoot: LibraryRoot,
  originalRelativePath: string,
): Promise<void> {
  const directoryRelativePath = win32.dirname(originalRelativePath);
  const directory = resolveLibraryPath(libraryRoot, directoryRelativePath);
  if (!directory.ok) return;
  const baseName = win32.basename(originalRelativePath, win32.extname(originalRelativePath));
  let names: string[];
  try {
    names = await readdir(directory.value);
  } catch (error) {
    if (isNotFoundError(error)) return;
    throw error;
  }
  // 同名媒体可能有多份：静态封面与 MP4 播放素材都要跟着补丁一起清掉，
  // 否则删除后 MP4 仍留在库里，并继续被 dnf-library 协议提供给已不存在的补丁。
  for (const mediaName of findMatchingMediaPreviews(names, baseName)) {
    await rm(win32.join(directory.value, mediaName), { force: true });
  }
}
