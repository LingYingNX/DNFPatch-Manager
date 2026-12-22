import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  shell: { openExternal: vi.fn(), showItemInFolder: vi.fn() },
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

function handler(channel: string): (...args: unknown[]) => Promise<unknown> {
  const registered = electronMocks.handlers.get(channel);
  if (registered === undefined) throw new Error(`${channel} handler was not registered`);
  return registered;
}

describe("category export IPC", () => {
  it("copies the selected category into the folder chosen in the picker", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "dnf-category-export-ipc-"));
    temporaryDirectories.push(projectRoot);
    const paths = resolveAppPaths({ mode: "development", projectRoot });
    const destination = join(projectRoot, "export-destination");
    await Promise.all([
      mkdir(join(paths.libraryRoot, "分类A", "子分类"), { recursive: true }),
      mkdir(destination, { recursive: true }),
    ]);
    await writeFile(join(paths.libraryRoot, "分类A", "coat.npk"), "coat");
    await writeFile(join(paths.libraryRoot, "分类A", "子分类", "bgm.bk2"), "bgm");
    await registerIpc(createWindow(), paths, false);
    electronMocks.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [destination] });

    await expect(
      handler(IPC_CHANNELS.exportCategory)(undefined, { relativePath: "分类A" }),
    ).resolves.toEqual({
      ok: true,
      value: { canceled: false, exportedCount: 2, folderName: "分类A" },
    });
    expect(electronMocks.showOpenDialog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ properties: ["openDirectory", "createDirectory"] }),
    );
    await expect(readFile(join(destination, "分类A", "子分类", "bgm.bk2"), "utf8")).resolves.toBe(
      "bgm",
    );
    await expect(readFile(join(paths.libraryRoot, "分类A", "coat.npk"), "utf8")).resolves.toBe(
      "coat",
    );
  });

  it("returns canceled with no notice when the picker is dismissed", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "dnf-category-export-cancel-"));
    temporaryDirectories.push(projectRoot);
    const paths = resolveAppPaths({ mode: "development", projectRoot });
    await mkdir(join(paths.libraryRoot, "分类A"), { recursive: true });
    await registerIpc(createWindow(), paths, false);
    electronMocks.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });

    await expect(
      handler(IPC_CHANNELS.exportCategory)(undefined, { relativePath: "分类A" }),
    ).resolves.toEqual({
      ok: true,
      value: { canceled: true, exportedCount: 0, folderName: "" },
    });
  });
});
