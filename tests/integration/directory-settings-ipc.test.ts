import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultAppearanceSettings } from "../../src/core/state/schemas";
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

async function createProject(): Promise<ReturnType<typeof resolveAppPaths>> {
  const projectRoot = await mkdtemp(join(tmpdir(), "dnf-directory-settings-"));
  temporaryDirectories.push(projectRoot);
  return resolveAppPaths({ mode: "development", projectRoot });
}

async function writeInstallationRecord(paths: ReturnType<typeof resolveAppPaths>): Promise<void> {
  await mkdir(paths.dataRoot, { recursive: true });
  await writeFile(
    join(paths.dataRoot, "installation-state.json"),
    JSON.stringify({
      formatVersion: 1,
      records: [
        {
          sourceRelativePath: "a.npk",
          sourceHash: "a".repeat(64),
          targetPath: "E:\\dnf\\a.npk",
          targetHash: "a".repeat(64),
          enabledAt: "2026-12-14T00:00:00.000Z",
          transactionId: "0552babf-49b5-4390-96a7-1846a0c1e9f8",
        },
      ],
    }),
  );
}

async function createGameRoot(projectRoot: string): Promise<string> {
  const gameRoot = join(projectRoot, "game");
  await Promise.all([
    mkdir(join(gameRoot, "ImagePacks2"), { recursive: true }),
    mkdir(join(gameRoot, "SoundPacks"), { recursive: true }),
    mkdir(join(gameRoot, "video"), { recursive: true }),
  ]);
  return gameRoot;
}

