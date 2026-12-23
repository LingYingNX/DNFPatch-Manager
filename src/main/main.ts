import { dirname, join } from "node:path";
import { app, BrowserWindow, Menu, screen } from "electron";
import { createAppSettingsStore, readAppSettings } from "../core/appearance/appearance-settings";
import { createWallpaperEngineCatalog } from "../core/wallpapers/wallpaper-engine-catalog";
import { IPC_CHANNELS } from "../shared/ipc-contracts";
import { applyLibraryDirectory, resolveRuntimeAppPaths } from "./app-paths";
import { createDesktopSession } from "./desktop-session";
import { registerManagedAssetProtocol } from "./managed-asset-protocol";
import { warmPreviewThumbnails } from "./preview-thumbnails";
import {
  disposePreviewThumbnailRenderer,
  generatePreviewThumbnail,
  isPreviewThumbnailWorkerWindow,
  resumePreviewThumbnailRenderer,
} from "./thumbnail-renderer";
import { registerWallpaperEngineProtocol } from "./wallpaper-engine-protocol";
import { recoverWindowPosition } from "./window-placement";

process.env["UV_THREADPOOL_SIZE"] ??= "16";

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 720,
    frame: false,
    title: "",
    autoHideMenuBar: true,
    backgroundColor: "#151D2B",
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const position = recoverWindowPosition(
    window.getBounds(),
    screen.getAllDisplays().map((display) => display.workArea),
  );
  window.setPosition(position.x, position.y);

  window.once("ready-to-show", () => {
    window.show();
  });

  return window;
}

function loadRenderer(window: BrowserWindow): Promise<void> {
  const rendererUrl = process.env["ELECTRON_RENDERER_URL"];
  if (rendererUrl === undefined) {
    return window.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  }
  return window.loadURL(rendererUrl);
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const window = BrowserWindow.getAllWindows().find(
      (candidate) => !isPreviewThumbnailWorkerWindow(candidate),
    );
    if (window === undefined) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    const basePaths = resolveRuntimeAppPaths({
      isPackaged: app.isPackaged,
      packagedExecutableDirectory: app.isPackaged ? dirname(process.execPath) : undefined,
      portableExecutableDirectory: process.env["PORTABLE_EXECUTABLE_DIR"],
      projectRoot: process.cwd(),
    });
    const settings = await readAppSettings(
      createAppSettingsStore(join(basePaths.dataRoot, "settings.json")),
    );
    const paths = applyLibraryDirectory(
      basePaths,
      settings.ok ? settings.value.patchLibraryDirectory : null,
    );
    const electronDataRoot = join(paths.dataRoot, "electron");
    app.setPath("userData", electronDataRoot);
    app.setPath("sessionData", join(electronDataRoot, "session"));
    registerManagedAssetProtocol(paths);
    const wallpaperEngine = createWallpaperEngineCatalog({
      cacheFile: join(paths.dataRoot, "wallpaper-engine-cache.json"),
      readDirectory: async () => {
        const current = await readAppSettings(
          createAppSettingsStore(join(paths.dataRoot, "settings.json")),
        );
        return current.ok ? current.value.wallpaperEngineDirectory : null;
      },
    });
    registerWallpaperEngineProtocol(wallpaperEngine);

    const openWindow = async (): Promise<void> => {
      resumePreviewThumbnailRenderer();
      const nextWindow = createWindow();
      nextWindow.once("closed", () => {
        disposePreviewThumbnailRenderer();
      });
      let bootstrapDone = false;
      nextWindow.webContents.on("did-finish-load", () => {
        if (bootstrapDone && !nextWindow.isDestroyed()) {
          nextWindow.webContents.send(IPC_CHANNELS.bootstrapReady);
        }
      });
      void loadRenderer(nextWindow).catch(() => undefined);
      try {
        await createDesktopSession({
          basePaths,
          initialPaths: paths,
          isPackaged: app.isPackaged,
          wallpaperEngine,
          window: nextWindow,
        });
      } finally {
        bootstrapDone = true;
        if (!nextWindow.isDestroyed()) {
          nextWindow.webContents.send(IPC_CHANNELS.bootstrapReady);
        }
      }
    };

    await openWindow();

    setTimeout(() => {
      void warmPreviewThumbnails({
        assetsRoot: join(paths.dataRoot, "previews"),
        cacheRoot: join(paths.dataRoot, "previews", "thumbs"),
        generateThumbnail: generatePreviewThumbnail,
      });
    }, 1_200).unref();

    app.on("activate", () => {
      if (
        BrowserWindow.getAllWindows().filter(
          (candidate) => !isPreviewThumbnailWorkerWindow(candidate),
        ).length === 0
      ) {
        void openWindow();
      }
    });
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
