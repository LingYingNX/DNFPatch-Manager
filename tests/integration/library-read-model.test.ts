import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createManagedImageAssets } from "../../src/core/assets/managed-image-assets";
import { createVirtualGroupService } from "../../src/core/groups/group-service";
import { createInstallationStateStore } from "../../src/core/install/installation-state";
import { createCategoryOrderService } from "../../src/core/library/category-order-service";
import type { LibraryScanError } from "../../src/core/library/scanner";
import { createPreviewService } from "../../src/core/previews/preview-service";
import { createPreviewStateStore } from "../../src/core/previews/preview-state";
import { resolveAppPaths } from "../../src/main/app-paths";
import { createLibraryReadModel } from "../../src/main/library/library-read-model";
import { createScanCache, type ScanCache } from "../../src/main/library/scan-cache";
import type { Result } from "../../src/shared/result";

const temporaryDirectories: string[] = [];
const scanCaches: ScanCache[] = [];
const groupId = "0552babf-49b5-4390-96a7-1846a0c1e9f8";

afterEach(async () => {
  for (const cache of scanCaches.splice(0)) cache.dispose();
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

type FixtureOptions = {
  readonly cacheFactory?: (libraryRoot: string) => ScanCache;
  readonly corruptInstallation?: boolean;
  readonly readOnly?: boolean;
};

async function createFixture({
  cacheFactory,
  corruptInstallation = false,
  readOnly = false,
}: FixtureOptions = {}) {
  const projectRoot = await mkdtemp(join(tmpdir(), "dnf-library-read-model-"));
  temporaryDirectories.push(projectRoot);
  const paths = resolveAppPaths({ mode: "development", projectRoot });
  await Promise.all([
    mkdir(paths.libraryRoot, { recursive: true }),
    mkdir(paths.dataRoot, { recursive: true }),
  ]);
  await mkdir(join(paths.libraryRoot, "分类A", "folder.bk2"), { recursive: true });
  await Promise.all([
    writeFile(join(paths.libraryRoot, "分类A", "a.npk"), "a"),
    writeFile(join(paths.libraryRoot, "分类A", "b.npk"), "b"),
    writeFile(join(paths.libraryRoot, "分类A", "c.bk2"), "c"),
    writeFile(join(paths.libraryRoot, "分类A", "nested.bk2"), "nested"),
    writeFile(join(paths.libraryRoot, "root.bk2"), "root"),
  ]);
  await writeFile(
    join(paths.dataRoot, "groups.json"),
    JSON.stringify({
      formatVersion: 1,
      groups: [
        {
          id: groupId,
          name: "套装",
          categoryRelativePath: "分类A",
          memberRelativePaths: [
            "分类A\\a.npk",
            "分类A\\b.npk",
            "分类A\\c.bk2",
            "分类A\\missing.npk",
            "分类A\\folder.bk2",
          ],
          createdAt: "2026-12-15T00:00:00.000Z",
        },
      ],
    }),
  );
  await writeFile(
    join(paths.dataRoot, "installation-state.json"),
    corruptInstallation
      ? "{broken"
      : JSON.stringify({
          formatVersion: 1,
          records: ["分类A\\a.npk", "分类A\\b.npk", "分类A\\c.bk2"].map(
            (sourceRelativePath, index) => ({
              sourceRelativePath,
              sourceHash: "a".repeat(64),
              targetPath: `E:\\dnf\\${index}.npk`,
              targetHash: "a".repeat(64),
              enabledAt: "2026-12-15T00:00:00.000Z",
              transactionId:
                index === 0
                  ? "a2021aa5-e024-4106-a0a3-f0874d4c9ec9"
                  : index === 1
                    ? "bbfa906c-b853-4424-b053-11b21e364f4b"
                    : "0552babf-49b5-4390-96a7-1846a0c1e9f8",
            }),
          ),
        }),
  );

  const scanCache = cacheFactory?.(paths.libraryRoot) ?? createScanCache(paths.libraryRoot);
  scanCaches.push(scanCache);
  const scheduled: string[][] = [];
  const previewAssets = createManagedImageAssets({
    assetsRoot: join(paths.dataRoot, "previews"),
    kind: "preview",
  });
  const readModel = createLibraryReadModel({
    categoryOrder: createCategoryOrderService(join(paths.dataRoot, "category-order.json")),
    groups: createVirtualGroupService({
      dataRoot: paths.dataRoot,
      libraryRoot: paths.libraryRoot,
    }),
    installationStore: createInstallationStateStore(
      join(paths.dataRoot, "installation-state.json"),
    ),
    libraryRoot: paths.libraryRoot,
    previewAssets,
    previews: createPreviewService({
      assets: previewAssets,
      store: createPreviewStateStore(join(paths.dataRoot, "previews.json")),
    }),
    readOnly,
    scanCache,
    videoPreviewScheduler: {
      schedule: (relativePaths) => scheduled.push([...relativePaths]),
    },
  });
  return { paths, readModel, scheduled };
}

describe("library read model", () => {
  it("decorates a category view and schedules only root-level missing BK2 previews", async () => {
    const { readModel, scheduled } = await createFixture();

    const result = await readModel.scanCategoryView({
      includeDescendants: true,
      relativePath: "",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.patches.map((patch) => patch.name)).toEqual(
      expect.arrayContaining(["root.bk2", "nested.bk2"]),
    );
    expect(result.value.patches.some((patch) => patch.name === "a.npk")).toBe(false);
    expect(result.value.groups).toEqual([
      expect.objectContaining({
        enabled: true,
        id: groupId,
        patchCount: 3,
      }),
    ]);
    expect(scheduled).toEqual([["root.bk2"]]);
  });

  it("returns a decorated group view without scheduling extra preview work", async () => {
    const { readModel, scheduled } = await createFixture();

    const result = await readModel.scanGroupView(groupId);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.group).toMatchObject({
      enabled: true,
      id: groupId,
      patchCount: 3,
    });
    expect(result.value.patches.map((patch) => patch.name).sort()).toEqual([
      "a.npk",
      "b.npk",
      "c.bk2",
    ]);
    expect(scheduled).toEqual([]);
  });

  it("reuses a cached group scan and invalidates it when group state changes", async () => {
    let loads = 0;
    const entries = new Map<string, Promise<Result<unknown, LibraryScanError>>>();
    const { paths, readModel } = await createFixture({
      cacheFactory: () => {
        const cache: ScanCache = {
          getOrLoad: <T>(key: string, load: () => Promise<Result<T, LibraryScanError>>) => {
            const existing = entries.get(key);
            if (existing !== undefined) return existing as Promise<Result<T, LibraryScanError>>;
            const result = load();
            loads += 1;
            entries.set(key, result);
            return result;
          },
          invalidate: () => entries.clear(),
          dispose: () => entries.clear(),
        };
        return cache;
      },
    });

    await readModel.scanGroupView(groupId);
    await readModel.scanGroupView(groupId);
    expect(loads).toBe(1);

    const groupsFile = join(paths.dataRoot, "groups.json");
    const state = JSON.parse(await readFile(groupsFile, "utf8"));
    state.groups[0].name = "改名后的组";
    await writeFile(groupsFile, JSON.stringify(state));

    const refreshed = await readModel.scanGroupView(groupId);
    expect(loads).toBe(2);
    expect(refreshed.ok ? refreshed.value.group.name : refreshed).toBe("改名后的组");
  });

  it("uses empty installation state only in read-only recovery", async () => {
    const writable = await createFixture({ corruptInstallation: true });
    const failed = await writable.readModel.scanCategoryView({
      includeDescendants: false,
      relativePath: "",
    });
    expect(failed).toMatchObject({ ok: false, error: { code: "STATE_CORRUPTED" } });

    const readOnly = await createFixture({ corruptInstallation: true, readOnly: true });
    const recovered = await readOnly.readModel.scanCategoryView({
      includeDescendants: false,
      relativePath: "",
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.value.patches.every((patch) => !patch.enabled)).toBe(true);

    const recoveredGroup = await readOnly.readModel.scanGroupView(groupId);
    expect(recoveredGroup.ok).toBe(true);
    if (!recoveredGroup.ok) return;
    expect(recoveredGroup.value.group.enabled).toBe(false);
    expect(recoveredGroup.value.patches.every((patch) => !patch.enabled)).toBe(true);
  });
});
