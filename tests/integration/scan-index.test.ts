import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveAppPaths } from "../../src/main/app-paths";
import { createScanIndex, directoryTreeFingerprint } from "../../src/main/library/scan-index";
import type { CategorySnapshot } from "../../src/shared/library-dto";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

async function createFixture() {
  const projectRoot = await mkdtemp(join(tmpdir(), "dnf-scan-index-"));
  temporaryDirectories.push(projectRoot);
  const paths = resolveAppPaths({ mode: "development", projectRoot });
  await mkdir(join(paths.libraryRoot, "分类A"), { recursive: true });
  await writeFile(join(paths.libraryRoot, "分类A", "a.npk"), "a");
  return {
    file: join(paths.dataRoot, "scan-index-tree.json"),
    paths,
  };
}

const snapshot: CategorySnapshot = {
  childCategories: [],
  groups: [],
  patchCount: 0,
  patches: [],
  relativePath: "",
};
const state = { groupsKey: "[]", savedOrdersKey: "{}" };

describe("persistent scan index", () => {
  it("persists a snapshot and rejects state or directory changes", async () => {
    const { file, paths } = await createFixture();
    const index = createScanIndex({ file, libraryRoot: paths.libraryRoot });
    expect(await index.load(state)).toBeNull();

    await index.save(snapshot, state);
    expect(await index.load(state)).toEqual(snapshot);
    expect(await index.load({ ...state, groupsKey: "[1]" })).toBeNull();

    await writeFile(join(paths.libraryRoot, "分类A", "b.npk"), "b");
    expect(await index.load(state)).toBeNull();
  });

  it("changes the directory tree fingerprint when entries change", async () => {
    const { paths } = await createFixture();
    const before = await directoryTreeFingerprint(paths.libraryRoot);
    expect(before).toMatch(/^[a-f0-9]{64}$/u);

    await mkdir(join(paths.libraryRoot, "分类B"));
    expect(await directoryTreeFingerprint(paths.libraryRoot)).not.toBe(before);
  });
});
