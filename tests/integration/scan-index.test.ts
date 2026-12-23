import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveAppPaths } from "../../src/main/app-paths";
import {
  createScanIndex,
  createScanIndexProvider,
  directoryTreeFingerprint,
} from "../../src/main/library/scan-index";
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

  it("persists a category-scoped index without invalidating it on sibling changes", async () => {
    const { file, paths } = await createFixture();
    await mkdir(join(paths.libraryRoot, "分类B"), { recursive: true });
    await writeFile(join(paths.libraryRoot, "分类B", "b.npk"), "b");
    const index = createScanIndex({
      file: file.replace("tree", "category-a"),
      libraryRoot: paths.libraryRoot,
      relativePath: "分类A",
    });
    const categorySnapshot: CategorySnapshot = { ...snapshot, relativePath: "分类A" };
    await index.save(categorySnapshot, state);
    expect(await index.load(state)).toEqual(categorySnapshot);

    await writeFile(join(paths.libraryRoot, "分类B", "c.npk"), "c");
    expect(await index.load(state)).toEqual(categorySnapshot);

    await writeFile(join(paths.libraryRoot, "分类A", "c.npk"), "c");
    expect(await index.load(state)).toBeNull();
  });

  it("reuses the provider index for the same category and separates other scopes", async () => {
    const { paths } = await createFixture();
    const provider = createScanIndexProvider({
      dataRoot: paths.dataRoot,
      libraryRoot: paths.libraryRoot,
    });
    const root = provider("");
    const category = provider("分类A");
    expect(provider("分类A")).toBe(category);
    expect(category.flat).not.toBe(root.flat);
    expect(category.tree).not.toBe(root.tree);
  });
});
