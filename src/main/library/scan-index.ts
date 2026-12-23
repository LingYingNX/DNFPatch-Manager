import { createHash } from "node:crypto";
import { readdir, rm, stat } from "node:fs/promises";
import { win32 } from "node:path";
import { z } from "zod";
import { mapWithConcurrency } from "../../core/concurrency/bounded-map";
import { isNotFoundError } from "../../core/filesystem/path-exists";
import { resolveLibraryPath } from "../../core/paths/library-path";
import { createAtomicJsonStore } from "../../core/state/atomic-json-store";
import { type CategorySnapshot, CategorySnapshotSchema } from "../../shared/library-dto";
import { pathKey } from "../../shared/path-key";
import type { LibraryRoot } from "../app-paths";

const IndexSchema = z.object({
  formatVersion: z.literal(1),
  groupsKey: z.string(),
  libraryRoot: z.string(),
  savedOrdersKey: z.string(),
  snapshot: CategorySnapshotSchema,
  treeFingerprint: z.string(),
});

export type ScanIndexState = {
  readonly groupsKey: string;
  readonly savedOrdersKey: string;
};

export type ScanIndex = {
  readonly fingerprint: () => Promise<string | null>;
  readonly load: (state: ScanIndexState) => Promise<CategorySnapshot | null>;
  readonly save: (
    snapshot: CategorySnapshot,
    state: ScanIndexState,
    fingerprint?: string,
  ) => Promise<void>;
};

/**
 * 目录树指纹包含目录 mtime、目录项名称以及普通文件的 mtime 与大小：
 * 新增/删除/改名和关闭期间的原地内容修改都会改变指纹；代价是必须 stat 子树内每个文件。
 */
async function directoryFingerprint(root: string): Promise<string | null> {
  try {
    const collected: {
      readonly relativePath: string;
      readonly mtimeMs: number;
      readonly names: string[];
      readonly files: string[];
    }[] = [];
    const visit = async (directory: string, relativePath: string): Promise<void> => {
      const directoryEntries = await readdir(directory, { withFileTypes: true });
      const names = directoryEntries.map((entry) => entry.name).sort();
      const files = (
        await mapWithConcurrency(
          directoryEntries.filter((entry) => entry.isFile()),
          FINGERPRINT_STAT_CONCURRENCY,
          async (entry) => {
            const fileMetadata = await stat(win32.join(directory, entry.name));
            return `${entry.name}\u0000${fileMetadata.mtimeMs}\u0000${fileMetadata.size}`;
          },
        )
      ).sort();
      const metadata = await stat(directory);
      collected.push({ files, mtimeMs: metadata.mtimeMs, names, relativePath });
      await Promise.all(
        directoryEntries
          .filter((candidate) => candidate.isDirectory())
          .map((entry) =>
            visit(win32.join(directory, entry.name), win32.join(relativePath, entry.name)),
          ),
      );
    };
    await visit(root, "");
    collected.sort((left, right) =>
      left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0,
    );
    const hash = createHash("sha256");
    for (const entry of collected) {
      hash.update(
        `${entry.relativePath}\u0000${entry.mtimeMs}\u0000${entry.names.join("\u0000")}\u0000${entry.files.join("\u0001")}\n`,
      );
    }
    return hash.digest("hex");
  } catch {
    return null;
  }
}

const FINGERPRINT_STAT_CONCURRENCY = 16;

export async function directoryTreeFingerprint(root: LibraryRoot): Promise<string | null> {
  return directoryFingerprint(root);
}

const SCOPED_INDEX_FILE = /^([0-9a-f]{64})-(?:flat|tree)\.json$/u;

function scopedIndexHash(relativePath: string): string {
  return createHash("sha256").update(pathKey(relativePath)).digest("hex");
}

async function collectCategoryRelativePaths(root: string): Promise<readonly string[]> {
  const collected: string[] = [];
  const visit = async (directory: string, relativePath: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const childRelativePath = win32.join(relativePath, entry.name);
          collected.push(childRelativePath);
          await visit(win32.join(directory, entry.name), childRelativePath);
        }),
    );
  };
  await visit(root, "");
  return collected;
}

