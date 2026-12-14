import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

test("loads patches from the configured patch library directory", async () => {
  const projectRoot = resolve(import.meta.dirname, "../..");
  const runtimeRoot = await mkdtemp(join(tmpdir(), "dnf-patch-library-e2e-"));
  const defaultLibrary = join(runtimeRoot, "patch-categories");
  const externalLibrary = join(runtimeRoot, "external-library");
  const dataRoot = join(runtimeRoot, "data");
  await Promise.all([
    mkdir(defaultLibrary, { recursive: true }),
    mkdir(externalLibrary, { recursive: true }),
    mkdir(dataRoot, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(defaultLibrary, "DefaultOnly.npk"), "default"),
    writeFile(join(externalLibrary, "ExternalOnly.npk"), "external"),
  ]);
  await writeFile(
    join(dataRoot, "settings.json"),
    JSON.stringify({
      formatVersion: 1,
      gameDirectory: null,
      patchLibraryDirectory: externalLibrary,
    }),
  );

  const application = await electron.launch({
    args: [`--user-data-dir=${join(runtimeRoot, "electron-data")}`, projectRoot],
    cwd: runtimeRoot,
  });
  try {
    const page = await application.firstWindow();
    await page.getByRole("main", { name: "补丁工作区" }).waitFor();
    await expect(page.getByRole("button", { name: "ExternalOnly.npk", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "DefaultOnly.npk", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "设置" }).click();
    await expect(page.getByRole("textbox", { name: "补丁资源库目录" })).toHaveValue(
      externalLibrary,
    );
  } finally {
    await application.close();
    await rm(runtimeRoot, { recursive: true, force: true });
  }
});

test("shows no library resources after the patch library path is cleared", async () => {
  const projectRoot = resolve(import.meta.dirname, "../..");
  const runtimeRoot = await mkdtemp(join(tmpdir(), "dnf-patch-library-empty-e2e-"));
  const defaultLibrary = join(runtimeRoot, "patch-categories");
  const dataRoot = join(runtimeRoot, "data");
  await Promise.all([
    mkdir(defaultLibrary, { recursive: true }),
    mkdir(dataRoot, { recursive: true }),
  ]);
  await writeFile(join(defaultLibrary, "DefaultOnly.npk"), "default");
  await writeFile(
    join(dataRoot, "settings.json"),
    JSON.stringify({
      formatVersion: 1,
      gameDirectory: null,
      patchLibraryDirectory: "",
    }),
  );

  const application = await electron.launch({
    args: [`--user-data-dir=${join(runtimeRoot, "electron-data")}`, projectRoot],
    cwd: runtimeRoot,
  });
  try {
    const page = await application.firstWindow();
    await page.getByRole("main", { name: "补丁工作区" }).waitFor();
    await expect(page.getByRole("button", { name: "DefaultOnly.npk", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "设置" }).click();
    await expect(page.getByRole("textbox", { name: "补丁资源库目录" })).toHaveValue("");
  } finally {
    await application.close();
    await rm(runtimeRoot, { recursive: true, force: true });
  }
});

test("switches and clears the patch library in place without restarting the app", async () => {
  const projectRoot = resolve(import.meta.dirname, "../..");
  const runtimeRoot = await mkdtemp(join(tmpdir(), "dnf-patch-library-hot-e2e-"));
  const defaultLibrary = join(runtimeRoot, "patch-categories");
  const externalLibrary = join(runtimeRoot, "external-library");
  const dataRoot = join(runtimeRoot, "data");
  await Promise.all([
    mkdir(defaultLibrary, { recursive: true }),
    mkdir(externalLibrary, { recursive: true }),
    mkdir(dataRoot, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(defaultLibrary, "DefaultOnly.npk"), "default"),
    writeFile(join(externalLibrary, "ExternalOnly.npk"), "external"),
  ]);

  const application = await electron.launch({
    args: [`--user-data-dir=${join(runtimeRoot, "electron-data")}`, projectRoot],
    cwd: runtimeRoot,
  });
  try {
    const page = await application.firstWindow();
    await page.getByRole("main", { name: "补丁工作区" }).waitFor();
    await expect(page.getByRole("button", { name: "DefaultOnly.npk", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "设置" }).click();
    const input = page.getByRole("textbox", { name: "补丁资源库目录" });
    await input.fill(externalLibrary);
    await input.blur();
    await page.locator(".dialog-backdrop-dismiss").click({ position: { x: 20, y: 450 } });
    await expect(page.getByRole("button", { name: "ExternalOnly.npk", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "DefaultOnly.npk", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "设置" }).click();
    const clearedInput = page.getByRole("textbox", { name: "补丁资源库目录" });
    await expect(clearedInput).toHaveValue(externalLibrary);
    await clearedInput.fill("");
    await clearedInput.blur();
    await expect(page.locator(".item-card")).toHaveCount(0);
    await expect(clearedInput).toHaveValue("");
  } finally {
    await application.close();
    await rm(runtimeRoot, { recursive: true, force: true });
  }
});
