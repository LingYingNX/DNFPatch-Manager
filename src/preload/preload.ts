import { contextBridge, type IpcRendererEvent, ipcRenderer, webUtils } from "electron";
import { z } from "zod";
import {
  AppearanceSettingsDtoSchema,
  DynamicWallpaperListDtoSchema,
  SetDynamicWallpaperRequestSchema,
  UpdateAppearanceRequestSchema,
  WallpaperSlotRequestSchema,
  WallpaperStateDtoSchema,
} from "../shared/appearance-contracts";
import { type BootstrapPayload, BootstrapResultSchema } from "../shared/bootstrap-contracts";
import { APP_NAME, APP_RELEASE_NOTES, APP_VERSION } from "../shared/contracts";
import {
  AddGroupMembersRequestSchema,
  apiResultSchema,
  CategoryOrderRequestSchema,
  CategoryStyleStateDtoSchema,
  CreateCategoryRequestSchema,
  CreateGroupRequestSchema,
  DeleteCategoryRequestSchema,
  DeleteRecycleItemsRequestSchema,
  DissolveGroupRequestSchema,
  type DnfApi,
  EmptyRecycleRequestSchema,
  ExportCategoryRequestSchema,
  ImportDroppedPatchesRequestSchema,
  InstallBatchRequestSchema,
  InstallRequestSchema,
  IPC_CHANNELS,
  MoveCategoryRequestSchema,
  MoveItemRequestSchema,
  MoveItemsRequestSchema,
  OpenExternalUrlRequestSchema,
  OpenPatchWithToolRequestSchema,
  RecycleBatchRequestSchema,
  RecycleEntryDtoSchema,
  RecycleRequestSchema,
  RemoveGroupMembersRequestSchema,
  RenameCategoryRequestSchema,
  RestoreRequestSchema,
  RevealPatchRequestSchema,
  ScanGroupRequestSchema,
  ScanGroupResultSchema,
  ScanRequestSchema,
  SelectPatchToolRequestSchema,
  SetCategoryStyleRequestSchema,
  SetGameDirectoryRequestSchema,
  SetPatchLibraryDirectoryRequestSchema,
  SetPatchToolRequestSchema,
  SetWallpaperEngineDirectoryRequestSchema,
  StartPatchDragRequestSchema,
  WindowStateSchema,
} from "../shared/ipc-contracts";
import { CategorySnapshotSchema } from "../shared/library-dto";
import { LibraryChangedEventSchema } from "../shared/library-events";
import { PatchToolPathsSchema } from "../shared/patch-tools";
import {
  AddItemsToPresetRequestSchema,
  CreatePresetRequestSchema,
  DeletePresetRequestSchema,
  InstallPresetRequestSchema,
  PresetInstallResultSchema,
  PresetSummarySchema,
  RenamePresetRequestSchema,
} from "../shared/preset-contracts";
import {
  ActivePreviewDtoSchema,
  SelectItemPreviewRequestSchema,
} from "../shared/preview-contracts";
import { RecoveryStateDtoSchema } from "../shared/recovery-contracts";
import { UpdateCheckResultSchema, UpdateEventSchema } from "../shared/update-contracts";

