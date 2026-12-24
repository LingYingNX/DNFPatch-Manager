import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAppPaths } from "../../src/main/app-paths";
import { registerIpc } from "../../src/main/ipc/register-ipc";
import { IPC_CHANNELS } from "../../src/shared/ipc-contracts";

const electronMocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  startDrag: vi.fn(),
  createFromDataURL: vi.fn((_dataUrl: string) => ({ empty: false })),
}));

vi.mock("electron", () => ({
  app: { relaunch: vi.fn(), exit: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      electronMocks.handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      electronMocks.handlers.delete(channel);
    },
  },
  nativeImage: { createFromDataURL: electronMocks.createFromDataURL },
  shell: { openExternal: vi.fn(), showItemInFolder: vi.fn() },
}));

const temporaryDirectories: string[] = [];

afterEach(async () => {
  electronMocks.handlers.clear();
  electronMocks.startDrag.mockReset();
  electronMocks.createFromDataURL.mockClear();
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

function createWindow(): Electron.BrowserWindow {
  return {
    close: vi.fn(),
    isDestroyed: vi.fn(() => false),
    isMaximized: vi.fn(() => false),
    maximize: vi.fn(),
    minimize: vi.fn(),
    on: vi.fn(),
    unmaximize: vi.fn(),
    webContents: { send: vi.fn() },
  } as unknown as Electron.BrowserWindow;
}

function handler(channel: string): (...args: unknown[]) => Promise<unknown> {
  const registered = electronMocks.handlers.get(channel);
  if (registered === undefined) throw new Error(`${channel} handler was not registered`);
  return registered;
}

describe("patch drag IPC", () => {
  it("hands validated library patches to webContents.startDrag", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "dnf-patch-drag-ipc-"));
    temporaryDirectories.push(projectRoot);
    const paths = resolveAppPaths({ mode: "development", projectRoot });
    await mkdir(join(paths.libraryRoot, "分类A"), { recursive: true });
    await writeFile(join(paths.libraryRoot, "分类A", "coat.npk"), "coat");
    await writeFile(join(paths.libraryRoot, "bgm.bk2"), "bgm");
    await registerIpc(createWindow(), paths, false);
    const event = { sender: { startDrag: electronMocks.startDrag } };

    await expect(
      handler(IPC_CHANNELS.startPatchDrag)(event, {
        relativePaths: ["分类A\\coat.npk", "bgm.bk2"],
      }),
    ).resolves.toEqual({ ok: true, value: { started: true } });

    const [iconUrl] = electronMocks.createFromDataURL.mock.calls[0] ?? [];
    expect(iconUrl).toMatch(/^data:image\/png;base64,/u);
    const png = Buffer.from(iconUrl?.split(",")[1] ?? "", "base64");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([150, 36]);
    expect(electronMocks.startDrag).toHaveBeenCalledWith({
      file: join(paths.libraryRoot, "分类A", "coat.npk"),
      files: [join(paths.libraryRoot, "分类A", "coat.npk"), join(paths.libraryRoot, "bgm.bk2")],
      icon: { empty: false },
    });
  });

  it("rejects traversal, non-patch and missing files without starting a drag", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "dnf-patch-drag-invalid-"));
    temporaryDirectories.push(projectRoot);
    const paths = resolveAppPaths({ mode: "development", projectRoot });
    await mkdir(join(paths.libraryRoot, "分类A"), { recursive: true });
    await writeFile(join(paths.libraryRoot, "分类A", "notes.txt"), "notes");
    await registerIpc(createWindow(), paths, false);
    const event = { sender: { startDrag: electronMocks.startDrag } };

    for (const relativePaths of [
      ["../outside.npk"],
      ["C:\\outside.npk"],
      ["分类A\\notes.txt"],
      ["分类A\\missing.npk"],
      [],
    ]) {
      const result = await handler(IPC_CHANNELS.startPatchDrag)(event, { relativePaths });
      expect(result).toMatchObject({ ok: false });
    }
    expect(electronMocks.startDrag).not.toHaveBeenCalled();
  });
});
