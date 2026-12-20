import { dirname, join } from "node:path";
import { app, BrowserWindow, Menu, screen } from "electron";
import { createAppSettingsStore, readAppSettings } from "../core/appearance/appearance-settings";
import { createWallpaperEngineCatalog } from "../core/wallpapers/wallpaper-engine-catalog";
import { applyLibraryDirectory, resolveRuntimeAppPaths } from "./app-paths";
import { createDesktopSession } from "./desktop-session";
import { registerManagedAssetProtocol } from "./managed-asset-protocol";
import { registerWallpaperEngineProtocol } from "./wallpaper-engine-protocol";
import { recoverWindowPosition } from "./window-placement";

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

function loadRenderer(window: BrowserWindow): void {
  const rendererUrl = process.env["ELECTRON_RENDERER_URL"];
  if (rendererUrl === undefined) {
    void window.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  } else {
    void window.loadURL(rendererUrl);
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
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
      readDirectory: async () => {
        const current = await readAppSettings(
          createAppSettingsStore(join(paths.dataRoot, "settings.json")),
        );
        return current.ok ? current.value.wallpaperEngineDirectory : null;
      },
    });
    registerWallpaperEngineProtocol(wallpaperEngine);

    const openWindow = async (): Promise<void> => {
      const nextWindow = createWindow();
      await createDesktopSession({
        basePaths,
        initialPaths: paths,
        isPackaged: app.isPackaged,
        wallpaperEngine,
        window: nextWindow,
      });
      loadRenderer(nextWindow);
    };

    await openWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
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
