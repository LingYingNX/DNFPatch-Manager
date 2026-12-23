import type { BigIntStats, Dirent, Stats } from "node:fs";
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
import { listLiveGroupMembers } from "../groups/live-group-members";
import { type LibraryPathError, resolveLibraryPath } from "../paths/library-path";
import { GROUP_MARKER_FILE_NAME, readGroupMarker } from "./group-marker";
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
  /** 可选输出：扫描时已算出的虚拟组 live 成员相对路径，供装饰阶段复用。 */
  readonly liveMemberPaths?: Map<string, readonly string[]>;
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
      const baseName = win32.basename(name, win32.extname(name)).toLocaleLowerCase();
      const preview = previews.images.get(baseName) ?? null;
      const videoName = isVideoPatchPath(name) ? (previews.videos.get(baseName) ?? null) : null;
      const [patchStat, previewStat, videoStat] = await Promise.all([
        settle(stat(win32.join(directory, name))),
        preview === null
          ? Promise.resolve(null)
          : settle(stat(win32.join(directory, preview), { bigint: true })),
        videoName === null
          ? Promise.resolve(null)
          : settle(stat(win32.join(directory, videoName), { bigint: true })),
      ]);
      if (!patchStat.ok) {
        if (isNotFoundError(patchStat.error)) return null;
        throw patchStat.error;
      }
      const metadata: Stats = patchStat.value;
      if (previewStat !== null && !previewStat.ok && !isNotFoundError(previewStat.error)) {
        throw previewStat.error;
      }
      const previewMetadata: BigIntStats | null = previewStat?.ok ? previewStat.value : null;
      const previewRelativePath = preview === null ? null : win32.join(relativePath, preview);
      // The hover MP4 sits in the same directory as its BK2 patch.
      const videoRelativePath = videoName === null ? null : win32.join(relativePath, videoName);
      const videoMetadata: BigIntStats | null = videoStat?.ok ? videoStat.value : null;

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

async function settle<T>(
  promise: Promise<T>,
): Promise<
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown }
> {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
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
  preloadedEntries?: readonly Dirent[],
): Promise<GroupItem> {
  if (marker === null) {
    throw new Error("Group marker is required");
  }
  const groupEntries = preloadedEntries ?? (await readdir(directory, { withFileTypes: true }));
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

type ChildOutcome =
  | { readonly kind: "group"; readonly group: GroupItem }
  | { readonly kind: "category"; readonly scan: CategoryNodeScan }
  | { readonly kind: "missing"; readonly relativePath: string }
  | { readonly kind: "skip" }
  | { readonly kind: "error"; readonly error: LibraryScanError };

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
  liveMemberPaths?: Map<string, readonly string[]>,
  preloadedEntries?: readonly Dirent[],
): Promise<Result<CategoryNodeScan, LibraryScanError>> {
  const categoryPath = resolveLibraryPath(libraryRoot, relativePath);
  if (!categoryPath.ok) return categoryPath;

  try {
    const entries =
      preloadedEntries ?? (await readdir(categoryPath.value, { withFileTypes: true }));
    const fileNames = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
    const virtualGroups = groupsByCategory.get(pathKey(relativePath)) ?? [];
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
    const groupMembers = await Promise.all(
      virtualGroups.map(async (group) => ({
        group,
        liveMembers: await listLiveGroupMembers(libraryRoot, group),
      })),
    );
    for (const { group, liveMembers } of groupMembers) {
      if (!liveMembers.ok) {
        return err({ code: "SCAN_IO", relativePath: liveMembers.error.relativePath });
      }
      const memberPaths = liveMembers.value.map((member) => member.relativePath);
      liveMemberPaths?.set(group.id, memberPaths);
      const memberCount = memberPaths.length;
      virtualMemberCount += memberCount;
      ownGroups.push(virtualGroupItem(group, memberCount));
    }

    const childScans: CategoryNodeScan[] = [];
    let groupedPatchCount = 0;
    const directoryEntries = entries.filter((candidate) => candidate.isDirectory());
    const outcomes = await Promise.all(
      directoryEntries.map(async (entry): Promise<ChildOutcome> => {
        const directory = win32.join(categoryPath.value, entry.name);
        const childRelativePath = win32.join(relativePath, entry.name);
        let childEntries: Dirent[];
        try {
          childEntries = await readdir(directory, { withFileTypes: true });
        } catch (error) {
          if (isNotFoundError(error)) return { kind: "missing", relativePath: childRelativePath };
          if (error instanceof Error) {
            return { kind: "error", error: { code: "SCAN_IO", relativePath: childRelativePath } };
          }
          throw error;
        }
        if (
          childEntries.some(
            (candidate) => candidate.isFile() && candidate.name === GROUP_MARKER_FILE_NAME,
          )
        ) {
          let marker: Awaited<ReturnType<typeof readGroupMarker>>;
          try {
            marker = await readGroupMarker(directory);
          } catch (error) {
            if (error instanceof Error) {
              return { kind: "error", error: { code: "SCAN_IO", relativePath } };
            }
            throw error;
          }
          if (marker !== null) {
            try {
              return {
                kind: "group",
                group: await scanGroupItem(directory, childRelativePath, marker, childEntries),
              };
            } catch (error) {
              if (isNotFoundError(error)) return { kind: "skip" };
              if (error instanceof Error) {
                return { kind: "error", error: { code: "SCAN_IO", relativePath } };
              }
              throw error;
            }
          }
        }
        const child = await scanCategoryNode(
          libraryRoot,
          childRelativePath,
          savedOrders,
          groupsByCategory,
          includeDescendantItems,
          true,
          liveMemberPaths,
          childEntries,
        );
        return child.ok
          ? { kind: "category", scan: child.value }
          : { kind: "error", error: child.error };
      }),
    );
    for (const outcome of outcomes) {
      if (outcome.kind === "error") return err(outcome.error);
      if (outcome.kind === "group") {
        groupedPatchCount += outcome.group.patchCount;
        ownGroups.push(outcome.group);
        continue;
      }
      if (outcome.kind === "category") {
        childScans.push(outcome.scan);
        continue;
      }
      if (outcome.kind === "missing") {
        childScans.push({
          child: {
            name: win32.basename(outcome.relativePath),
            relativePath: outcome.relativePath,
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
    options.liveMemberPaths,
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
    const liveMembers = await listLiveGroupMembers(libraryRoot, group.value);
    if (!liveMembers.ok) {
      return err({ code: "SCAN_IO", relativePath: liveMembers.error.relativePath });
    }
    const memberNames = liveMembers.value.map((member) => win32.basename(member.relativePath));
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
