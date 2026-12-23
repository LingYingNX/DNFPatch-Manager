import { useCallback, useEffect, useRef, useState } from "react";
import type { DnfApi } from "../../shared/ipc-contracts";
import type { CategorySnapshot, ChildCategory } from "../../shared/library-dto";
import type { NavigationSelection, ViewMode } from "../workspace/model";
import { workspaceItemKey, workspaceItemReference } from "../workspace/model";
import { useAppearance } from "../workspace/useAppearance";
import { useAppUpdate } from "../workspace/useAppUpdate";
import { useDirectorySettings } from "../workspace/useDirectorySettings";
import { useItemSelection } from "../workspace/useItemSelection";
import { useLoadedComponent } from "../workspace/useLoadedComponent";
import { usePatchTools } from "../workspace/usePatchTools";
import { usePresets } from "../workspace/usePresets";
import { useRecoveryState } from "../workspace/useRecoveryState";
import { useWorkspace } from "../workspace/useWorkspace";
import { useWorkspaceOperations } from "../workspace/useWorkspaceOperations";
import type { CategoryDialog } from "./CategoryDialogs";
import { CategorySidebar } from "./CategorySidebar";
import { DynamicWallpaperLayer } from "./DynamicWallpaperLayer";
import { ItemWorkspace, type MoveTarget } from "./ItemWorkspace";
import type { OperationDialog } from "./OperationDialogs";
import type { PresetDialog } from "./PresetDialogs";
import { Toast } from "./primitives";
import { SidebarResizeHandle } from "./SidebarResizeHandle";
import { WindowTitleBar } from "./WindowTitleBar";

type SettingsDialogComponent = typeof import("./SettingsDialog")["SettingsDialog"];
type AppearanceDialogComponent = typeof import("./AppearanceDialog")["AppearanceDialog"];
type RecycleBinWorkspaceComponent = typeof import("./RecycleBinWorkspace")["RecycleBinWorkspace"];
type PresetWorkspaceComponent = typeof import("./PresetWorkspace")["PresetWorkspace"];
type CategoryDialogsComponent = typeof import("./CategoryDialogs")["CategoryDialogs"];
type OperationDialogsComponent = typeof import("./OperationDialogs")["OperationDialogs"];
type PresetDialogsComponent = typeof import("./PresetDialogs")["PresetDialogs"];

const loadSettingsDialog = async (): Promise<SettingsDialogComponent> =>
  (await import("./SettingsDialog")).SettingsDialog;
const loadAppearanceDialog = async (): Promise<AppearanceDialogComponent> =>
  (await import("./AppearanceDialog")).AppearanceDialog;
const loadRecycleBinWorkspace = async (): Promise<RecycleBinWorkspaceComponent> =>
  (await import("./RecycleBinWorkspace")).RecycleBinWorkspace;
const loadPresetWorkspace = async (): Promise<PresetWorkspaceComponent> =>
  (await import("./PresetWorkspace")).PresetWorkspace;
const loadCategoryDialogs = async (): Promise<CategoryDialogsComponent> =>
  (await import("./CategoryDialogs")).CategoryDialogs;
const loadOperationDialogs = async (): Promise<OperationDialogsComponent> =>
  (await import("./OperationDialogs")).OperationDialogs;
const loadPresetDialogs = async (): Promise<PresetDialogsComponent> =>
  (await import("./PresetDialogs")).PresetDialogs;

type WorkspaceAppProps = {
  readonly client: DnfApi | undefined;
};

const DEFAULT_SIDEBAR_WIDTH = 232;
const MINIMUM_SIDEBAR_WIDTH = 200;
const MAXIMUM_SIDEBAR_WIDTH = 520;

function moveTargets(snapshot: CategorySnapshot | null): readonly MoveTarget[] {
  if (snapshot === null) {
    return [];
  }
  const mapTargets = (categories: readonly ChildCategory[]): readonly MoveTarget[] =>
    categories.map((category) => ({
      children: mapTargets(category.childCategories),
      label: category.name,
      relativePath: category.relativePath,
    }));
  return mapTargets(snapshot.childCategories);
}

