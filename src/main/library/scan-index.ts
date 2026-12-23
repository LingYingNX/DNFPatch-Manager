import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { win32 } from "node:path";
import { z } from "zod";
import { createAtomicJsonStore } from "../../core/state/atomic-json-store";
import { type CategorySnapshot, CategorySnapshotSchema } from "../../shared/library-dto";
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
 * 目录树指纹只包含目录 mtime 与目录项名称，不 stat 文件。
 * 新增/删除/改名会改变指纹；文件原地改内容不会（由运行时 watcher 和 5 秒扫描缓存兜底）。
 */
export async function directoryTreeFingerprint(root: LibraryRoot): Promise<string | null> {
  const hash = createHash("sha256");
  try {
    const visit = async (directory: string, relativePath: string): Promise<void> => {
      const entries = await readdir(directory, { withFileTypes: true });
      const names = entries.map((entry) => entry.name).sort();
      const metadata = await stat(directory);
      hash.update(`${relativePath}\u0000${metadata.mtimeMs}\u0000${names.join("\u0000")}\n`);
      for (const entry of entries.filter((candidate) => candidate.isDirectory())) {
        await visit(win32.join(directory, entry.name), win32.join(relativePath, entry.name));
      }
    };
    await visit(root, "");
    return hash.digest("hex");
  } catch {
    return null;
  }
}

export function createScanIndex(options: {
  readonly file: string;
  readonly libraryRoot: LibraryRoot;
}): ScanIndex {
  const store = createAtomicJsonStore(options.file, IndexSchema);

  return {
    fingerprint: () => directoryTreeFingerprint(options.libraryRoot),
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
      const fingerprint = await directoryTreeFingerprint(options.libraryRoot);
      return fingerprint === stored.value.treeFingerprint ? stored.value.snapshot : null;
    },
    async save(snapshot, state, knownFingerprint) {
      const fingerprint = knownFingerprint ?? (await directoryTreeFingerprint(options.libraryRoot));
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
