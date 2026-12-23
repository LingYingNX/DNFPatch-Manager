import { mkdir } from "node:fs/promises";
import { win32 } from "node:path";
import type { BrowserWindow } from "electron";
import { createCategoryDeleteService } from "../core/application/category-delete-service";
import { createCategoryRelocationService } from "../core/application/category-relocation-service";
import { createLibraryLifecycleService } from "../core/application/library-lifecycle-service";
import { createManagedImageAssets } from "../core/assets/managed-image-assets";
import { createAsyncMutex } from "../core/concurrency/async-mutex";
import { configureTransactionRecovery } from "../core/filesystem/file-transaction";
import { createVirtualGroupService } from "../core/groups/group-service";
import { migrateLegacyGroups } from "../core/groups/legacy-group-migration";
import { createInstallationStateStore } from "../core/install/installation-state";
import { createCategoryCommands } from "../core/library/category-commands";
import { createCategoryOrderService } from "../core/library/category-order-service";
import { createCategoryStyleService } from "../core/library/category-style-service";
import { createLibraryCommands } from "../core/library/library-commands";
import { createPresetService } from "../core/presets/preset-service";
import { createPresetStateStore } from "../core/presets/preset-state";
import { createPreviewService } from "../core/previews/preview-service";
import { createPreviewStateStore } from "../core/previews/preview-state";
import { createRecycleService } from "../core/recycle/recycle-service";
import {
  createStartupMigrationsStore,
  markStartupMigrationsDone,
  startupMigrationsDone,
} from "../core/state/startup-migrations";
import type { WallpaperEngineCatalog } from "../core/wallpapers/wallpaper-engine-catalog";
import { createWallpaperService } from "../core/wallpapers/wallpaper-service";
import { createWallpaperStateStore } from "../core/wallpapers/wallpaper-state";
import { APP_VERSION } from "../shared/contracts";
import { IPC_CHANNELS } from "../shared/ipc-contracts";
import type { RecoveryStateDto } from "../shared/recovery-contracts";
import type { AppPaths, LibraryRoot } from "./app-paths";
import {
  type AppSettingsBinding,
  registerDirectorySettingsIpc,
} from "./ipc/directory-settings-ipc";
import { inspectRecoveryState } from "./ipc/recovery-mode";
import { createLibraryReadModel, type LibraryReadModel } from "./library/library-read-model";
import { createScanCache, type ScanCache } from "./library/scan-cache";
import { createScanIndexProvider, pruneStaleScanIndexes } from "./library/scan-index";
import {
  createVideoPreviewScheduler,
  type VideoPreviewScheduler,
} from "./library/video-preview-scheduler";
import { readOrCreateThumbnail } from "./preview-thumbnails";
import { generatePreviewThumbnail } from "./thumbnail-renderer";

export type DesktopRuntime = {
  readonly paths: AppPaths;
  readonly recoveryState: RecoveryStateDto;
  readonly installationStore: ReturnType<typeof createInstallationStateStore>;
  readonly groups: ReturnType<typeof createVirtualGroupService>;
  readonly commands: ReturnType<typeof createLibraryCommands>;
  readonly previewAssets: ReturnType<typeof createManagedImageAssets>;
  readonly previews: ReturnType<typeof createPreviewService>;
  readonly wallpaper: ReturnType<typeof createWallpaperService>;
  readonly wallpaperEngine: WallpaperEngineCatalog;
  readonly recycle: ReturnType<typeof createRecycleService>;
  readonly categoryOrder: ReturnType<typeof createCategoryOrderService>;
  readonly categoryStyle: ReturnType<typeof createCategoryStyleService>;
  readonly libraryReadModel: LibraryReadModel;
  readonly scanCache: ScanCache;
  readonly videoPreviewScheduler: VideoPreviewScheduler;
  readonly mutationMutex: ReturnType<typeof createAsyncMutex>;
  readonly binding: AppSettingsBinding;
  readonly presetService: ReturnType<typeof createPresetService>;
  readonly libraryLifecycle: ReturnType<typeof createLibraryLifecycleService>;
  readonly categoryRelocation: ReturnType<typeof createCategoryRelocationService>;
  readonly categoryDelete: ReturnType<typeof createCategoryDeleteService>;
  readonly dispose: () => void;
};

type DesktopRuntimeOptions = {
  readonly window: BrowserWindow;
  readonly paths: AppPaths;
  readonly defaultLibraryRoot: LibraryRoot;
  readonly wallpaperEngine: WallpaperEngineCatalog;
  readonly onPatchLibraryChanged?: ((setting: string) => Promise<void>) | undefined;
};