const CountResultSchema = apiResultSchema(
  z.object({ importedCount: z.number().int(), duplicateCount: z.number().int() }),
);
const RevealPatchResultSchema = apiResultSchema(z.object({ revealed: z.literal(true) }));
const StartPatchDragResultSchema = apiResultSchema(z.object({ started: z.literal(true) }));
const ExportCategoryResultSchema = apiResultSchema(
  z.object({
    canceled: z.boolean(),
    exportedCount: z.number().int().nonnegative(),
    folderName: z.string(),
  }),
);
const InstalledResultSchema = apiResultSchema(z.object({ installedCount: z.number().int() }));
const RemovedResultSchema = apiResultSchema(z.object({ removedCount: z.number().int() }));
const RecycleListResultSchema = apiResultSchema(
  z.object({ items: z.array(RecycleEntryDtoSchema) }),
);
const IdResultSchema = apiResultSchema(z.object({ id: z.string().uuid() }));
const GroupMemberRemovalResultSchema = apiResultSchema(
  z.object({ dissolved: z.boolean(), id: z.string().uuid() }),
);
const IdsResultSchema = apiResultSchema(z.object({ ids: z.array(z.string().uuid()) }));
const PathResultSchema = apiResultSchema(z.object({ relativePath: z.string() }));
const PathsResultSchema = apiResultSchema(z.object({ relativePaths: z.array(z.string()) }));
const DeletedIdsResultSchema = apiResultSchema(
  z.object({ deletedIds: z.array(z.string().uuid()) }),
);
const CategoryStylesResultSchema = apiResultSchema(CategoryStyleStateDtoSchema);
const GroupResultSchema = apiResultSchema(
  z.object({ id: z.string().uuid(), categoryRelativePath: z.string() }),
);
const PresetListResultSchema = apiResultSchema(z.array(PresetSummarySchema));
const PresetResultSchema = apiResultSchema(PresetSummarySchema);
const PresetDeleteResultSchema = apiResultSchema(z.object({ id: z.string().uuid() }));
const PresetInstallResultValueSchema = apiResultSchema(PresetInstallResultSchema);
const GameDirectoryResultSchema = apiResultSchema(
  z.object({ gameDirectory: z.string().nullable() }),
);
const PatchLibraryDirectoryResultSchema = apiResultSchema(
  z.object({ patchLibraryDirectory: z.string() }),
);
const WallpaperEngineDirectoryResultSchema = apiResultSchema(
  z.object({ wallpaperEngineDirectory: z.string().nullable() }),
);
const PatchToolsResultSchema = apiResultSchema(z.object({ patchTools: PatchToolPathsSchema }));
const OpenPatchResultSchema = apiResultSchema(z.object({ opened: z.literal(true) }));
const WindowStateResultSchema = apiResultSchema(WindowStateSchema);
const WindowActionResultSchema = apiResultSchema(z.null());
const PreviewListResultSchema = apiResultSchema(
  z.object({ items: z.array(ActivePreviewDtoSchema) }),
);
const PreviewResultSchema = apiResultSchema(z.object({ previewUrl: z.string().nullable() }));
const UpdateCheckResultValueSchema = apiResultSchema(UpdateCheckResultSchema);
const AppearanceResultSchema = apiResultSchema(
  z.object({
    appearance: AppearanceSettingsDtoSchema,
    wallpaper: WallpaperStateDtoSchema,
  }),
);
const AppearanceUpdateResultSchema = apiResultSchema(
  z.object({ appearance: AppearanceSettingsDtoSchema }),
);
const DynamicWallpaperListResultSchema = apiResultSchema(DynamicWallpaperListDtoSchema);
const RecoveryStateResultSchema = apiResultSchema(RecoveryStateDtoSchema);

const bootstrapReady = new Promise<void>((resolve) => {
  ipcRenderer.once(IPC_CHANNELS.bootstrapReady, () => resolve());
});

async function invoke<T>(
  channel: string,
  responseSchema: z.ZodType<T>,
  request?: unknown,
): Promise<T> {
  await bootstrapReady;
  const response: unknown =
    request === undefined
      ? await ipcRenderer.invoke(channel)
      : await ipcRenderer.invoke(channel, request);
  return responseSchema.parse(response);
}

const consumedBootstrapFields = new Set<keyof BootstrapPayload>();
let bootstrapPromise: Promise<BootstrapPayload> | null = null;

function loadBootstrap(): Promise<BootstrapPayload> {
  bootstrapPromise ??= invoke(IPC_CHANNELS.getBootstrap, BootstrapResultSchema).then((result) => {
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  });
  return bootstrapPromise;
}

