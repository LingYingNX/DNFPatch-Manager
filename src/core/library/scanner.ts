import type { BigIntStats, Stats } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { win32 } from "node:path";
import type { LibraryRoot } from "../../main/app-paths";
import type {
  CategorySnapshot,
  ChildCategory,
  GroupItem,
  GroupSnapshot,
  PatchItem,
} from "../../shared/library-dto";
import { isLibraryPatchPath, isVideoPatchPath } from "../../shared/library-patch-extensions";
import { pathKey } from "../../shared/path-key";
import { err, ok, type Result } from "../../shared/result";
import { isNotFoundError } from "../filesystem/path-exists";
import type { VirtualGroupService, VirtualGroupServiceError } from "../groups/group-service";
import type { VirtualGroup, VirtualGroupsState } from "../groups/group-state";
import { type LibraryPathError, resolveLibraryPath } from "../paths/library-path";
import { readGroupMarker } from "./group-marker";
import {
  findMatchingPreview,
  LIBRARY_IMAGE_PREVIEW_EXTENSIONS,
  LIBRARY_VIDEO_PREVIEW_EXTENSIONS,
  libraryPreviewUrl,
} from "./library-preview";

export type LibraryScanError =
  | LibraryPathError
  | VirtualGroupServiceError
  | { readonly code: "SCAN_IO"; readonly relativePath: string };

export type ScanCategoryOptions = {
  readonly includeDescendants?: boolean;
  readonly savedOrders?: Readonly<Record<string, readonly string[]>>;
  readonly groups?: VirtualGroupService;
  readonly groupsState?: VirtualGroupsState;
};

function byName<T extends { readonly name: string }>(left: T, right: T): number {
  return left.name.localeCompare(right.name, "zh-CN");
}

function byRelativePath<T extends { readonly relativePath: string }>(left: T, right: T): number {
  return left.relativePath.localeCompare(right.relativePath, "zh-CN");
}

function orderCategories(
  categories: readonly ChildCategory[],
  savedOrder: readonly string[],
): ChildCategory[] {
  const positions = new Map(savedOrder.map((path, index) => [path, index]));
  return [...categories].sort((left, right) => {
    const leftPosition = positions.get(left.relativePath);
    const rightPosition = positions.get(right.relativePath);
    if (leftPosition !== undefined && rightPosition !== undefined) {
      return leftPosition - rightPosition;
    }
    if (leftPosition !== undefined) {
      return -1;
    }
    if (rightPosition !== undefined) {
      return 1;
    }
    return byName(left, right);
  });
}

type DirectoryPreviewMaps = {
  readonly images: ReadonlyMap<string, string>;
  readonly videos: ReadonlyMap<string, string>;
};

/** 一次遍历建立同目录预览索引，避免每个补丁都线性扫一遍文件名。 */
function buildPreviewMaps(fileNames: readonly string[]): DirectoryPreviewMaps {
  const images = new Map<string, string>();
  const videos = new Map<string, string>();
  for (const name of fileNames) {
    const extension = win32.extname(name).toLocaleLowerCase();
    const baseName = win32.basename(name, win32.extname(name)).toLocaleLowerCase();
    if (LIBRARY_IMAGE_PREVIEW_EXTENSIONS.has(extension)) {
      if (!images.has(baseName)) images.set(baseName, name);
      continue;
    }
    if (LIBRARY_VIDEO_PREVIEW_EXTENSIONS.has(extension) && !videos.has(baseName)) {
      videos.set(baseName, name);
    }
  }
  return { images, videos };
}
async function scanPatchFiles(
  directory: string,
  relativePath: string,
  fileNames: readonly string[],
  excludedRelativePaths: ReadonlySet<string> = new Set(),
  includedFileNames: readonly string[] | undefined = undefined,
): Promise<PatchItem[]> {
  const availableNames = new Set(fileNames.map(pathKey));
  const previews = buildPreviewMaps(fileNames);
  const patchNames = (includedFileNames ?? fileNames).filter(
    (name) =>
      isLibraryPatchPath(name) &&
      (includedFileNames === undefined || availableNames.has(pathKey(name))) &&
      !excludedRelativePaths.has(pathKey(win32.join(relativePath, name))),
  );
  const items = await Promise.all(
    patchNames.map(async (name): Promise<PatchItem | null> => {
      let metadata: Stats;
      try {
        metadata = await stat(win32.join(directory, name));
      } catch (error) {
        if (isNotFoundError(error)) return null;
        throw error;
      }
      const baseName = win32.basename(name, win32.extname(name)).toLocaleLowerCase();
      const preview = previews.images.get(baseName) ?? null;
      const previewRelativePath = preview === null ? null : win32.join(relativePath, preview);
      let previewMetadata: BigIntStats | null = null;
      if (preview !== null) {
        try {
          previewMetadata = await stat(win32.join(directory, preview), { bigint: true });
        } catch (error) {
          if (!isNotFoundError(error)) throw error;
        }
      }

      const videoName = isVideoPatchPath(name) ? (previews.videos.get(baseName) ?? null) : null;
      // The hover MP4 sits in the same directory as its BK2 patch.
      const videoRelativePath = videoName === null ? null : win32.join(relativePath, videoName);
      const videoMetadata =
        videoName === null
          ? null
          : await stat(win32.join(directory, videoName), { bigint: true }).catch(() => null);

      return {
        kind: "patch",
        name,
        relativePath: win32.join(relativePath, name),
        previewRelativePath,
        previewUrl:
          previewRelativePath === null || previewMetadata === null
            ? null
            : libraryPreviewUrl(previewRelativePath, previewMetadata.mtimeNs),
        videoPreviewUrl:
          videoRelativePath === null || videoMetadata === null
            ? null
            : libraryPreviewUrl(videoRelativePath, videoMetadata.mtimeNs),
        size: metadata.size,
        modifiedAt: metadata.mtime.toISOString(),
        enabled: false,
      };
    }),
  );
  return items.filter((item): item is PatchItem => item !== null);
}

