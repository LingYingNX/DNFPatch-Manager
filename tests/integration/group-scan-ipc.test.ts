import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
}));

const temporaryDirectories: string[] = [];

afterEach(async () => {
  electronMocks.handlers.clear();
  electronMocks.showOpenDialog.mockReset();
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("group scan IPC", () => {
  it("marks a group enabled when all of its live members are installed", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "dnf-group-scan-ipc-"));
    temporaryDirectories.push(projectRoot);
    const paths = resolveAppPaths({ mode: "development", projectRoot });
    const category = join(paths.libraryRoot, "88");
    const gameRoot = join(projectRoot, "game");
    await Promise.all([
      mkdir(category, { recursive: true }),
      mkdir(paths.dataRoot, { recursive: true }),
      mkdir(join(gameRoot, "ImagePacks2"), { recursive: true }),
      mkdir(join(gameRoot, "SoundPacks"), { recursive: true }),
      mkdir(join(gameRoot, "video"), { recursive: true }),
    ]);

    const groupId = "0552babf-49b5-4390-96a7-1846a0c1e9f8";
    const liveMembers = ["88\\a.npk", "88\\b.npk", "88\\c.npk", "88\\d.npk"];
    await Promise.all(
      liveMembers.map((relativePath) => writeFile(join(paths.libraryRoot, relativePath), "x")),
    );
    await mkdir(join(paths.libraryRoot, "88", "folder.bk2"), { recursive: true });
    await writeFile(
      join(paths.dataRoot, "groups.json"),
      JSON.stringify({
        formatVersion: 1,
        groups: [
          {
            id: groupId,
            name: "自定义",
            categoryRelativePath: "88",
            memberRelativePaths: [...liveMembers, "88\\missing.npk", "88\\folder.bk2"],
            createdAt: "2026-10-15T08:11:53.076Z",
          },
        ],
      }),
    );

    const window = {
      close: vi.fn(),
      isDestroyed: vi.fn(() => false),
      isMaximized: vi.fn(() => false),
      maximize: vi.fn(),
      minimize: vi.fn(),
      on: vi.fn(),
      unmaximize: vi.fn(),
      webContents: { send: vi.fn() },
    } as unknown as BrowserWindow;
    await registerIpc(window, paths, false);

    const setGameDirectory = electronMocks.handlers.get(IPC_CHANNELS.setGameDirectory);
    if (setGameDirectory === undefined) throw new Error("setGameDirectory was not registered");
    await expect(setGameDirectory(undefined, { gameDirectory: gameRoot })).resolves.toMatchObject({
      ok: true,
    });

    const enableItems = electronMocks.handlers.get(IPC_CHANNELS.enableItems);
    if (enableItems === undefined) throw new Error("enableItems was not registered");
    await expect(
      enableItems(undefined, { items: [{ kind: "group", groupId }] }),
    ).resolves.toMatchObject({ ok: true, value: { installedCount: 4 } });

    const scan = electronMocks.handlers.get(IPC_CHANNELS.scan);
    if (scan === undefined) throw new Error("scan was not registered");
    const scanned = await scan(undefined, { includeDescendants: false, relativePath: "88" });
    expect(scanned).toMatchObject({
      ok: true,
      value: {
        groups: [{ enabled: true, patchCount: 4 }],
      },
    });
  });
});
