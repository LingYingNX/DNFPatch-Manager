import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { exportCategoryPatches } from "../../src/core/library/category-export";
import { parseLibraryRoot } from "../../src/main/app-paths";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

async function createWorkspace(): Promise<{
  readonly libraryRoot: ReturnType<typeof parseLibraryRoot>;
  readonly destination: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "dnf-category-export-"));
  temporaryDirectories.push(root);
  const libraryRoot = parseLibraryRoot(join(root, "library"));
  const destination = join(root, "destination");
  await Promise.all([
    mkdir(libraryRoot, { recursive: true }),
    mkdir(destination, { recursive: true }),
  ]);
  return { libraryRoot, destination };
}

describe("category export", () => {
  it("copies the folder and nested patches while keeping originals in place", async () => {
    const { libraryRoot, destination } = await createWorkspace();
    await mkdir(join(libraryRoot, "分类A", "子分类"), { recursive: true });
    await Promise.all([
      writeFile(join(libraryRoot, "分类A", "coat.npk"), "coat"),
      writeFile(join(libraryRoot, "分类A", "子分类", "bgm.bk2"), "bgm"),
      writeFile(join(libraryRoot, "分类A", "子分类", "notes.txt"), "notes"),
      writeFile(join(libraryRoot, "分类A", "coat.png"), "preview"),
    ]);

    const result = await exportCategoryPatches({
      libraryRoot,
      relativePath: "分类A",
      destinationDirectory: destination,
    });

    expect(result).toEqual({ ok: true, value: { exportedCount: 2, folderName: "分类A" } });
    await expect(readFile(join(destination, "分类A", "coat.npk"), "utf8")).resolves.toBe("coat");
    await expect(readFile(join(destination, "分类A", "子分类", "bgm.bk2"), "utf8")).resolves.toBe(
      "bgm",
    );
    // 原位置文件保持不变。
    await expect(readFile(join(libraryRoot, "分类A", "coat.npk"), "utf8")).resolves.toBe("coat");
    await expect(readFile(join(libraryRoot, "分类A", "子分类", "bgm.bk2"), "utf8")).resolves.toBe(
      "bgm",
    );
    // 非补丁文件不导出。
    await expect(access(join(destination, "分类A", "子分类", "notes.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(access(join(destination, "分类A", "coat.png"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects an existing same-named folder at the destination", async () => {
    const { libraryRoot, destination } = await createWorkspace();
    await mkdir(join(libraryRoot, "分类A"), { recursive: true });
    await writeFile(join(libraryRoot, "分类A", "coat.npk"), "coat");
    await mkdir(join(destination, "分类A"), { recursive: true });

    const result = await exportCategoryPatches({
      libraryRoot,
      relativePath: "分类A",
      destinationDirectory: destination,
    });

    expect(result).toEqual({
      ok: false,
      error: { code: "CATEGORY_EXPORT_TARGET_EXISTS" },
    });
  });

  it("rejects exporting into the source folder itself", async () => {
    const { libraryRoot } = await createWorkspace();
    await mkdir(join(libraryRoot, "分类A", "子分类"), { recursive: true });
    await writeFile(join(libraryRoot, "分类A", "coat.npk"), "coat");

    const result = await exportCategoryPatches({
      libraryRoot,
      relativePath: "分类A",
      destinationDirectory: join(libraryRoot, "分类A", "子分类"),
    });
    expect(result).toEqual({ ok: false, error: { code: "INVALID_TARGET_DIRECTORY" } });

    await expect(
      exportCategoryPatches({
        libraryRoot,
        relativePath: "分类A",
        destinationDirectory: libraryRoot,
      }),
    ).resolves.toEqual({ ok: false, error: { code: "INVALID_TARGET_DIRECTORY" } });
  });

  it("rejects a non-directory destination and a path outside the library", async () => {
    const { libraryRoot, destination } = await createWorkspace();
    await writeFile(join(libraryRoot, "分类A.npk"), "not a folder");
    const destinationFile = join(destination, "file.txt");
    await writeFile(destinationFile, "x");

    await expect(
      exportCategoryPatches({
        libraryRoot,
        relativePath: "分类A.npk",
        destinationDirectory: destination,
      }),
    ).resolves.toEqual({ ok: false, error: { code: "CATEGORY_TYPE_MISMATCH" } });
    await expect(
      exportCategoryPatches({
        libraryRoot,
        relativePath: "../outside",
        destinationDirectory: destination,
      }),
    ).resolves.toEqual({ ok: false, error: { code: "CATEGORY_TYPE_MISMATCH" } });
    await mkdir(join(libraryRoot, "分类B"), { recursive: true });
    await expect(
      exportCategoryPatches({
        libraryRoot,
        relativePath: "分类B",
        destinationDirectory: destinationFile,
      }),
    ).resolves.toEqual({ ok: false, error: { code: "INVALID_TARGET_DIRECTORY" } });
  });
});