function virtualGroupItem(group: VirtualGroup, patchCount: number): GroupItem {
  return {
    kind: "group",
    id: group.id,
    name: group.name,
    categoryRelativePath: group.categoryRelativePath,
    relativePath: group.categoryRelativePath,
    previewRelativePath: null,
    previewUrl: null,
    patchCount,
    createdAt: group.createdAt,
    enabled: false,
  };
}

async function scanGroupItem(
  directory: string,
  relativePath: string,
  marker: Awaited<ReturnType<typeof readGroupMarker>>,
): Promise<GroupItem> {
  if (marker === null) {
    throw new Error("Group marker is required");
  }
  const groupEntries = await readdir(directory, { withFileTypes: true });
  const groupFileNames = groupEntries
    .filter((candidate) => candidate.isFile())
    .map((candidate) => candidate.name);
  const groupPreview = findMatchingPreview(groupFileNames, marker.displayName);
  const patchCount = groupEntries.filter(
    (candidate) => candidate.isFile() && isLibraryPatchPath(candidate.name),
  ).length;
  return {
    kind: "group",
    id: marker.id,
    name: marker.displayName,
    relativePath,
    previewRelativePath: groupPreview === null ? null : win32.join(relativePath, groupPreview),
    previewUrl: null,
    patchCount,
    createdAt: marker.createdAt,
    enabled: false,
  };
}

type CategoryNodeScan = {
  readonly child: ChildCategory;
  readonly ownPatches: readonly PatchItem[];
  readonly ownGroups: readonly GroupItem[];
  readonly descendantPatches: readonly PatchItem[];
  readonly descendantGroups: readonly GroupItem[];
  readonly descendantPatchCount: number;
};

function liveGroupMemberCount(group: VirtualGroup, availableFileKeys: ReadonlySet<string>): number {
  return group.memberRelativePaths.filter((member) => availableFileKeys.has(pathKey(member)))
    .length;
}

/**
 * 一次遍历同时产出「分类树节点」与「递归补丁/组列表」。
 * 旧实现用 scanCategoryTree 与 scanDescendantItems 各走一遍目录，两套计数已经漂移。
 */
