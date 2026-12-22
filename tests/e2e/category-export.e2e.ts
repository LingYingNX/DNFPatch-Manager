import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

test("exports a category folder and nested patches as a copy from the context menu", async () => {
  const projectRoot = resolve(import.meta.dirname, "../..");
  const runtimeRoot = await mkdtemp(join(tmpdir(), "dnf-category-export-e2e-"));
  const libraryRoot = join(runtimeRoot, "patch-categories");
  const destination = join(runtimeRoot, "export-destination");
  await Promise.all([
    mkdir(join(libraryRoot, "分类A", "子分类"), { recursive: true }),
    mkdir(destination, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(libraryRoot, "分类A", "coat.npk"), "coat-payload"),
    writeFile(join(libraryRoot, "分类A", "子分类", "bgm.bk2"), "bgm-payload"),
    writeFile(join(libraryRoot, "分类A", "coat.png"), "preview"),
  ]);
  const application = await electron.launch({
    args: [`--user-data-dir=${join(runtimeRoot, "electron-data")}`, projectRoot],
    cwd: runtimeRoot,
  });

  try {
    await application.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, destination);
    const page = await application.firstWindow();
    await page.getByRole("main", { name: "补丁工作区" }).waitFor();
    const folder = page.getByRole("button", { name: "分类A", exact: true });
    await folder.click({ button: "right" });
    const exportItem = page.getByRole("menuitem", { name: "导出", exact: true });
    const renameItem = page.getByRole("menuitem", { name: "重命名", exact: true });
    const exportBeforeRename = await exportItem.evaluate((element, other) => {
      const rename = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
        (candidate) => candidate.textContent?.trim() === other,
      );
      return rename !== undefined && (element.compareDocumentPosition(rename) & 4) !== 0;
    }, "重命名");
    expect(exportBeforeRename).toBe(true);
    await expect(renameItem).toBeVisible();

    await exportItem.click();

    await expect(page.getByText("已导出 2 个补丁到「分类A」。")).toBeVisible();
    await expect(readFile(join(destination, "分类A", "coat.npk"), "utf8")).resolves.toBe(
      "coat-payload",
    );
    await expect(readFile(join(destination, "分类A", "子分类", "bgm.bk2"), "utf8")).resolves.toBe(
      "bgm-payload",
    );
    // 复制性质：原位置文件仍在，且预览图等非补丁文件不导出。
    await expect(readFile(join(libraryRoot, "分类A", "coat.npk"), "utf8")).resolves.toBe(
      "coat-payload",
    );
    await expect(readFile(join(libraryRoot, "分类A", "子分类", "bgm.bk2"), "utf8")).resolves.toBe(
      "bgm-payload",
    );
  } finally {
    await application.close();
    await rm(runtimeRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});
