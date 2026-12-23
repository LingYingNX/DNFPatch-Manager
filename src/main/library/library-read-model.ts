import type { ManagedImageAssets, ManagedImageError } from "../../core/assets/managed-image-assets";
import type { VirtualGroupService } from "../../core/groups/group-service";
import { listLiveGroupMembers } from "../../core/groups/live-group-members";
import { readInstallationState } from "../../core/install/installation-state";
import type { CategoryOrderService } from "../../core/library/category-order-service";
import { type LibraryScanError, scanCategory, scanGroup } from "../../core/library/scanner";
import type { PreviewService } from "../../core/previews/preview-service";
import type { AtomicJsonStore, StateStoreError } from "../../core/state/atomic-json-store";
import {
  emptyInstallationState,
  emptyPreviewState,
  type InstallationState,
} from "../../core/state/schemas";
import type { CategorySnapshot, GroupSnapshot } from "../../shared/library-dto";
import { err, ok, type Result } from "../../shared/result";
import type { LibraryRoot } from "../app-paths";
import {
  decorateGroupSnapshotWithInstallation,
  decorateGroupSnapshotWithPreviews,
  decorateSnapshotWithInstallation,
  decorateSnapshotWithPreviews,
} from "../ipc/decorate-snapshot";
import type { ScanCache } from "./scan-cache";
import type { ScanIndex, ScanIndexState } from "./scan-index";
import { collectMissingVideoPreviews, type VideoPreviewScheduler } from "./video-preview-scheduler";

export type LibraryReadError =
  | LibraryScanError
  | StateStoreError
  | ManagedImageError
  | { readonly code: "LIBRARY_IO" };

export type ScanCategoryViewRequest = {
  readonly includeDescendants: boolean;
  readonly relativePath: string;
};

export type LibraryReadModel = {
  readonly scanCategoryView: (
    request: ScanCategoryViewRequest,
  ) => Promise<Result<CategorySnapshot, LibraryReadError>>;
  readonly scanGroupView: (groupId: string) => Promise<Result<GroupSnapshot, LibraryReadError>>;
};

type LibraryReadModelOptions = {
  readonly categoryOrder: CategoryOrderService;
  readonly groups: VirtualGroupService;
  readonly installationStore: AtomicJsonStore<InstallationState>;
  readonly libraryRoot: LibraryRoot;
  readonly previewAssets: ManagedImageAssets;
  readonly previews: PreviewService;
  readonly readOnly: boolean;
  readonly scanCache: ScanCache;
  readonly scanIndex?: {
    readonly flat: ScanIndex;
    readonly tree: ScanIndex;
  };
  readonly videoPreviewScheduler: Pick<VideoPreviewScheduler, "schedule">;
};

export function createLibraryReadModel({
  categoryOrder,
  groups,
  installationStore,
  libraryRoot,
  previewAssets,
  previews,
  readOnly,
  scanCache,
  scanIndex,
  videoPreviewScheduler,
}: LibraryReadModelOptions): LibraryReadModel {
  return {
    async scanCategoryView(request) {
      const [savedOrders, installation, previewState, groupState] = await Promise.all([
        categoryOrder.getAll(),
        readInstallationState(installationStore),
        previews.read(),
        groups.list(),
      ]);
      if (!savedOrders.ok && !readOnly) return savedOrders;

      const groupsForScan = groupState.ok ? groupState.value : null;
      const savedOrdersValue = savedOrders.ok ? savedOrders.value : {};
      const scanKey = JSON.stringify({
        relativePath: request.relativePath,
        includeDescendants: request.includeDescendants,
        savedOrders: savedOrdersValue,
        groups: groupsForScan,
      });
      const rootIndex =
        request.relativePath === "" && scanIndex !== undefined
          ? request.includeDescendants
            ? scanIndex.tree
            : scanIndex.flat
          : null;
      const indexState: ScanIndexState = {
        groupsKey: JSON.stringify(groupsForScan),
        savedOrdersKey: JSON.stringify(savedOrdersValue),
      };
      const liveMemberPaths = new Map<string, readonly string[]>();
      const scanned = await scanCache.getOrLoad(scanKey, async () => {
        if (rootIndex !== null) {
          const restored = await rootIndex.load(indexState);
          if (restored !== null) return ok(restored);
        }
        const snapshotFingerprint = rootIndex === null ? null : await rootIndex.fingerprint();
        const result = await scanCategory(libraryRoot, request.relativePath, {
          includeDescendants: request.includeDescendants,
          savedOrders: savedOrdersValue,
          ...(groupsForScan === null ? {} : { groupsState: groupsForScan }),
          ...(groupsForScan === null ? { groups } : {}),
          liveMemberPaths,
        });
        if (rootIndex !== null && result.ok && !readOnly && snapshotFingerprint !== null) {
          void rootIndex.save(result.value, indexState, snapshotFingerprint).catch(() => undefined);
        }
        return result;
      });
      if (!scanned.ok) return scanned;
      if (!installation.ok && !readOnly) return installation;
      if (!previewState.ok && !readOnly) return previewState;
      if (!groupState.ok && !readOnly) return groupState;

      const groupMemberPaths = new Map<string, readonly string[]>();
      if (groupState.ok) {
        const resolvedMembers = await Promise.all(
          groupState.value.groups.map(async (group) => {
            const scannedMembers = liveMemberPaths.get(group.id);
            if (scannedMembers !== undefined) {
              return { groupId: group.id, members: scannedMembers, ok: true as const };
            }
            const liveMembers = await listLiveGroupMembers(libraryRoot, group);
            return liveMembers.ok
              ? {
                  groupId: group.id,
                  members: liveMembers.value.map((member) => member.relativePath),
                  ok: true as const,
                }
              : { ok: false as const };
          }),
        );
        for (const resolved of resolvedMembers) {
          if (!resolved.ok) return err({ code: "LIBRARY_IO" });
          groupMemberPaths.set(resolved.groupId, resolved.members);
        }
      }

      const missingPreviews = collectMissingVideoPreviews(scanned.value.patches);
      videoPreviewScheduler.schedule(
        request.relativePath === ""
          ? missingPreviews.filter((relativePath) => !relativePath.includes("\\"))
          : missingPreviews,
      );

      const installed = decorateSnapshotWithInstallation(
        scanned.value,
        installation.ok ? installation.value.state : emptyInstallationState(),
        groupMemberPaths,
      );
      return decorateSnapshotWithPreviews(
        installed,
        previewState.ok ? previewState.value : emptyPreviewState(),
        previewAssets,
      );
    },

    async scanGroupView(groupId) {
      const [groupState, installation, previewState] = await Promise.all([
        groups.list(),
        readInstallationState(installationStore),
        previews.read(),
      ]);
      const scanned = groupState.ok
        ? await scanCache.getOrLoad(
            JSON.stringify({ kind: "group", groupId, groups: groupState.value }),
            () => scanGroup(libraryRoot, groupId, { groups }),
          )
        : await scanGroup(libraryRoot, groupId, { groups });
      if (!scanned.ok) return scanned;
      if (!installation.ok && !readOnly) return installation;
      if (!previewState.ok && !readOnly) return previewState;

      const installed = decorateGroupSnapshotWithInstallation(
        scanned.value,
        installation.ok ? installation.value.state : emptyInstallationState(),
      );
      return decorateGroupSnapshotWithPreviews(
        installed,
        previewState.ok ? previewState.value : emptyPreviewState(),
        previewAssets,
      );
    },
  };
}
