import { type FSWatcher, watch } from "node:fs";
import type { LibraryScanError } from "../../core/library/scanner";
import { pathKey } from "../../shared/path-key";
import type { Result } from "../../shared/result";

const CACHE_TTL_MS = 5_000;

type ScanResult<T> = Result<T, LibraryScanError>;

type CacheEntry = {
  readonly createdAt: number;
  readonly result: Promise<ScanResult<unknown>>;
  readonly scope?: ScanCacheScope;
};

export type ScanCacheScope =
  | { readonly kind: "category"; readonly relativePath: string }
  | { readonly kind: "group" };

export type ScanCache = {
  readonly getOrLoad: <T>(
    key: string,
    load: () => Promise<ScanResult<T>>,
    scope?: ScanCacheScope,
  ) => Promise<ScanResult<T>>;
  readonly invalidate: () => void;
  readonly dispose: () => void;
};

export function scanCacheScopeAffected(
  scope: ScanCacheScope | undefined,
  changedFilename: string | null | undefined,
): boolean {
  if (scope === undefined || scope.kind === "group") return true;
  if (changedFilename === null || changedFilename === undefined || changedFilename === "") {
    return true;
  }
  const categoryKey = pathKey(scope.relativePath);
  if (categoryKey === "") return true;
  const changed = pathKey(changedFilename);
  return changed === categoryKey || changed.startsWith(`${categoryKey}\\`);
}

/**
 * 短时缓存扫描结果：目录变化由 watch 立即失效，watch 不可用时最多陈旧 5 秒。
 * 装饰用的安装状态/预览状态不缓存，仍在每次 scan 时读取最新值。
 */
export function createScanCache(libraryRoot: string): ScanCache {
  const entries = new Map<string, CacheEntry>();
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(libraryRoot, { recursive: true }, (_eventType, filename) => {
      if (filename === null || filename === undefined || filename === "") {
        entries.clear();
        return;
      }
      for (const [key, entry] of entries) {
        if (scanCacheScopeAffected(entry.scope, filename.toString())) entries.delete(key);
      }
    });
    watcher.on("error", () => {
      watcher?.close();
      watcher = null;
    });
  } catch {
    watcher = null;
  }

  return {
    getOrLoad<T>(key: string, load: () => Promise<ScanResult<T>>, scope?: ScanCacheScope) {
      const existing = entries.get(key);
      if (existing !== undefined && Date.now() - existing.createdAt < CACHE_TTL_MS) {
        return existing.result as Promise<ScanResult<T>>;
      }
      const result = load();
      entries.set(key, {
        createdAt: Date.now(),
        result,
        ...(scope === undefined ? {} : { scope }),
      });
      void result
        .then((value) => {
          if (!value.ok && entries.get(key)?.result === result) entries.delete(key);
        })
        .catch(() => {
          if (entries.get(key)?.result === result) entries.delete(key);
        });
      return result;
    },
    invalidate() {
      entries.clear();
    },
    dispose() {
      watcher?.close();
      watcher = null;
    },
  };
}
