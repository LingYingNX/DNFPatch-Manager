import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAppPaths } from "../../src/main/app-paths";
import { registerIpc } from "../../src/main/ipc/register-ipc";
import { IPC_CHANNELS } from "../../src/shared/ipc-contracts";

const electronMocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  showOpenDialog: vi.fn(),
  showItemInFolder: vi.fn(),
}));

// 外部进程启动单独抽成模块，测试替换它即可；直接 mock node:child_process
// 在 jsdom 环境下拦不住 Vite 外部化的内置模块。
const launcherMock = vi.hoisted(() => ({
  calls: [] as Array<{ executable: string; patchPath: string }>,
  result: { ok: true as boolean },
}));

vi.mock("electron", () => ({
  app: { relaunch: vi.fn(), exit: vi.fn() },
  dialog: { showOpenDialog: electronMocks.showOpenDialog },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      electronMocks.handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      electronMocks.handlers.delete(channel);
    },
  },
  shell: {
    openExternal: vi.fn(),
    showItemInFolder: electronMocks.showItemInFolder,
  },
}));

vi.mock("../../src/main/ipc/patch-tool-launcher", () => ({
  launchPatchTool: (executable: string, patchPath: string) => {
    launcherMock.calls.push({ executable, patchPath });
    return launcherMock.result;
  },
}));

const temporaryDirectories: string[] = [];

afterEach(async () => {
  electronMocks.handlers.clear();
  electronMocks.showOpenDialog.mockReset();
  launcherMock.calls.length = 0;
  launcherMock.result = { ok: true };
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

function createWindow(): BrowserWindow {
  return {
    close: vi.fn(),
    isDestroyed: vi.fn(() => false),
    isMaximized: vi.fn(() => false),
    maximize: vi.fn(),
    minimize: vi.fn(),
    on: vi.fn(),
    unmaximize: vi.fn(),
    webContents: { send: vi.fn() },
  } as unknown as BrowserWindow;
}

async function createProject(): Promise<ReturnType<typeof resolveAppPaths>> {
  const projectRoot = await mkdtemp(join(tmpdir(), "dnf-patch-tools-"));
  temporaryDirectories.push(projectRoot);
  return resolveAppPaths({ mode: "development", projectRoot });
}

function handler(channel: string): (...args: unknown[]) => Promise<unknown> {
  const registered = electronMocks.handlers.get(channel);
  if (registered === undefined) throw new Error(`${channel} handler was not registered`);
  return registered;
}

describe("patch tool IPC", () => {
  it("starts with every tool unset", async () => {
    const paths = await createProject();
    await registerIpc(createWindow(), paths, false);

    await expect(handler(IPC_CHANNELS.getPatchTools)(undefined)).resolves.toEqual({
      ok: true,
      value: { patchTools: { ex: null, es: null, heimao: null } },
    });
  });

  it("rejects a path that is not an existing exe", async () => {
    const paths = await createProject();
    await mkdir(paths.dataRoot, { recursive: true });
    const notExecutable = join(paths.dataRoot, "tool.txt");
    await writeFile(notExecutable, "x");
    await registerIpc(createWindow(), paths, false);

    await expect(
      handler(IPC_CHANNELS.setPatchTool)(undefined, { toolId: "ex", path: notExecutable }),
    ).resolves.toMatchObject({ ok: false, error: { code: "PATCH_TOOL_INVALID" } });
  });

  it("persists a selected exe and clears it with an empty path", async () => {
    const paths = await createProject();
    await mkdir(paths.dataRoot, { recursive: true });
    const executable = join(paths.dataRoot, "EX.exe");
    await writeFile(executable, "x");
    await registerIpc(createWindow(), paths, false);

    const saved = await handler(IPC_CHANNELS.setPatchTool)(undefined, {
      toolId: "ex",
      path: executable,
    });
    expect(saved).toMatchObject({ ok: true, value: { patchTools: { es: null, heimao: null } } });
    expect(JSON.parse(JSON.stringify(saved))).toMatchObject({
      value: { patchTools: { ex: expect.stringContaining("EX.exe") } },
    });

    await expect(
      handler(IPC_CHANNELS.setPatchTool)(undefined, { toolId: "ex", path: "" }),
    ).resolves.toEqual({
      ok: true,
      value: { patchTools: { ex: null, es: null, heimao: null } },
    });
  });

  it("refuses to open a patch before the tool is configured", async () => {
    const paths = await createProject();
    await mkdir(paths.libraryRoot, { recursive: true });
    await writeFile(join(paths.libraryRoot, "coat.npk"), "x");
    await registerIpc(createWindow(), paths, false);

    await expect(
      handler(IPC_CHANNELS.openPatchWithTool)(undefined, {
        relativePath: "coat.npk",
        toolId: "ex",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "PATCH_TOOL_NOT_CONFIGURED" } });
    expect(launcherMock.calls).toEqual([]);
  });

  it("launches the configured tool with the resolved patch path", async () => {
    const paths = await createProject();
    await mkdir(paths.dataRoot, { recursive: true });
    await mkdir(paths.libraryRoot, { recursive: true });
    const executable = join(paths.dataRoot, "EX.exe");
    await Promise.all([
      writeFile(executable, "x"),
      writeFile(join(paths.libraryRoot, "coat.npk"), "x"),
    ]);
    await registerIpc(createWindow(), paths, false);
    await handler(IPC_CHANNELS.setPatchTool)(undefined, { toolId: "ex", path: executable });

    await expect(
      handler(IPC_CHANNELS.openPatchWithTool)(undefined, {
        relativePath: "coat.npk",
        toolId: "ex",
      }),
    ).resolves.toEqual({ ok: true, value: { opened: true } });
    // 保存时路径经过 realpath，断言按实际落盘的规范化路径比较。
    expect(launcherMock.calls).toEqual([
      { executable: await realpath(executable), patchPath: join(paths.libraryRoot, "coat.npk") },
    ]);
  });

  it("reports a launch failure from the tool process", async () => {
    const paths = await createProject();
    await mkdir(paths.dataRoot, { recursive: true });
    await mkdir(paths.libraryRoot, { recursive: true });
    const executable = join(paths.dataRoot, "EX.exe");
    await Promise.all([
      writeFile(executable, "x"),
      writeFile(join(paths.libraryRoot, "coat.npk"), "x"),
    ]);
    await registerIpc(createWindow(), paths, false);
    await handler(IPC_CHANNELS.setPatchTool)(undefined, { toolId: "ex", path: executable });
    launcherMock.result = { ok: false };

    await expect(
      handler(IPC_CHANNELS.openPatchWithTool)(undefined, {
        relativePath: "coat.npk",
        toolId: "ex",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "PATCH_TOOL_LAUNCH_FAILED" } });
  });

  it("reports a missing patch instead of launching the tool", async () => {
    const paths = await createProject();
    await mkdir(paths.dataRoot, { recursive: true });
    await mkdir(paths.libraryRoot, { recursive: true });
    const executable = join(paths.dataRoot, "EX.exe");
    await writeFile(executable, "x");
    await registerIpc(createWindow(), paths, false);
    await handler(IPC_CHANNELS.setPatchTool)(undefined, { toolId: "ex", path: executable });

    await expect(
      handler(IPC_CHANNELS.openPatchWithTool)(undefined, {
        relativePath: "missing.npk",
        toolId: "ex",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "TARGET_MISSING" } });
    expect(launcherMock.calls).toEqual([]);
  });
});
