import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveAppPaths } from "../../src/main/app-paths";
import {
  createScanIndex,
  createScanIndexProvider,
  directoryTreeFingerprint,
  pruneStaleScanIndexes,
} from "../../src/main/library/scan-index";
import type { CategorySnapshot } from "../../src/shared/library-dto";
import { pathKey } from "../../src/shared/path-key";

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

  it("invalidates the index when a file is modified in place while the directory is unchanged", async () => {
    const { file, paths } = await createFixture();
    const index = createScanIndex({ file, libraryRoot: paths.libraryRoot });
    await index.save(snapshot, state);
    expect(await index.load(state)).toEqual(snapshot);
    const before = await directoryTreeFingerprint(paths.libraryRoot);
    const target = join(paths.libraryRoot, "分类A", "a.npk");
    await writeFile(target, "changed-content");
    const bumped = new Date(Date.now() + 5_000);
    await utimes(target, bumped, bumped);

    expect(await directoryTreeFingerprint(paths.libraryRoot)).not.toBe(before);
    expect(await index.load(state)).toBeNull();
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

  it("prunes stale scoped indexes while keeping active and unrelated files", async () => {
    const { paths } = await createFixture();
    await mkdir(join(paths.libraryRoot, "分类A", "子分类"), { recursive: true });
    await mkdir(join(paths.libraryRoot, "分类B"), { recursive: true });
    const provider = createScanIndexProvider({
      dataRoot: paths.dataRoot,
      libraryRoot: paths.libraryRoot,
    });
    await provider("分类A").flat.save({ ...snapshot, relativePath: "分类A" }, state);
    await provider("分类A\\子分类").tree.save(
      { ...snapshot, relativePath: "分类A\\子分类" },
      state,
    );
    await provider("分类B").tree.save({ ...snapshot, relativePath: "分类B" }, state);
    const indexDirectory = join(paths.dataRoot, "scan-index");
    await writeFile(join(indexDirectory, "unrelated.txt"), "keep");
    await rm(join(paths.libraryRoot, "分类B"), { recursive: true, force: true });

    await pruneStaleScanIndexes({
      dataRoot: paths.dataRoot,
      libraryRoot: paths.libraryRoot,
    });

    const hashOf = (relativePath: string) =>
      createHash("sha256").update(pathKey(relativePath)).digest("hex");
    expect((await readdir(indexDirectory)).sort()).toEqual(
      [
        `${hashOf("分类A")}-flat.json`,
        `${hashOf("分类A\\子分类")}-tree.json`,
        "unrelated.txt",
      ].sort(),
    );
  });

  it("keeps scoped indexes when the category set cannot be determined", async () => {
    const { paths } = await createFixture();
    const provider = createScanIndexProvider({
      dataRoot: paths.dataRoot,
      libraryRoot: paths.libraryRoot,
    });
    await provider("分类A").tree.save({ ...snapshot, relativePath: "分类A" }, state);
    await rm(paths.libraryRoot, { recursive: true, force: true });

    await pruneStaleScanIndexes({
      dataRoot: paths.dataRoot,
      libraryRoot: paths.libraryRoot,
    });

    expect(await readdir(join(paths.dataRoot, "scan-index"))).toHaveLength(1);
  });

  it("treats a missing scan-index directory as already clean", async () => {
    const { paths } = await createFixture();
    await expect(
      pruneStaleScanIndexes({
        dataRoot: paths.dataRoot,
        libraryRoot: paths.libraryRoot,
      }),
    ).resolves.toBeUndefined();
  });
});
