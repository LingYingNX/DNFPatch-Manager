import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { _electron as electron, expect, test } from "@playwright/test";

const run = promisify(execFile);
const PROBE_NAME = "dnf-tool-probe.exe";

async function probeRunning(): Promise<boolean> {
  const { stdout } = await run("tasklist", ["/NH"]).catch(() => ({ stdout: "" }));
  return stdout.includes(PROBE_NAME);
}

/**
 * 右键「打开方式」的真实链路：设置里只配 EX，菜单里 EX 可点、ES 与黑猫禁用，
 * 点击后外部程序确实被拉起。探针用系统 magnify.exe 复制成唯一名字，
 * 避免与用户已开的记事本混淆（notepad 在部分环境会立即退出，无法观测）。
 */
test("opens a patch with the configured tool from the context menu", async () => {
  const projectRoot = resolve(import.meta.dirname, "../..");
  const runtimeRoot = await mkdtemp(join(tmpdir(), "dnf-patch-tool-e2e-"));
  const libraryRoot = join(runtimeRoot, "patch-categories");
  const dataRoot = join(runtimeRoot, "data");
  await Promise.all([
    mkdir(libraryRoot, { recursive: true }),
    mkdir(dataRoot, { recursive: true }),
  ]);
  await writeFile(join(libraryRoot, "coat.npk"), "probe-payload");
  const probe = join(dataRoot, PROBE_NAME);
  await copyFile(
    join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "magnify.exe"),
    probe,
  );
  await writeFile(
    join(dataRoot, "settings.json"),
    JSON.stringify({
      formatVersion: 1,
      gameDirectory: null,
      patchLibraryDirectory: null,
      wallpaperEngineDirectory: null,
      patchTools: { ex: probe, es: null, heimao: null },
    }),
  );
  const application = await electron.launch({
    args: [`--user-data-dir=${join(runtimeRoot, "electron-data")}`, projectRoot],
    cwd: runtimeRoot,
  });

  try {
    const page = await application.firstWindow();
    await page.getByRole("main", { name: "补丁工作区" }).waitFor();
    await page.getByRole("button", { name: "coat.npk", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "打开方式", exact: true }).hover();

    await expect(page.getByRole("menuitem", { name: "EX打开", exact: true })).toBeEnabled();
    await expect(page.getByRole("menuitem", { name: "ES打开", exact: true })).toBeDisabled();
    await expect(page.getByRole("menuitem", { name: "黑猫打开", exact: true })).toBeDisabled();

    await page.getByRole("menuitem", { name: "EX打开", exact: true }).click();
    await expect.poll(probeRunning, { timeout: 15_000 }).toBe(true);
  } finally {
    await run("taskkill", ["/F", "/IM", PROBE_NAME]).catch(() => {});
    await application.close();
    await rm(runtimeRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});