/**
 * 删除 data/scan-index 下不属于当前分类集合的 scoped 索引文件。
 * 索引是纯缓存：判断或删除失败时跳过，不影响补丁库正确性。
 */
export async function pruneStaleScanIndexes(options: {
  readonly dataRoot: string;
  readonly libraryRoot: LibraryRoot;
}): Promise<void> {
  const indexDirectory = win32.join(options.dataRoot, "scan-index");
  let names: string[];
  try {
    names = await readdir(indexDirectory);
  } catch (error) {
    if (isNotFoundError(error)) return;
    throw error;
  }
  if (names.length === 0) return;

  let categoryPaths: readonly string[];
  try {
    categoryPaths = await collectCategoryRelativePaths(options.libraryRoot);
  } catch {
    return;
  }
  const activeHashes = new Set(categoryPaths.map((relativePath) => scopedIndexHash(relativePath)));
  const staleNames = names.filter((name) => {
    const match = SCOPED_INDEX_FILE.exec(name);
    const hash = match?.[1];
    return hash !== undefined && !activeHashes.has(hash);
  });
  await mapWithConcurrency(staleNames, 4, (name) =>
    rm(win32.join(indexDirectory, name), { force: true }),
  );
}

export function createScanIndex(options: {
  readonly file: string;
  readonly libraryRoot: LibraryRoot;
  readonly relativePath?: string;
}): ScanIndex {
  const store = createAtomicJsonStore(options.file, IndexSchema);
  const scopeRelativePath = options.relativePath ?? "";
  const currentFingerprint = async (): Promise<string | null> => {
    if (scopeRelativePath === "") return directoryFingerprint(options.libraryRoot);
    const resolved = resolveLibraryPath(options.libraryRoot, scopeRelativePath);
    return resolved.ok ? directoryFingerprint(resolved.value) : null;
  };

  return {
    fingerprint: currentFingerprint,
    async load(state) {
      const stored = await store.read();
      if (!stored.ok) return null;
      if (
        stored.value.libraryRoot !== options.libraryRoot ||
        stored.value.savedOrdersKey !== state.savedOrdersKey ||
        stored.value.groupsKey !== state.groupsKey
      ) {
        return null;
      }
      const fingerprint = await currentFingerprint();
      return fingerprint === stored.value.treeFingerprint ? stored.value.snapshot : null;
    },
    async save(snapshot, state, knownFingerprint) {
      const fingerprint = knownFingerprint ?? (await currentFingerprint());
      if (fingerprint === null) return;
      await store.write({
        formatVersion: 1,
        groupsKey: state.groupsKey,
        libraryRoot: options.libraryRoot,
        savedOrdersKey: state.savedOrdersKey,
        snapshot,
        treeFingerprint: fingerprint,
      });
    },
  };
}

export type ScanIndexOf = (relativePath: string) => {
  readonly flat: ScanIndex;
  readonly tree: ScanIndex;
};

export function createScanIndexProvider(options: {
  readonly dataRoot: string;
  readonly libraryRoot: LibraryRoot;
}): ScanIndexOf {
  const rootIndexes = {
    flat: createScanIndex({
      file: win32.join(options.dataRoot, "scan-index-flat.json"),
      libraryRoot: options.libraryRoot,
    }),
    tree: createScanIndex({
      file: win32.join(options.dataRoot, "scan-index-tree.json"),
      libraryRoot: options.libraryRoot,
    }),
  };
  const scoped = new Map<string, { readonly flat: ScanIndex; readonly tree: ScanIndex }>();
  return (relativePath) => {
    if (relativePath === "") return rootIndexes;
    const key = pathKey(relativePath);
    const existing = scoped.get(key);
    if (existing !== undefined) return existing;
    const hash = scopedIndexHash(relativePath);
    const directory = win32.join(options.dataRoot, "scan-index");
    const created = {
      flat: createScanIndex({
        file: win32.join(directory, `${hash}-flat.json`),
        libraryRoot: options.libraryRoot,
        relativePath,
      }),
      tree: createScanIndex({
        file: win32.join(directory, `${hash}-tree.json`),
        libraryRoot: options.libraryRoot,
        relativePath,
      }),
    };
    scoped.set(key, created);
    return created;
  };
}