/**
 * 启动时各状态读取共享一次 IPC；字段只在首次调用时从批量结果取，
 * 之后的刷新仍走原通道，保证修改后的读数不会命中旧缓存。
 */
function bootstrapOrInvoke<K extends keyof BootstrapPayload>(
  field: K,
  channel: string,
  responseSchema: z.ZodType<BootstrapPayload[K]>,
): Promise<BootstrapPayload[K]> {
  if (consumedBootstrapFields.has(field)) {
    return invoke(channel, responseSchema);
  }
  consumedBootstrapFields.add(field);
  return loadBootstrap()
    .then((payload) => payload[field])
    .catch(() => invoke(channel, responseSchema));
}

const api = {
  appInfo: { name: APP_NAME, version: APP_VERSION, releaseNotes: APP_RELEASE_NOTES },
  scan: (request) => {
    ScanRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.scan, apiResultSchema(CategorySnapshotSchema), request);
  },
  scanGroup: (request) => {
    ScanGroupRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.scanGroup, ScanGroupResultSchema, request);
  },
  importDroppedPatches: (request) => {
    const input = {
      categoryRelativePath: request.categoryRelativePath,
      sourcePaths: request.files.map((file) => webUtils.getPathForFile(file)),
    };
    ImportDroppedPatchesRequestSchema.parse(input);
    return invoke(IPC_CHANNELS.importDroppedPatches, CountResultSchema, input);
  },
  revealPatch: (request) => {
    RevealPatchRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.revealPatch, RevealPatchResultSchema, request);
  },
  startPatchDrag: (request) => {
    StartPatchDragRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.startPatchDrag, StartPatchDragResultSchema, request);
  },
  exportCategory: (request) => {
    ExportCategoryRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.exportCategory, ExportCategoryResultSchema, request);
  },
  setCategoryOrder: (request) => {
    CategoryOrderRequestSchema.parse(request);
    return invoke(
      IPC_CHANNELS.setCategoryOrder,
      apiResultSchema(z.object({ orderedCount: z.number().int().nonnegative() })),
      request,
    );
  },
  getCategoryStyles: () =>
    bootstrapOrInvoke("categoryStyles", IPC_CHANNELS.getCategoryStyles, CategoryStylesResultSchema),
  setCategoryStyle: (request) => {
    SetCategoryStyleRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.setCategoryStyle, CategoryStylesResultSchema, request);
  },
  createGroup: (request) => {
    CreateGroupRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.createGroup, GroupResultSchema, request);
  },
  addGroupMembers: (request) => {
    AddGroupMembersRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.addGroupMembers, IdResultSchema, request);
  },
  removeGroupMembers: (request) => {
    RemoveGroupMembersRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.removeGroupMembers, GroupMemberRemovalResultSchema, request);
  },
  dissolveGroup: (request) => {
    DissolveGroupRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.dissolveGroup, IdResultSchema, request);
  },
  createCategory: (request) => {
    CreateCategoryRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.createCategory, PathResultSchema, request);
  },
  renameCategory: (request) => {
    RenameCategoryRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.renameCategory, PathResultSchema, request);
  },
  deleteCategory: (request) => {
    DeleteCategoryRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.deleteCategory, PathResultSchema, request);
  },
  moveCategory: (request) => {
    MoveCategoryRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.moveCategory, PathResultSchema, request);
  },
  moveItem: (request) => {
    MoveItemRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.moveItem, PathResultSchema, request);
  },
  moveItems: (request) => {
    MoveItemsRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.moveItems, PathsResultSchema, request);
  },
  recycleItem: (request) => {
    RecycleRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.recycleItem, IdResultSchema, request);
  },
  recycleItems: (request) => {
    RecycleBatchRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.recycleItems, IdsResultSchema, request);
  },
  restoreItem: (request) => {
    RestoreRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.restoreItem, PathResultSchema, request);
  },
  deleteRecycleItems: (request) => {
    DeleteRecycleItemsRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.deleteRecycleItems, DeletedIdsResultSchema, request);
  },
  emptyRecycle: (request) => {
    EmptyRecycleRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.emptyRecycle, RemovedResultSchema, request);
  },
  listRecycle: () =>
    bootstrapOrInvoke("recycle", IPC_CHANNELS.listRecycle, RecycleListResultSchema),
  enableItem: (request) => {
    InstallRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.enableItem, InstalledResultSchema, request);
  },
  disableItem: (request) => {
    InstallRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.disableItem, RemovedResultSchema, request);
  },
  enableItems: (request) => {
    InstallBatchRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.enableItems, InstalledResultSchema, request);
  },
  disableItems: (request) => {
    InstallBatchRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.disableItems, RemovedResultSchema, request);
  },
  listPresets: () => bootstrapOrInvoke("presets", IPC_CHANNELS.presetsList, PresetListResultSchema),
  createPreset: (request) => {
    CreatePresetRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.presetsCreate, PresetResultSchema, request);
  },
  renamePreset: (request) => {
    RenamePresetRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.presetsRename, PresetResultSchema, request);
  },
  deletePreset: (request) => {
    DeletePresetRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.presetsDelete, PresetDeleteResultSchema, request);
  },
  addItemsToPreset: (request) => {
    AddItemsToPresetRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.presetsAddItems, PresetResultSchema, request);
  },
  installPreset: (request) => {
    InstallPresetRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.presetsInstall, PresetInstallResultValueSchema, request);
  },
  getGameDirectory: () =>
    bootstrapOrInvoke("gameDirectory", IPC_CHANNELS.getGameDirectory, GameDirectoryResultSchema),
  selectGameDirectory: () => invoke(IPC_CHANNELS.selectGameDirectory, GameDirectoryResultSchema),
  setGameDirectory: (request) => {
    SetGameDirectoryRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.setGameDirectory, GameDirectoryResultSchema, request);
  },
  getPatchLibraryDirectory: () =>
    bootstrapOrInvoke(
      "patchLibraryDirectory",
      IPC_CHANNELS.getPatchLibraryDirectory,
      PatchLibraryDirectoryResultSchema,
    ),
  selectPatchLibraryDirectory: () =>
    invoke(IPC_CHANNELS.selectPatchLibraryDirectory, PatchLibraryDirectoryResultSchema),
  setPatchLibraryDirectory: (request) => {
    SetPatchLibraryDirectoryRequestSchema.parse(request);
    return invoke(
      IPC_CHANNELS.setPatchLibraryDirectory,
      PatchLibraryDirectoryResultSchema,
      request,
    );
  },
  getWallpaperEngineDirectory: () =>
    bootstrapOrInvoke(
      "wallpaperEngineDirectory",
      IPC_CHANNELS.getWallpaperEngineDirectory,
      WallpaperEngineDirectoryResultSchema,
    ),
  selectWallpaperEngineDirectory: () =>
    invoke(IPC_CHANNELS.selectWallpaperEngineDirectory, WallpaperEngineDirectoryResultSchema),
  setWallpaperEngineDirectory: (request) => {
    SetWallpaperEngineDirectoryRequestSchema.parse(request);
    return invoke(
      IPC_CHANNELS.setWallpaperEngineDirectory,
      WallpaperEngineDirectoryResultSchema,
      request,
    );
  },
  setPatchTool: (request) => {
    SetPatchToolRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.setPatchTool, PatchToolsResultSchema, request);
  },
  getPatchTools: () =>
    bootstrapOrInvoke("patchTools", IPC_CHANNELS.getPatchTools, PatchToolsResultSchema),
  selectPatchTool: (request) => {
    SelectPatchToolRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.selectPatchTool, PatchToolsResultSchema, request);
  },
  openPatchWithTool: (request) => {
    OpenPatchWithToolRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.openPatchWithTool, OpenPatchResultSchema, request);
  },
  openExternalUrl: (request) => {
    OpenExternalUrlRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.openExternalUrl, WindowActionResultSchema, request);
  },
  windowControls: {
    getState: () =>
      bootstrapOrInvoke("windowState", IPC_CHANNELS.getWindowState, WindowStateResultSchema),
    minimize: () => invoke(IPC_CHANNELS.minimizeWindow, WindowActionResultSchema),
    toggleMaximize: () => invoke(IPC_CHANNELS.toggleMaximizeWindow, WindowStateResultSchema),
    close: () => invoke(IPC_CHANNELS.closeWindow, WindowActionResultSchema),
    subscribeState: (listener) => {
      const handleStateChange = (_event: IpcRendererEvent, value: unknown): void => {
        const parsed = WindowStateSchema.safeParse(value);
        if (parsed.success) listener(parsed.data);
      };
      ipcRenderer.on(IPC_CHANNELS.windowStateChanged, handleStateChange);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.windowStateChanged, handleStateChange);
    },
  },
  getRecoveryState: () =>
    bootstrapOrInvoke("recovery", IPC_CHANNELS.getRecoveryState, RecoveryStateResultSchema),
  getPreviewState: () => invoke(IPC_CHANNELS.getPreviewState, PreviewListResultSchema),
  selectItemPreview: (request) => {
    SelectItemPreviewRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.selectItemPreview, PreviewResultSchema, request);
  },
  getAppearance: () =>
    bootstrapOrInvoke("appearance", IPC_CHANNELS.getAppearance, AppearanceResultSchema),
  updateAppearance: (request) => {
    UpdateAppearanceRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.updateAppearance, AppearanceUpdateResultSchema, request);
  },
  importWallpaper: (request) => {
    WallpaperSlotRequestSchema.parse({ slot: request.slot });
    return invoke(IPC_CHANNELS.importWallpaper, AppearanceResultSchema, request);
  },
  activateWallpaper: (request) => {
    WallpaperSlotRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.activateWallpaper, AppearanceResultSchema, request);
  },
  deleteWallpaper: (request) => {
    WallpaperSlotRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.deleteWallpaper, AppearanceResultSchema, request);
  },
  listDynamicWallpapers: () =>
    invoke(IPC_CHANNELS.listDynamicWallpapers, DynamicWallpaperListResultSchema),
  setDynamicWallpaper: (request) => {
    SetDynamicWallpaperRequestSchema.parse(request);
    return invoke(IPC_CHANNELS.setDynamicWallpaper, AppearanceResultSchema, request);
  },
  update: {
    check: () => invoke(IPC_CHANNELS.checkUpdate, UpdateCheckResultValueSchema),
    download: () => invoke(IPC_CHANNELS.downloadUpdate, WindowActionResultSchema),
    install: () => invoke(IPC_CHANNELS.installUpdate, WindowActionResultSchema),
    subscribe: (listener) => {
      const handleUpdateEvent = (_event: IpcRendererEvent, value: unknown): void => {
        const parsed = UpdateEventSchema.safeParse(value);
        if (parsed.success) listener(parsed.data);
      };
      ipcRenderer.on(IPC_CHANNELS.updateEvent, handleUpdateEvent);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.updateEvent, handleUpdateEvent);
    },
  },
  subscribeLibraryChanges: (listener) => {
    const handleLibraryChange = (_event: IpcRendererEvent, value: unknown): void => {
      const parsed = LibraryChangedEventSchema.safeParse(value);
      if (parsed.success) listener(parsed.data);
    };
    ipcRenderer.on(IPC_CHANNELS.libraryChanged, handleLibraryChange);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.libraryChanged, handleLibraryChange);
  },
} satisfies DnfApi;

contextBridge.exposeInMainWorld("dnf", api);