describe("directory settings IPC", () => {
  it("returns the startup state snapshot in one bootstrap response", async () => {
    const paths = await createProject();
    await registerIpc(createWindow(), paths, false);

    const getBootstrap = electronMocks.handlers.get(IPC_CHANNELS.getBootstrap);
    if (getBootstrap === undefined) throw new Error("bootstrap handler was not registered");
    const result = await getBootstrap(undefined);
    expect(result).toMatchObject({
      ok: true,
      value: {
        gameDirectory: { ok: true, value: { gameDirectory: null } },
        patchLibraryDirectory: {
          ok: true,
          value: { patchLibraryDirectory: paths.libraryRoot },
        },
        wallpaperEngineDirectory: {
          ok: true,
          value: { wallpaperEngineDirectory: null },
        },
        patchTools: { ok: true, value: { patchTools: { ex: null, es: null, heimao: null } } },
        appearance: {
          ok: true,
          value: {
            wallpaper: { slots: [null, null, null, null, null], activeSlot: null, dynamic: null },
          },
        },
        categoryStyles: {
          ok: true,
          value: { styles: {}, colors: {}, styleColors: {} },
        },
        presets: { ok: true, value: [] },
        recycle: { ok: true, value: { items: [] } },
        recovery: { ok: true, value: { readOnly: false, files: [] } },
        windowState: { ok: true, value: { isMaximized: false } },
      },
    });
  });

  it("persists a new library directory and preserves appearance settings", async () => {
    const paths = await createProject();
    const nextLibrary = join(paths.dataRoot, "..", "external-library");
    await mkdir(nextLibrary, { recursive: true });
    await mkdir(paths.dataRoot, { recursive: true });
    await writeFile(
      join(paths.dataRoot, "settings.json"),
      JSON.stringify({
        formatVersion: 1,
        gameDirectory: null,
        patchLibraryDirectory: null,
        appearance: { ...defaultAppearanceSettings(), opacity: 72 },
      }),
    );
    await registerIpc(createWindow(), paths, false);

    const setDirectory = electronMocks.handlers.get(IPC_CHANNELS.setPatchLibraryDirectory);
    if (setDirectory === undefined) throw new Error("set handler was not registered");
    const expectedLibrary = await realpath(nextLibrary);
    await expect(setDirectory(undefined, { patchLibraryDirectory: nextLibrary })).resolves.toEqual({
      ok: true,
      value: { patchLibraryDirectory: expectedLibrary },
    });
    const settings = JSON.parse(await readFile(join(paths.dataRoot, "settings.json"), "utf8")) as {
      appearance: { opacity: number };
      patchLibraryDirectory: string;
    };
    expect(settings.patchLibraryDirectory).toBe(expectedLibrary);
    expect(settings.appearance.opacity).toBe(72);
  });

  it("refuses to change the library while patches are installed", async () => {
    const paths = await createProject();
    const nextLibrary = join(paths.dataRoot, "..", "external-library");
    await Promise.all([mkdir(nextLibrary, { recursive: true }), writeInstallationRecord(paths)]);
    await registerIpc(createWindow(), paths, false);

    const setDirectory = electronMocks.handlers.get(IPC_CHANNELS.setPatchLibraryDirectory);
    if (setDirectory === undefined) throw new Error("set handler was not registered");
    await expect(
      setDirectory(undefined, { patchLibraryDirectory: nextLibrary }),
    ).resolves.toMatchObject({ ok: false, error: { code: "PATCH_LIBRARY_IN_USE" } });
  });

  it("keeps the library empty after the path is cleared", async () => {
    const paths = await createProject();
    const customLibrary = join(paths.dataRoot, "..", "custom-library");
    await Promise.all([
      mkdir(customLibrary, { recursive: true }),
      mkdir(paths.dataRoot, { recursive: true }),
    ]);
    await writeFile(
      join(paths.dataRoot, "settings.json"),
      JSON.stringify({
        formatVersion: 1,
        gameDirectory: null,
        patchLibraryDirectory: customLibrary,
      }),
    );
    await registerIpc(createWindow(), paths, false);

    const setDirectory = electronMocks.handlers.get(IPC_CHANNELS.setPatchLibraryDirectory);
    if (setDirectory === undefined) throw new Error("set handler was not registered");
    await expect(setDirectory(undefined, { patchLibraryDirectory: "  " })).resolves.toEqual({
      ok: true,
      value: { patchLibraryDirectory: "" },
    });
    expect(JSON.parse(await readFile(join(paths.dataRoot, "settings.json"), "utf8"))).toMatchObject(
      { patchLibraryDirectory: "" },
    );
  });

  it("persists a game directory with the required subdirectories", async () => {
    const paths = await createProject();
    const gameRoot = await createGameRoot(join(paths.dataRoot, ".."));
    await registerIpc(createWindow(), paths, false);

    const setDirectory = electronMocks.handlers.get(IPC_CHANNELS.setGameDirectory);
    if (setDirectory === undefined) throw new Error("set handler was not registered");
    const expectedGameRoot = await realpath(gameRoot);
    await expect(setDirectory(undefined, { gameDirectory: gameRoot })).resolves.toEqual({
      ok: true,
      value: { gameDirectory: expectedGameRoot },
    });
    expect(JSON.parse(await readFile(join(paths.dataRoot, "settings.json"), "utf8"))).toMatchObject(
      {
        gameDirectory: expectedGameRoot,
      },
    );
  });

  it("returns the game-root hint when required subdirectories are missing", async () => {
    const paths = await createProject();
    const gameRoot = join(paths.dataRoot, "..", "missing-subdirs");
    await mkdir(gameRoot, { recursive: true });
    await registerIpc(createWindow(), paths, false);

    const setDirectory = electronMocks.handlers.get(IPC_CHANNELS.setGameDirectory);
    if (setDirectory === undefined) throw new Error("set handler was not registered");
    await expect(setDirectory(undefined, { gameDirectory: gameRoot })).resolves.toMatchObject({
      ok: false,
      error: { code: "GAME_ROOT_MISSING" },
    });
  });

  it("refuses to change the game directory while patches are installed", async () => {
    const paths = await createProject();
    const gameRoot = await createGameRoot(join(paths.dataRoot, ".."));
    await writeInstallationRecord(paths);
    await registerIpc(createWindow(), paths, false);

    const setDirectory = electronMocks.handlers.get(IPC_CHANNELS.setGameDirectory);
    if (setDirectory === undefined) throw new Error("set handler was not registered");
    await expect(setDirectory(undefined, { gameDirectory: gameRoot })).resolves.toMatchObject({
      ok: false,
      error: { code: "GAME_DIRECTORY_IN_USE" },
    });
  });
});
