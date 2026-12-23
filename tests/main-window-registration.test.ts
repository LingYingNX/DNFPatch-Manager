import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  appListeners: new Map<string, () => void>(),
  createDesktopSession: vi.fn(async (..._args: unknown[]) => undefined),
  requestSingleInstanceLock: vi.fn(() => true),
  setPath: vi.fn(),
  windowEvents: [] as string[],
  windowOnceEvents: [] as string[],
  windowOptions: [] as unknown[],
  readyToShowListeners: [] as (() => void)[],
  windows: [] as unknown[],
}));

vi.mock("electron", () => {
  class FakeBrowserWindow {
    static getAllWindows(): readonly unknown[] {
      return mocks.windows;
    }

    readonly webContents = {
      on(): void {},
      once(): void {},
      send(): void {},
    };

    constructor(options: unknown) {
      mocks.windowOptions.push(options);
      mocks.windows.push(this);
    }

    getBounds() {
      return { height: 900, width: 1440, x: 0, y: 0 };
    }

    loadFile(): Promise<void> {
      return Promise.resolve();
    }

    loadURL(): Promise<void> {
      return Promise.resolve();
    }

    once(event: string, listener: () => void): void {
      mocks.windowOnceEvents.push(event);
      if (event === "ready-to-show") mocks.readyToShowListeners.push(listener);
    }

    setPosition(): void {
      mocks.windowEvents.push("setPosition");
    }

    show(): void {
      mocks.windowEvents.push("show");
    }

    isMinimized(): boolean {
      return false;
    }

    restore(): void {}

    focus(): void {}

    isDestroyed(): boolean {
      return false;
    }
  }

  return {
    BrowserWindow: FakeBrowserWindow,
    Menu: { setApplicationMenu: vi.fn() },
    app: {
      isPackaged: false,
      on: vi.fn((event: string, listener: () => void) => {
        mocks.appListeners.set(event, listener);
      }),
      quit: vi.fn(),
      requestSingleInstanceLock: mocks.requestSingleInstanceLock,
      setPath: mocks.setPath,
      whenReady: vi.fn(() => Promise.resolve()),
    },
    screen: { getAllDisplays: () => [{ workArea: { height: 1080, width: 1920, x: 0, y: 0 } }] },
  };
});

vi.mock("../src/main/app-paths", () => ({
  applyLibraryDirectory: (paths: unknown) => paths,
  resolveRuntimeAppPaths: () => ({ dataRoot: "data", libraryRoot: "library" }),
}));
vi.mock("../src/core/appearance/appearance-settings", () => ({
  createAppSettingsStore: () => ({}),
  readAppSettings: async () => ({
    ok: true,
    value: { formatVersion: 1, gameDirectory: null, patchLibraryDirectory: null },
  }),
}));
vi.mock("../src/main/desktop-session", () => ({
  createDesktopSession: mocks.createDesktopSession,
}));
vi.mock("../src/main/managed-asset-protocol", () => ({
  registerLibraryPreviewProtocol: vi.fn(),
  registerManagedAssetProtocol: vi.fn(),
}));
vi.mock("../src/main/wallpaper-engine-protocol", () => ({
  registerWallpaperEngineProtocol: vi.fn(),
}));
vi.mock("../src/main/window-placement", () => ({
  recoverWindowPosition: () => ({ x: 0, y: 0 }),
}));

describe("main window registration", () => {
  afterEach(() => {
    mocks.appListeners.clear();
    mocks.createDesktopSession.mockClear();
    mocks.requestSingleInstanceLock.mockClear();
    mocks.setPath.mockClear();
    mocks.windowEvents.length = 0;
    mocks.windowOnceEvents.length = 0;
    mocks.windowOptions.length = 0;
    mocks.readyToShowListeners.length = 0;
    mocks.windows.length = 0;
    vi.resetModules();
  });

  it("creates a desktop session for a window reopened after application activation", async () => {
    await import("../src/main/main");
    await vi.waitFor(() => expect(mocks.createDesktopSession).toHaveBeenCalledTimes(1));

    const activate = mocks.appListeners.get("activate");
    expect(activate).toBeDefined();
    mocks.windows.length = 0;
    activate?.();

    await vi.waitFor(() => expect(mocks.createDesktopSession).toHaveBeenCalledTimes(2));
    expect(mocks.createDesktopSession.mock.calls[1]?.[0]).toMatchObject({
      window: mocks.windows[0],
    });
  });

  it("stores Electron runtime data beside the application data", async () => {
    await import("../src/main/main");

    await vi.waitFor(() => expect(mocks.setPath).toHaveBeenCalledTimes(2));
    expect(mocks.setPath).toHaveBeenNthCalledWith(1, "userData", "data\\electron");
    expect(mocks.setPath).toHaveBeenNthCalledWith(2, "sessionData", "data\\electron\\session");
  });

  it("requests a single-instance lock before opening the window", async () => {
    await import("../src/main/main");

    expect(mocks.requestSingleInstanceLock).toHaveBeenCalledTimes(1);
  });

  it("shows the positioned window on ready-to-show with the canvas background", async () => {
    await import("../src/main/main");
    await vi.waitFor(() => expect(mocks.windows).toHaveLength(1));

    expect(mocks.windowOptions[0]).toMatchObject({
      backgroundColor: "#151D2B",
      show: false,
    });
    expect(mocks.windowEvents).toEqual(["setPosition"]);
    expect(mocks.windowOnceEvents).toContain("ready-to-show");
    for (const listener of mocks.readyToShowListeners) listener();
    expect(mocks.windowEvents).toEqual(["setPosition", "show"]);
  });
});
