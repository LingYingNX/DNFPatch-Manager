import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

test("lights a group switch when every live member is installed", async () => {
  const projectRoot = resolve(import.meta.dirname, "../..");
  const runtimeRoot = await mkdtemp(join(tmpdir(), "dnf-group-switch-e2e-"));
  const libraryRoot = join(runtimeRoot, "patch-categories");
  const gameRoot = join(runtimeRoot, "game");
  const memberNames = ["a.bk2", "b.bk2", "c.bk2", "d.bk2"];
  await mkdir(join(libraryRoot, "88"), { recursive: true });
  await mkdir(join(runtimeRoot, "data"), { recursive: true });
  await mkdir(join(gameRoot, "ImagePacks2"), { recursive: true });
  await mkdir(join(gameRoot, "SoundPacks"), { recursive: true });
  await mkdir(join(gameRoot, "video"), { recursive: true });
  await Promise.all(
    memberNames.map((name) => writeFile(join(libraryRoot, "88", name), `${name}-payload`)),
  );
  await writeFile(
    join(runtimeRoot, "data", "groups.json"),
    JSON.stringify({
      formatVersion: 1,
      groups: [
        {
          id: "0552babf-49b5-4390-96a7-1846a0c1e9f8",
          name: "自定义",
          categoryRelativePath: "88",
          memberRelativePaths: [...memberNames.map((name) => `88\\${name}`), "88\\missing.bk2"],
          createdAt: "2026-10-15T08:11:53.076Z",
        },
      ],
    }),
  );

  const application = await electron.launch({
    args: [`--user-data-dir=${join(runtimeRoot, "electron-data")}`, projectRoot],
    cwd: runtimeRoot,
  });
  try {
    const page = await application.firstWindow();
    await page.getByRole("main", { name: "补丁工作区" }).waitFor();
    await page.getByRole("button", { name: "设置" }).click();
    const directoryInput = page.getByRole("textbox", { name: "游戏目录" });
    await directoryInput.fill(gameRoot);
    await directoryInput.press("Enter");
    await page.waitForTimeout(1000);
    await page.locator(".dialog-backdrop-dismiss").click({ position: { x: 20, y: 450 } });

    await page.getByRole("button", { name: "88", exact: true }).click();
    const groupCard = page.getByRole("button", { name: "自定义 - 88", exact: true });
    await groupCard.waitFor();
    await expect(page.getByRole("checkbox", { name: "启用 自定义" })).not.toBeChecked();

    // 组里有一个已删除成员：安装端只装 4 个，开关也必须按这 4 个 live 成员点亮。
    await page.locator(".item-card-shell", { has: groupCard }).locator(".slider").click();
    await expect(page.getByRole("checkbox", { name: "停用 自定义" })).toBeChecked();
    for (const name of memberNames) {
      expect((await stat(join(gameRoot, "video", name))).isFile()).toBe(true);
    }
  } finally {
    await application.close();
    await rm(runtimeRoot, { recursive: true, force: true });
  }
});
