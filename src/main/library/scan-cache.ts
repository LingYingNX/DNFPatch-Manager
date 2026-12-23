import { type FSWatcher, watch } from "node:fs";
import type { LibraryScanError } from "../../core/library/scanner";
import type { Result } from "../../shared/result";

const CACHE_TTL_MS = 5_000;

type ScanResult<T> = Result<T, LibraryScanError>;

type CacheEntry = {
  readonly createdAt: number;
  readonly result: Promise<ScanResult<unknown>>;
};

export type ScanCache = {
  readonly getOrLoad: <T>(
    key: string,
    load: () => Promise<ScanResult<T>>,
  ) => Promise<ScanResult<T>>;
  readonly invalidate: () => void;
  readonly dispose: () => void;
};

/**
 * 短时缓存扫描结果：目录变化由 watch 立即失效，watch 不可用时最多陈旧 5 秒。
 * 装饰用的安装状态/预览状态不缓存，仍在每次 scan 时读取最新值。
 */
export function createScanCache(libraryRoot: string): ScanCache {
  const entries = new Map<string, CacheEntry>();
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(libraryRoot, { recursive: true }, () => entries.clear());
    watcher.on("error", () => {
      watcher?.close();
      watcher = null;
    });
  } catch {
    watcher = null;
  }

  return {
    getOrLoad<T>(key: string, load: () => Promise<ScanResult<T>>) {
      const existing = entries.get(key);
      if (existing !== undefined && Date.now() - existing.createdAt < CACHE_TTL_MS) {
        return existing.result as Promise<ScanResult<T>>;
      }
      const result = load();
      entries.set(key, { createdAt: Date.now(), result });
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