async function scanCategoryNode(
  libraryRoot: LibraryRoot,
  relativePath: string,
  savedOrders: Readonly<Record<string, readonly string[]>>,
  groupsByCategory: ReadonlyMap<string, readonly VirtualGroup[]>,
  includeDescendantItems: boolean,
  allowMissing: boolean,
): Promise<Result<CategoryNodeScan, LibraryScanError>> {
  const categoryPath = resolveLibraryPath(libraryRoot, relativePath);
  if (!categoryPath.ok) return categoryPath;

  try {
    const entries = await readdir(categoryPath.value, { withFileTypes: true });
    const fileNames = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
    const virtualGroups = groupsByCategory.get(pathKey(relativePath)) ?? [];
    const availableFileKeys = new Set(
      fileNames.map((fileName) => pathKey(win32.join(relativePath, fileName))),
    );
    const groupedMembers = new Set(
      virtualGroups.flatMap((group) => group.memberRelativePaths.map((member) => pathKey(member))),
    );
    const ownPatches = await scanPatchFiles(
      categoryPath.value,
      relativePath,
      fileNames,
      groupedMembers,
    );
    const ownGroups: GroupItem[] = [];
    let virtualMemberCount = 0;
    for (const group of virtualGroups) {
      const memberCount = liveGroupMemberCount(group, availableFileKeys);
      virtualMemberCount += memberCount;
      ownGroups.push(virtualGroupItem(group, memberCount));
    }

    const childScans: CategoryNodeScan[] = [];
    let groupedPatchCount = 0;
    for (const entry of entries.filter((candidate) => candidate.isDirectory())) {
      const directory = win32.join(categoryPath.value, entry.name);
      const childRelativePath = win32.join(relativePath, entry.name);
      const marker = await readGroupMarker(directory);
      if (marker !== null) {
        let group: GroupItem;
        try {
          group = await scanGroupItem(directory, childRelativePath, marker);
        } catch (error) {
          if (isNotFoundError(error)) continue;
          throw error;
        }
        groupedPatchCount += group.patchCount;
        ownGroups.push(group);
        continue;
      }
      const child = await scanCategoryNode(
        libraryRoot,
        childRelativePath,
        savedOrders,
        groupsByCategory,
        includeDescendantItems,
        true,
      );
      if (!child.ok) return child;
      childScans.push(child.value);
    }

    const groupCount = ownGroups.length;
    return ok({
      child: {
        name: win32.basename(relativePath),
        relativePath,
        patchCount: ownPatches.length + virtualMemberCount + groupedPatchCount,
        ...(groupCount === 0 ? {} : { groupCount }),
        childCategories: orderCategories(
          childScans.map((scan) => scan.child),
          savedOrders[relativePath] ?? [],
        ),
      },
      ownPatches,
      ownGroups,
      descendantPatches: includeDescendantItems
        ? childScans.flatMap((scan) => [...scan.ownPatches, ...scan.descendantPatches])
        : [],
      descendantGroups: includeDescendantItems
        ? childScans.flatMap((scan) => [...scan.ownGroups, ...scan.descendantGroups])
        : [],
      descendantPatchCount: childScans.reduce(
        (count, scan) => count + scan.child.patchCount + scan.descendantPatchCount,
        0,
      ),
    });
  } catch (error) {
    if (allowMissing && isNotFoundError(error)) {
      return ok({
        child: {
          name: win32.basename(relativePath),
          relativePath,
          patchCount: 0,
          childCategories: [],
        },
        ownPatches: [],
        ownGroups: [],
        descendantPatches: [],
        descendantGroups: [],
        descendantPatchCount: 0,
      });
    }
    if (error instanceof Error) return err({ code: "SCAN_IO", relativePath });
    throw error;
  }
}

export async function scanCategory(
  libraryRoot: LibraryRoot,
  relativePath: string,
  options: ScanCategoryOptions = {},
): Promise<Result<CategorySnapshot, LibraryScanError>> {
  const includeDescendants = options.includeDescendants ?? false;
  const savedOrders = options.savedOrders ?? {};
  let groups: readonly VirtualGroup[] = [];
  if (options.groupsState !== undefined) {
    groups = options.groupsState.groups;
  } else if (options.groups !== undefined) {
    const state = await options.groups.list();
    if (!state.ok) return state;
    groups = state.value.groups;
  }

  const groupsByCategory = new Map<string, VirtualGroup[]>();
  for (const group of groups) {
    const categoryKey = pathKey(group.categoryRelativePath);
    const existing = groupsByCategory.get(categoryKey);
    if (existing === undefined) {
      groupsByCategory.set(categoryKey, [group]);
    } else {
      existing.push(group);
    }
  }

  const scanned = await scanCategoryNode(
    libraryRoot,
    relativePath,
    savedOrders,
    groupsByCategory,
    includeDescendants,
    false,
  );
  if (!scanned.ok) return scanned;
  const {
    child,
    ownPatches,
    ownGroups,
    descendantPatches,
    descendantGroups,
    descendantPatchCount,
  } = scanned.value;

  return ok({
    relativePath,
    patchCount: child.patchCount + (includeDescendants ? descendantPatchCount : 0),
    patches: includeDescendants
      ? [...ownPatches, ...descendantPatches].sort(byRelativePath)
      : [...ownPatches].sort(byName),
    groups: includeDescendants
      ? [...ownGroups, ...descendantGroups].sort(byName)
      : [...ownGroups].sort(byName),
    childCategories: [...child.childCategories],
  });
}

export async function scanGroup(
  libraryRoot: LibraryRoot,
  groupId: string,
  options: { readonly groups: VirtualGroupService },
): Promise<Result<GroupSnapshot, LibraryScanError>> {
  const group = await options.groups.get(groupId);
  if (!group.ok) return group;
  const category = resolveLibraryPath(libraryRoot, group.value.categoryRelativePath);
  if (!category.ok) return category;

  try {
    const entries = await readdir(category.value, { withFileTypes: true });
    const fileNames = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
    const availableFileKeys = new Set(
      fileNames.map((fileName) => pathKey(win32.join(group.value.categoryRelativePath, fileName))),
    );
    const memberNames = group.value.memberRelativePaths
      .filter((member) => availableFileKeys.has(pathKey(member)))
      .map((member) => win32.basename(member))
      .filter(isLibraryPatchPath);
    const patches = await scanPatchFiles(
      category.value,
      group.value.categoryRelativePath,
      fileNames,
      new Set(),
      memberNames,
    );
    return ok({
      group: virtualGroupItem(group.value, patches.length),
      patches,
    });
  } catch (error) {
    if (error instanceof Error) {
      return err({ code: "SCAN_IO", relativePath: group.value.categoryRelativePath });
    }
    throw error;
  }
}
