import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { VirtualGroup } from "../../src/core/groups/group-state";
import { listLiveGroupMembers } from "../../src/core/groups/live-group-members";
import { resolveAppPaths } from "../../src/main/app-paths";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

function groupWithMembers(memberRelativePaths: readonly string[]): VirtualGroup {
  return {
    id: "0552babf-49b5-4390-96a7-1846a0c1e9f8",
    name: "自定义",
    categoryRelativePath: "88",
    memberRelativePaths: [...memberRelativePaths],
    createdAt: "2026-12-14T00:00:00.000Z",
  };
}

describe("live group members", () => {
  it("returns only members that are still regular patch files", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "dnf-live-group-members-"));
    temporaryDirectories.push(projectRoot);
    const { libraryRoot } = resolveAppPaths({ mode: "development", projectRoot });
    const category = join(libraryRoot, "88");
    await mkdir(category, { recursive: true });
    await Promise.all([
      writeFile(join(category, "a.npk"), "a"),
      writeFile(join(category, "b.bk2"), "b"),
      writeFile(join(category, "wrong.txt"), "wrong"),
      mkdir(join(category, "folder.npk")),
    ]);

    await expect(
      listLiveGroupMembers(
        libraryRoot,
        groupWithMembers([
          "88\\a.npk",
          "88\\missing.npk",
          "88\\folder.npk",
          "88\\wrong.txt",
          "88\\b.bk2",
        ]),
      ),
    ).resolves.toEqual({
      ok: true,
      value: [
        { relativePath: "88\\a.npk", sourcePath: join(category, "a.npk") },
        { relativePath: "88\\b.bk2", sourcePath: join(category, "b.bk2") },
      ],
    });
  });

  it("returns an empty list when no member is live", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "dnf-live-group-empty-"));
    temporaryDirectories.push(projectRoot);
    const { libraryRoot } = resolveAppPaths({ mode: "development", projectRoot });

    await expect(
      listLiveGroupMembers(libraryRoot, groupWithMembers(["88\\missing.npk", "88\\other.npk"])),
    ).resolves.toEqual({ ok: true, value: [] });
  });
});
