import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAppPaths } from "../../src/main/app-paths";
import { createDesktopSession } from "../../src/main/desktop-session";
import { IPC_CHANNELS } from "../../src/shared/ipc-contracts";

const electronMocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  protocolHandlers: new Map<string, unknown>(),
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
  protocol: {
    handle: (scheme: string, handler: unknown) => {
      electronMocks.protocolHandlers.set(scheme, handler);
    },
    registerSchemesAsPrivileged: vi.fn(),
    unhandle: (scheme: string) => {
      electronMocks.protocolHandlers.delete(scheme);
    },
  },
}));

const temporaryDirectories: string[] = [];

afterEach(async () => {
  electronMocks.handlers.clear();
  electronMocks.protocolHandlers.clear();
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
    once: vi.fn(),
    unmaximize: vi.fn(),
    webContents: { send: vi.fn() },
  } as unknown as BrowserWindow;
}

describe("desktop session", () => {
  it("replaces the runtime and handlers when the patch library changes", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "dnf-desktop-session-"));
    temporaryDirectories.push(projectRoot);
    const basePaths = resolveAppPaths({ mode: "development", projectRoot });
    const externalLibrary = join(projectRoot, "external-library");
    await Promise.all([
      mkdir(basePaths.libraryRoot, { recursive: true }),
      mkdir(externalLibrary, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(basePaths.libraryRoot, "DefaultOnly.npk"), "default"),
      writeFile(join(externalLibrary, "ExternalOnly.npk"), "external"),
    ]);
    const window = createWindow();
    const session = await createDesktopSession({
      basePaths,
      initialPaths: basePaths,
      isPackaged: false,
      wallpaperEngine: {
        ensureLoaded: async () => ({ configured: false, directory: null, projects: [] }),
        scan: async () => ({ configured: false, directory: null, projects: [] }),
        getProject: async () => undefined,
        invalidate: () => {},
      },
      window,
    });

    const scan = electronMocks.handlers.get(IPC_CHANNELS.scan);
    if (scan === undefined) throw new Error("scan handler was not registered");
    await expect(
      scan(undefined, { includeDescendants: false, relativePath: "" }),
    ).resolves.toMatchObject({
      ok: true,
      value: { patches: [{ name: "DefaultOnly.npk" }] },
    });

    await session.switchLibrary(externalLibrary);

    const nextScan = electronMocks.handlers.get(IPC_CHANNELS.scan);
    if (nextScan === undefined) throw new Error("scan handler was not re-registered");
    await expect(
      nextScan(undefined, { includeDescendants: false, relativePath: "" }),
    ).resolves.toMatchObject({
      ok: true,
      value: { patches: [{ name: "ExternalOnly.npk" }] },
    });
    expect(window.webContents.send).toHaveBeenCalledWith(IPC_CHANNELS.libraryChanged, {
      kind: "patch-library-changed",
    });
    session.dispose();
  });
});
