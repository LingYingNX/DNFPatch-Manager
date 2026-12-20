import type { BrowserWindow } from "electron";
import type { WallpaperEngineCatalog } from "../core/wallpapers/wallpaper-engine-catalog";
import { IPC_CHANNELS } from "../shared/ipc-contracts";
import { type AppPaths, applyLibraryDirectory } from "./app-paths";
import { createDesktopRuntime, type DesktopRuntime } from "./desktop-runtime";
import { registerIpc } from "./ipc/register-ipc";
import { registerLibraryPreviewProtocol } from "./managed-asset-protocol";

type DesktopSessionOptions = {
  readonly window: BrowserWindow;
  readonly basePaths: AppPaths;
  readonly initialPaths: AppPaths;
  readonly isPackaged: boolean;
  readonly wallpaperEngine: WallpaperEngineCatalog;
};

export type DesktopSession = {
  readonly switchLibrary: (setting: string) => Promise<void>;
  readonly dispose: () => void;
};

export async function createDesktopSession({
  window,
  basePaths,
  initialPaths,
  isPackaged,
  wallpaperEngine,
}: DesktopSessionOptions): Promise<DesktopSession> {
  let runtime: DesktopRuntime | null = null;
  let switchQueue: Promise<void> = Promise.resolve();

  async function startRuntime(nextPaths: AppPaths): Promise<void> {
    const nextRuntime = await createDesktopRuntime({
      defaultLibraryRoot: basePaths.libraryRoot,
      onPatchLibraryChanged: switchLibrary,
      paths: nextPaths,
      wallpaperEngine,
      window,
    });
    try {
      await registerIpc(window, nextRuntime, isPackaged);
    } catch (error) {
      nextRuntime.dispose();
      throw error;
    }
    const previous = runtime;
    runtime = nextRuntime;
    previous?.dispose();
  }

  async function switchLibrary(setting: string): Promise<void> {
    const run = async (): Promise<void> => {
      const nextPaths = applyLibraryDirectory(basePaths, setting);
      await startRuntime(nextPaths);
      registerLibraryPreviewProtocol(nextPaths);
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.libraryChanged, {
          kind: "patch-library-changed",
        });
      }
    };
    switchQueue = switchQueue.then(run, run);
    return switchQueue;
  }

  registerLibraryPreviewProtocol(initialPaths);
  await startRuntime(initialPaths);
  window.once("closed", () => {
    runtime?.dispose();
    runtime = null;
  });

  return {
    switchLibrary,
    dispose: () => {
      runtime?.dispose();
      runtime = null;
    },
  };
}