export async function createDesktopRuntime({
  window,
  paths,
  defaultLibraryRoot,
  wallpaperEngine,
  onPatchLibraryChanged,
}: DesktopRuntimeOptions): Promise<DesktopRuntime> {
  await Promise.all([
    mkdir(paths.dataRoot, { recursive: true }),
    mkdir(paths.libraryRoot, { recursive: true }),
  ]);
  const recoveryState = await inspectRecoveryState(paths);
  configureTransactionRecovery(paths.dataRoot);
  const installationStore = createInstallationStateStore(
    win32.join(paths.dataRoot, "installation-state.json"),
  );
  const groups = createVirtualGroupService({
    dataRoot: paths.dataRoot,
    libraryRoot: paths.libraryRoot,
  });
  const commands = createLibraryCommands({ dataRoot: paths.dataRoot, groups });
  const previewThumbnailRoot = win32.join(paths.dataRoot, "previews", "thumbs");
  const previewAssets = createManagedImageAssets({
    assetsRoot: win32.join(paths.dataRoot, "previews"),
    kind: "preview",
    onAssetCopied: async (assetPath) => {
      await readOrCreateThumbnail({
        cacheRoot: previewThumbnailRoot,
        generateThumbnail: generatePreviewThumbnail,
        sourcePath: assetPath,
      });
    },
  });
  const previewStore = createPreviewStateStore(win32.join(paths.dataRoot, "previews.json"));
  const previews = createPreviewService({
    assets: previewAssets,
    store: previewStore,
  });
  if (!recoveryState.readOnly) {
    const migrationStore = createStartupMigrationsStore(
      win32.join(paths.dataRoot, "startup-migrations.json"),
    );
    if (!(await startupMigrationsDone(migrationStore, paths.libraryRoot, APP_VERSION))) {
      const legacyMigration = await migrateLegacyGroups({
        groups,
        libraryRoot: paths.libraryRoot,
        previews,
      });
      if (!legacyMigration.ok) {
        console.error("Legacy patch-group migration failed", legacyMigration.error);
      }
      const patchPreviewMigration = await previews.migratePatchBindingsToLibrary(paths.libraryRoot);
      if (!patchPreviewMigration.ok) {
        console.error("Legacy patch preview migration failed", patchPreviewMigration.error);
      }
      if (
        legacyMigration.ok &&
        patchPreviewMigration.ok &&
        !(await markStartupMigrationsDone(migrationStore, paths.libraryRoot, APP_VERSION))
      ) {
        console.error("Unable to persist startup migration marker");
      }
    }
  }
  const wallpaperAssets = createManagedImageAssets({
    assetsRoot: win32.join(paths.dataRoot, "wallpapers"),
    kind: "wallpaper",
  });
  const wallpaper = createWallpaperService({
    assets: wallpaperAssets,
    store: createWallpaperStateStore(win32.join(paths.dataRoot, "wallpapers.json")),
  });
  const recycle = createRecycleService({ ...paths, groups, previews });
  const categoryOrder = createCategoryOrderService(
    win32.join(paths.dataRoot, "category-order.json"),
  );
  const categoryStyle = createCategoryStyleService(
    win32.join(paths.dataRoot, "category-styles.json"),
  );
  const videoToolRoots = [win32.dirname(defaultLibraryRoot), process.resourcesPath];
  const scanCache = createScanCache(paths.libraryRoot);
  const scanIndex = createScanIndexProvider({
    dataRoot: paths.dataRoot,
    libraryRoot: paths.libraryRoot,
  });
  if (!recoveryState.readOnly) {
    void pruneStaleScanIndexes({
      dataRoot: paths.dataRoot,
      libraryRoot: paths.libraryRoot,
    }).catch((error: unknown) => {
      console.error("Unable to prune stale scan index files", error);
    });
  }
  const videoPreviewScheduler = createVideoPreviewScheduler({
    libraryRoot: paths.libraryRoot,
    searchRoots: videoToolRoots,
    onGenerated: (relativePaths) => {
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.libraryChanged, {
          kind: "video-previews-generated",
          relativePaths: [...relativePaths],
        });
      }
    },
  });
  const libraryReadModel = createLibraryReadModel({
    categoryOrder,
    groups,
    installationStore,
    libraryRoot: paths.libraryRoot,
    previewAssets,
    previews,
    readOnly: recoveryState.readOnly,
    scanCache,
    scanIndex,
    videoPreviewScheduler,
  });
  const mutationMutex = createAsyncMutex();
  const binding = await registerDirectorySettingsIpc({
    defaultLibraryRoot,
    mutationMutex,
    onPatchLibraryChanged,
    onWallpaperEngineDirectoryChanged: () => wallpaperEngine.invalidate(),
    paths,
    groups,
    window,
  });
  const { getInstallService } = binding;
  const presetService = createPresetService({
    getInstallService: () => {
      const result = getInstallService();
      return result.ok ? result : { ok: false, error: { code: result.error.code } };
    },
    libraryRoot: paths.libraryRoot,
    store: createPresetStateStore(win32.join(paths.dataRoot, "presets.json")),
  });
  const libraryLifecycle = createLibraryLifecycleService({
    groups,
    install: getInstallService,
    libraryRoot: paths.libraryRoot,
    presets: presetService,
    previews,
    recycle,
  });
  const categoryRelocation = createCategoryRelocationService({
    commands: createCategoryCommands(paths.libraryRoot),
    groups,
    previews,
    presets: presetService,
    categoryOrder,
    categoryStyle,
    getInstallService,
  });
  const categoryDelete = createCategoryDeleteService({
    groups,
    libraryRoot: paths.libraryRoot,
    recycleMany: (items) => libraryLifecycle.recycleMany(items),
  });

  return {
    paths,
    recoveryState,
    installationStore,
    groups,
    commands,
    previewAssets,
    previews,
    wallpaper,
    wallpaperEngine,
    recycle,
    categoryOrder,
    categoryStyle,
    libraryReadModel,
    scanCache,
    videoPreviewScheduler,
    mutationMutex,
    binding,
    presetService,
    libraryLifecycle,
    categoryRelocation,
    categoryDelete,
    dispose: () => scanCache.dispose(),
  };
}
