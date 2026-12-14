import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
}));

vi.mock("electron", () => ({
  dialog: { showOpenDialog: electronMocks.showOpenDialog },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      electronMocks.handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      electronMocks.handlers.delete(channel);
    },
  },
}));

const temporaryDirectories: string[] = [];

afterEach(async () => {
  electronMocks.handlers.clear();
  electronMocks.showOpenDialog.mockReset();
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

describe("library lifecycle IPC without a game directory", () => {
  it("moves and recycles patches through the shared lifecycle", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "dnf-library-lifecycle-ipc-"));
    temporaryDirectories.push(projectRoot);
    const paths = resolveAppPaths({ mode: "development", projectRoot });
    await Promise.all([
      mkdir(join(paths.libraryRoot, "分类A"), { recursive: true }),
      mkdir(join(paths.libraryRoot, "分类B"), { recursive: true }),
    ]);
    await writeFile(join(paths.libraryRoot, "分类A", "coat.npk"), "coat");
    await registerIpc(createWindow(), paths, false);

    const moveItems = electronMocks.handlers.get(IPC_CHANNELS.moveItems);
    if (moveItems === undefined) throw new Error("moveItems handler was not registered");
    await expect(
      moveItems(undefined, {
        items: [{ kind: "patch", sourceRelativePath: "分类A\\coat.npk" }],
        targetDirectoryRelativePath: "分类B",
      }),
    ).resolves.toEqual({
      ok: true,
      value: { relativePaths: ["分类B\\coat.npk"] },
    });
    await expect(readFile(join(paths.libraryRoot, "分类B", "coat.npk"), "utf8")).resolves.toBe(
      "coat",
    );

    const recycleItems = electronMocks.handlers.get(IPC_CHANNELS.recycleItems);
    if (recycleItems === undefined) throw new Error("recycleItems handler was not registered");
    await expect(
      recycleItems(undefined, {
        items: [{ kind: "patch", relativePath: "分类B\\coat.npk" }],
      }),
    ).resolves.toMatchObject({ ok: true, value: { ids: [expect.any(String)] } });
    await expect(access(join(paths.libraryRoot, "分类B", "coat.npk"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