export function WorkspaceApp({ client }: WorkspaceAppProps): React.JSX.Element {
  const [navigation, setNavigation] = useState<NavigationSelection>({ kind: "all" });
  const [libraryRevision, setLibraryRevision] = useState(0);
  const workspaceScope =
    navigation.kind === "category"
      ? "category"
      : navigation.kind === "group"
        ? "group"
        : navigation.kind === "uncategorized"
          ? "uncategorized"
          : "all";
  const activeGroupId = navigation.kind === "group" ? navigation.groupId : null;
  const workspace = useWorkspace(
    client,
    activeGroupId === null
      ? { libraryRevision, scope: workspaceScope }
      : { groupId: activeGroupId, libraryRevision, scope: workspaceScope },
  );
  const directorySettings = useDirectorySettings(client);
  const patchTools = usePatchTools(client);
  const appUpdate = useAppUpdate(client);
  const selection = useItemSelection(workspace.visibleItems);
  const presets = usePresets(client, {
    refreshWorkspace: workspace.refresh,
    showNotice: workspace.showNotice,
  });
  const operations = useWorkspaceOperations({
    categoryPath: workspace.categoryPath,
    clearSelection: selection.clearSelection,
    client,
    refresh: workspace.refresh,
    refreshRecycle: workspace.refreshRecycle,
    selectedItems: selection.selectedItems,
    showNotice: workspace.showNotice,
  });
  const [activeDialog, setActiveDialog] = useState<OperationDialog>(null);
  const [categoryDialog, setCategoryDialog] = useState<CategoryDialog>(null);
  const [categoryDeletePath, setCategoryDeletePath] = useState("");
  const [presetDialog, setPresetDialog] = useState<PresetDialog>(null);
  const [operationBusy, setOperationBusy] = useState(false);
  const [busyItemKeys, setBusyItemKeys] = useState<ReadonlySet<string>>(new Set());
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const notice = directorySettings.notice ?? patchTools.notice ?? workspace.notice;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const SettingsDialog = useLoadedComponent(loadSettingsDialog);
  const AppearanceDialog = useLoadedComponent(loadAppearanceDialog);
  const RecycleBinWorkspace = useLoadedComponent(loadRecycleBinWorkspace);
  const PresetWorkspace = useLoadedComponent(loadPresetWorkspace);
  const CategoryDialogs = useLoadedComponent(loadCategoryDialogs);
  const OperationDialogs = useLoadedComponent(loadOperationDialogs);
  const PresetDialogs = useLoadedComponent(loadPresetDialogs);
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const appearance = useAppearance(client, workspace.showNotice);
  const recovery = useRecoveryState(client);
  const [noticeLeaving, setNoticeLeaving] = useState(false);

  const leavingTimerRef = useRef<number | null>(null);

  const dismissNotice = useCallback((): void => {
    setNoticeLeaving(true);
    directorySettings.clearNotice();
    patchTools.clearNotice();
    workspace.showNotice(null);
    // 等 CSS 淡出过渡播完再卸载元素；重复触发时重置计时，卸载时统一清理。
    if (leavingTimerRef.current !== null) {
      window.clearTimeout(leavingTimerRef.current);
    }
    leavingTimerRef.current = window.setTimeout(() => {
      leavingTimerRef.current = null;
      setNoticeLeaving(false);
    }, 320);
  }, [directorySettings.clearNotice, patchTools.clearNotice, workspace.showNotice]);

  useEffect(
    () => () => {
      if (leavingTimerRef.current !== null) {
        window.clearTimeout(leavingTimerRef.current);
      }
    },
    [],
  );

  // 提示条 5 秒后带淡出动画消失；notice 变化（含手动关闭）都会重置计时。
  useEffect(() => {
    if (notice === null) {
      setNoticeLeaving(false);
      return;
    }
    const leavingTimer = window.setTimeout(dismissNotice, 5000);
    return () => {
      window.clearTimeout(leavingTimer);
    };
  }, [notice, dismissNotice]);

  useEffect(() => {
    if (navigation.kind === "category" && navigation.relativePath !== workspace.categoryPath) {
      setNavigation({ kind: "category", relativePath: workspace.categoryPath });
    }
  }, [navigation, workspace.categoryPath]);

  useEffect(() => {
    void workspace.refreshRecycle();
  }, [workspace.refreshRecycle]);

  const navigate = (next: NavigationSelection): void => {
    selection.clearSelection();
    setNavigation(next);
    workspace.setCategoryPath(
      next.kind === "category"
        ? next.relativePath
        : next.kind === "group"
          ? next.categoryRelativePath
          : "",
    );
  };

  // 离开补丁组时回到进入前的视图（全部 / 未分类 / 分类），而不是组所在分类。
  const exitGroupNavigation = (current: NavigationSelection): NavigationSelection =>
    current.kind === "group" ? current.returnTo : { kind: "category", relativePath: "" };

  useEffect(() => {
    if (client === undefined) return;
    return client.subscribeLibraryChanges((event) => {
      if (event.kind !== "patch-library-changed") return;
      setNavigation({ kind: "all" });
      workspace.setCategoryPath("");
      setLibraryRevision((revision) => revision + 1);
    });
  }, [client, workspace.setCategoryPath]);

  const itemWorkspace =
    navigation.kind === "community" ? (
      <main className="placeholder-workspace" aria-label="资源社区">
        <h2>待构建</h2>
      </main>
    ) : navigation.kind === "recycle" ? (
      RecycleBinWorkspace === null ? (
        <main className="placeholder-workspace" aria-label="正在加载回收站" />
      ) : (
        <RecycleBinWorkspace operations={operations} recycleEntries={workspace.recycleEntries} />
      )
    ) : navigation.kind === "presets" ? (
      PresetWorkspace === null ? (
        <main className="placeholder-workspace" aria-label="正在加载预设工作区" />
      ) : (
        <PresetWorkspace
          busyKey={presets.busyKey}
          loading={presets.loading}
          onDelete={(preset) => setPresetDialog({ kind: "delete", preset })}
          onToggle={(id, enabled) => void presets.setEnabled(id, enabled)}
          onRename={(preset) => setPresetDialog({ kind: "rename", preset })}
          presets={presets.presets}
          readOnly={recovery.readOnly}
          workspaceItems={workspace.items}
          workspaceLoading={workspace.loading}
        />
      )
    ) : (
      <ItemWorkspace
        categoryPath={workspace.categoryPath}
        enabledCounts={workspace.enabledCounts}
        enabledFilter={workspace.enabledFilter}
        includeDescendants={workspace.includeDescendants}
        items={workspace.items}
        loading={workspace.loading}
        onQueryChange={workspace.setQuery}
        onViewModeChange={setViewMode}
        onBoxSelect={selection.selectBox}
        onImportDropped={(files) => void workspace.importDroppedPatches(files)}
        onRevealSource={(relativePath) => void workspace.revealPatch(relativePath)}
        onStartPatchDrag={async (relativePaths) => {
          if (client === undefined) return;
          const result = await client.startPatchDrag({ relativePaths: [...relativePaths] });
          if (!result.ok) workspace.showNotice({ tone: "error", message: result.error.message });
        }}
        onOpenWithTool={(relativePath, toolId) => {
          if (client === undefined) return;
          void client.openPatchWithTool({ relativePath, toolId }).then((result) => {
            if (!result.ok) workspace.showNotice({ tone: "error", message: result.error.message });
          });
        }}
        patchToolPaths={patchTools.paths}
        onIncludeDescendantsChange={workspace.setIncludeDescendants}
        onEnabledFilterChange={workspace.setEnabledFilter}
        moveTargets={moveTargets(workspace.navigationSnapshot)}
        onDissolveGroup={() => {
          setOperationBusy(true);
          void operations.dissolveGroup().finally(() => setOperationBusy(false));
        }}
        onEnterGroup={(item) => {
          if (item.kind === "group" && navigation.kind !== "group") {
            navigate({
              kind: "group",
              categoryRelativePath: item.categoryRelativePath ?? item.relativePath,
              groupId: item.id,
              returnTo: navigation,
            });
          }
        }}
        onReturnFromGroup={
          navigation.kind === "group"
            ? () => {
                navigate(exitGroupNavigation(navigation));
              }
            : undefined
        }
        onSelectPreview={(item) => {
          if (client === undefined) return;
          void client
            .selectItemPreview(
              item.kind === "patch"
                ? { kind: "patch", relativePath: item.relativePath }
                : { kind: "group", groupId: item.id },
            )
            .then((result) => {
              if (result.ok && result.value.previewUrl !== null) void workspace.refresh();
              else if (!result.ok)
                workspace.showNotice({ tone: "error", message: result.error.message });
            });
        }}
        onSelect={selection.selectItem}
        selectedPaths={selection.selectedPaths}
        selectedItems={selection.selectedItems}
        operationBusy={operationBusy}
        busyItemKeys={busyItemKeys}
        query={workspace.query}
        onAddToPreset={() =>
          setPresetDialog({
            kind: "selection",
            items: selection.selectedItems.flatMap((item) =>
              item.kind === "patch"
                ? [{ kind: "patch" as const, relativePath: item.relativePath }]
                : [],
            ),
          })
        }
        onCreateGroup={() => {
          setOperationBusy(true);
          void operations.createGroup("自定义").finally(() => setOperationBusy(false));
        }}
        onAddGroupMembers={(groupId, patches) => {
          setOperationBusy(true);
          void operations.addGroupMembers(groupId, patches).finally(() => setOperationBusy(false));
        }}
        onRemoveFromGroup={
          activeGroupId === null
            ? undefined
            : () => {
                setOperationBusy(true);
                void operations
                  .removeGroupMembers(
                    activeGroupId,
                    selection.selectedItems.map(workspaceItemReference),
                  )
                  .then((result) => {
                    if (result?.dissolved === true) {
                      navigate(exitGroupNavigation(navigation));
                    }
                  })
                  .finally(() => setOperationBusy(false));
              }
        }
        onMove={() => setActiveDialog("move")}
        onMoveTo={(targetDirectoryRelativePath, items) => {
          setOperationBusy(true);
          void operations
            .moveItems(items, targetDirectoryRelativePath)
            .finally(() => setOperationBusy(false));
        }}
        onRecycle={() => {
          if (selection.selectedItems.some((item) => item.enabled)) {
            setActiveDialog("recycle");
            return;
          }
          setOperationBusy(true);
          void operations
            .recycle()
            .finally(() => {
              void workspace.refreshRecycle();
            })
            .finally(() => setOperationBusy(false));
        }}
        onRenameItem={(item, newName) => {
          const itemKey = workspaceItemKey(item);
          setBusyItemKeys((current) => new Set([...current, itemKey]));
          return operations.renameItem(item, newName).finally(() => {
            setBusyItemKeys((current) => {
              const next = new Set(current);
              next.delete(itemKey);
              return next;
            });
          });
        }}
        onSetItemEnabled={(item, enabled) => {
          // 单个开关的启用/停用只标记该卡片为忙碌，避免全局 busy 让所有开关闪烁。
          const itemKey = workspaceItemKey(item);
          setBusyItemKeys((current) => new Set([...current, itemKey]));
          void operations.setEnabledFor([item], enabled).finally(() => {
            setBusyItemKeys((current) => {
              const next = new Set(current);
              next.delete(itemKey);
              return next;
            });
          });
        }}
        onSetItemsEnabled={(items, enabled) => {
          // 批量入口标记全部涉及条目，同样不动全局 busy。
          const itemKeys = items.map(workspaceItemKey);
          setBusyItemKeys((current) => new Set([...current, ...itemKeys]));
          void operations.setEnabledFor(items, enabled).finally(() => {
            setBusyItemKeys((current) => {
              const next = new Set(current);
              for (const key of itemKeys) next.delete(key);
              return next;
            });
          });
        }}
        readOnly={recovery.readOnly}
        showDescendantToggle={navigation.kind !== "uncategorized" && navigation.kind !== "group"}
        visibleItems={workspace.visibleItems}
        viewMode={viewMode}
      />
    );

  const deletionTargetPath = categoryDeletePath || workspace.categoryPath;

  return (
    <div
      className="app-shell"
      data-read-only={recovery.readOnly}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as React.CSSProperties}
    >
      <DynamicWallpaperLayer wallpaper={appearance.wallpaper.dynamic} />
      <WindowTitleBar client={client} update={appUpdate} />
      {recovery.readOnly ? (
        <div className="recovery-banner" role="alert">
          状态文件损坏，当前为只读恢复模式。损坏文件：{recovery.files.join("；")}
        </div>
      ) : null}
      <div className="workspace-layout">
        <CategorySidebar
          categoryPath={workspace.categoryPath}
          client={client}
          navigation={navigation}
          onCreateCategoryAt={workspace.createCategoryAt}
          onDeleteCategory={(relativePath) => {
            setCategoryDeletePath(relativePath);
            // 先以未确认状态探测；目录里有任何内容（含预览图、子目录）时再弹确认。
            void workspace.deleteCategoryAt(relativePath, false).then((outcome) => {
              if (outcome === "needs-confirm") setCategoryDialog("delete");
            });
          }}
          onExportCategory={(relativePath) => {
            if (client === undefined) return;
            void client
              .exportCategory({ relativePath })
              .then((result) => {
                if (!result.ok) {
                  workspace.showNotice({ tone: "error", message: result.error.message });
                  return;
                }
                if (result.value.canceled) return;
                workspace.showNotice(
                  result.value.exportedCount === 0
                    ? { tone: "info", message: "该文件夹下没有可导出的补丁。" }
                    : {
                        tone: "success",
                        message: `已导出 ${result.value.exportedCount} 个补丁到「${result.value.folderName}」。`,
                      },
                );
              })
              .catch(() => {
                workspace.showNotice({ tone: "error", message: "导出补丁失败。" });
              });
          }}
          onAppearance={() => setAppearanceOpen(true)}
          onRecycleBin={() => {
            navigate({ kind: "recycle" });
          }}
          onSettings={() => setSettingsOpen(true)}
          onMoveCategory={(request) => void workspace.moveCategory(request)}
          onMoveItems={(targetRelativePath, items) => {
            setOperationBusy(true);
            void operations
              .moveItems(items, targetRelativePath)
              .finally(() => setOperationBusy(false));
          }}
          onReorder={(parentPath, paths) => void workspace.setCategoryOrder(parentPath, paths)}
          onRenameCategoryAt={workspace.renameCategoryAt}
          presetCount={presets.presets.length}
          readOnly={recovery.readOnly}
          recycleCount={workspace.recycleEntries.length}
          onSelect={(relativePath) => navigate({ kind: "category", relativePath })}
          onSelectNavigation={navigate}
          snapshot={workspace.navigationSnapshot}
        />
        <SidebarResizeHandle
          maximumWidth={MAXIMUM_SIDEBAR_WIDTH}
          minimumWidth={MINIMUM_SIDEBAR_WIDTH}
          onChange={(width) =>
            setSidebarWidth(
              Math.min(MAXIMUM_SIDEBAR_WIDTH, Math.max(MINIMUM_SIDEBAR_WIDTH, Math.round(width))),
            )
          }
          width={sidebarWidth}
        />
        {itemWorkspace}
      </div>
      {OperationDialogs === null ? null : (
        <OperationDialogs
          active={activeDialog}
          navigationSnapshot={workspace.navigationSnapshot}
          onClose={() => setActiveDialog(null)}
          operations={operations}
          selectedItems={selection.selectedItems}
        />
      )}
      {CategoryDialogs === null ? null : (
        <CategoryDialogs
          active={categoryDialog}
          categoryPath={deletionTargetPath}
          deleteCategory={async () =>
            (await workspace.deleteCategoryAt(deletionTargetPath, true)) === "deleted"
          }
          onClose={() => setCategoryDialog(null)}
          renameCategory={workspace.renameCategory}
        />
      )}
      {PresetDialogs === null ? null : (
        <PresetDialogs
          active={presetDialog}
          onAddItems={presets.addItems}
          onClose={() => setPresetDialog(null)}
          onCreate={presets.create}
          onDelete={presets.remove}
          onRename={presets.rename}
          presets={presets.presets}
        />
      )}
      {settingsOpen && SettingsDialog !== null ? (
        <SettingsDialog
          currentVersion={client?.appInfo.version ?? "1.3.4"}
          directorySettings={directorySettings}
          onClose={() => setSettingsOpen(false)}
          onOpenExternalUrl={(url) => {
            if (client === undefined) return;
            void client.openExternalUrl({ url }).then((result) => {
              if (!result.ok)
                workspace.showNotice({ tone: "error", message: result.error.message });
            });
          }}
          patchTools={patchTools}
          update={appUpdate}
        />
      ) : null}
      {appearanceOpen && AppearanceDialog !== null ? (
        <AppearanceDialog
          appearance={appearance.appearance}
          busy={appearance.busy}
          dynamicWallpapers={{
            list: appearance.dynamicWallpapers,
            loading: appearance.dynamicWallpapersLoading,
          }}
          onActivateWallpaper={(slot) => void appearance.activateWallpaper(slot)}
          onClose={() => setAppearanceOpen(false)}
          onDeleteWallpaper={(slot) => void appearance.deleteWallpaper(slot)}
          onImportWallpaper={(slot) => void appearance.importWallpaper(slot)}
          onLoadDynamicWallpapers={appearance.loadDynamicWallpapers}
          onSetDynamicWallpaper={(id) => void appearance.setDynamicWallpaper(id)}
          onUpdate={(next) => void appearance.update(next)}
          wallpaper={appearance.wallpaper}
        />
      ) : null}
      {notice === null ? null : (
        <div className="toast-viewport">
          <Toast data-leaving={noticeLeaving} onClose={dismissNotice} tone={notice.tone}>
            {notice.message}
          </Toast>
        </div>
      )}
    </div>
  );
}
