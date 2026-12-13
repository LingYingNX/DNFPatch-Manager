import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCategoryRelocationService } from "../../src/core/application/category-relocation-service";
import { createManagedImageAssets } from "../../src/core/assets/managed-image-assets";
import { createVirtualGroupService } from "../../src/core/groups/group-service";
import { createInstallService } from "../../src/core/install/install-service";
import { createCategoryCommands } from "../../src/core/library/category-commands";
import { createCategoryOrderService } from "../../src/core/library/category-order-service";
import { createCategoryStyleService } from "../../src/core/library/category-style-service";
import { scanCategory } from "../../src/core/library/scanner";
import { createPresetService } from "../../src/core/presets/preset-service";
import { createPresetStateStore } from "../../src/core/presets/preset-state";
import { createPreviewService } from "../../src/core/previews/preview-service";
import { createPreviewStateStore } from "../../src/core/previews/preview-state";
import { parseGameRoot, resolveAppPaths } from "../../src/main/app-paths";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("category relocation service", () => {
  it("moves groups, presets and installation records with a renamed category", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "dnf-category-relocation-"));
    temporaryDirectories.push(projectRoot);
    const paths = resolveAppPaths({ mode: "development", projectRoot });
    const gameRootPath = join(projectRoot, "game");
    await Promise.all([
      mkdir(join(paths.libraryRoot, "A"), { recursive: true }),
      mkdir(join(gameRootPath, "ImagePacks2"), { recursive: true }),
      mkdir(join(gameRootPath, "SoundPacks"), { recursive: true }),
      mkdir(join(gameRootPath, "video"), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(paths.libraryRoot, "A", "a.npk"), "a"),
      writeFile(join(paths.libraryRoot, "A", "b.npk"), "b"),
    ]);

    const groups = createVirtualGroupService({
      dataRoot: paths.dataRoot,
      libraryRoot: paths.libraryRoot,
      createId: () => "0552babf-49b5-4390-96a7-1846a0c1e9f8",
    });
    const created = await groups.create({
      categoryRelativePath: "A",
      memberRelativePaths: ["A\\a.npk", "A\\b.npk"],
      name: "套装",
    });
    if (!created.ok) throw new Error("Expected group creation to succeed");

    const presets = createPresetService({
      libraryRoot: paths.libraryRoot,
      store: createPresetStateStore(join(paths.dataRoot, "presets.json")),
      getInstallService: () => ({ ok: false, error: { code: "GAME_DIRECTORY_REQUIRED" } }),
    });
    await presets.create({
      name: "常用",
      items: [{ kind: "patch", relativePath: "A\\a.npk" }],
    });

    const install = createInstallService({
      dataRoot: paths.dataRoot,
      libraryRoot: paths.libraryRoot,
      gameRoot: parseGameRoot(gameRootPath),
    });
    const enabled = await install.enable({ kind: "patch", relativePath: "A\\a.npk" });
    if (!enabled.ok) throw new Error("Expected install to succeed");

    const previews = createPreviewService({
      assets: createManagedImageAssets({
        assetsRoot: join(paths.dataRoot, "previews"),
        kind: "preview",
      }),
      store: createPreviewStateStore(join(paths.dataRoot, "previews.json")),
    });
    const service = createCategoryRelocationService({
      commands: createCategoryCommands(paths.libraryRoot),
      groups,
      previews,
      presets,
      categoryOrder: createCategoryOrderService(join(paths.dataRoot, "category-order.json")),
      categoryStyle: createCategoryStyleService(join(paths.dataRoot, "category-style.json")),
      getInstallService: () => ({ ok: true, value: install }),
    });

    const renamed = await service.rename({ relativePath: "A", name: "B" });

    expect(renamed).toEqual({ ok: true, value: { relativePath: "B" } });
    await expect(readFile(join(paths.libraryRoot, "B", "a.npk"), "utf8")).resolves.toBe("a");
    await expect(groups.get(created.value.id)).resolves.toMatchObject({
      ok: true,
      value: {
        categoryRelativePath: "B",
        memberRelativePaths: ["B\\a.npk", "B\\b.npk"],
      },
    });
    expect(JSON.parse(await readFile(join(paths.dataRoot, "presets.json"), "utf8"))).toMatchObject({
      presets: [{ items: [{ relativePath: "B\\a.npk" }] }],
    });
    expect(
      JSON.parse(await readFile(join(paths.dataRoot, "installation-state.json"), "utf8")),
    ).toMatchObject({
      records: [
        {
          sourceRelativePath: "B\\a.npk",
          targetPath: join(gameRootPath, "ImagePacks2", "a.npk"),
        },
      ],
    });
    const snapshot = await scanCategory(paths.libraryRoot, "B", { groups });
    expect(snapshot.ok ? snapshot.value.groups.map((group) => group.id) : snapshot).toEqual([
      created.value.id,
    ]);

    await mkdir(join(paths.libraryRoot, "C"), { recursive: true });
    const moved = await service.move({
      sourceRelativePath: "B",
      sourceParentRelativePath: "",
      targetParentRelativePath: "C",
      targetIndex: 0,
      sourceParentChildRelativePaths: [],
      targetParentChildRelativePaths: ["C\\B"],
    });
    expect(moved).toEqual({ ok: true, value: { relativePath: "C\\B" } });
    await expect(groups.get(created.value.id)).resolves.toMatchObject({
      ok: true,
      value: {
        categoryRelativePath: "C\\B",
        memberRelativePaths: ["C\\B\\a.npk", "C\\B\\b.npk"],
      },
    });
    expect(JSON.parse(await readFile(join(paths.dataRoot, "presets.json"), "utf8"))).toMatchObject({
      presets: [{ items: [{ relativePath: "C\\B\\a.npk" }] }],
    });
  });
});
