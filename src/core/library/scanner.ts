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
import type { VirtualGroupService, VirtualGroupServiceError } from "../groups/group-service";
import type { VirtualGroup } from "../groups/group-state";
import { type LibraryPathError, resolveLibraryPath } from "../paths/library-path";
import { readGroupMarker } from "./group-marker";
import { findMatchingPreview, libraryPreviewUrl } from "./library-preview";

export type LibraryScanError =
  | LibraryPathError
  | VirtualGroupServiceError
  | { readonly code: "SCAN_IO"; readonly relativePath: string };

export type ScanCategoryOptions = {
  readonly includeDescendants?: boolean;
  readonly savedOrders?: Readonly<Record<string, readonly string[]>>;
  readonly groups?: VirtualGroupService;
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

/** Finds the hover-playback MP4 generated for a BK2 patch, matching it by file stem. */
function findVideoPreview(fileNames: readonly string[], patchName: string): string | null {
  const expected = `${win32.basename(patchName, win32.extname(patchName))}.mp4`.toLocaleLowerCase();
  return fileNames.find((name) => name.toLocaleLowerCase() === expected) ?? null;
}
async function scanPatchFiles(
  directory: string,
  relativePath: string,
  fileNames: readonly string[],
  excludedRelativePaths: ReadonlySet<string> = new Set(),
  includedFileNames: readonly string[] | undefined = undefined,
): Promise<PatchItem[]> {
  const availableNames = new Set(fileNames.map(pathKey));
  const patchNames = (includedFileNames ?? fileNames).filter(
    (name) =>
      isLibraryPatchPath(name) &&
      (includedFileNames === undefined || availableNames.has(pathKey(name))) &&
      !excludedRelativePaths.has(pathKey(win32.join(relativePath, name))),
  );
  return Promise.all(
    patchNames.map(async (name): Promise<PatchItem> => {
      const metadata = await stat(win32.join(directory, name));
      const preview = findMatchingPreview(fileNames, win32.basename(name, win32.extname(name)));
      const previewRelativePath = preview === null ? null : win32.join(relativePath, preview);
      const previewMetadata =
        preview === null ? null : await stat(win32.join(directory, preview), { bigint: true });

      const videoName = isVideoPatchPath(name) ? findVideoPreview(fileNames, name) : null;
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

function liveGroupMemberCount(
  group: VirtualGroup,
  fileNames: readonly string[],
  relativePath: string,
): number {
  const available = new Set(
    fileNames.map((fileName) => pathKey(win32.join(relativePath, fileName))),
  );
  return group.memberRelativePaths.filter((member) => available.has(pathKey(member))).length;
}

/**
 * 一次遍历同时产出「分类树节点」与「递归补丁/组列表」。
 * 旧实现用 scanCategoryTree 与 scanDescendantItems 各走一遍目录，两套计数已经漂移。
 */
async function scanCategoryNode(
  libraryRoot: LibraryRoot,
  relativePath: string,
  savedOrders: Readonly<Record<string, readonly string[]>>,
  groups: readonly VirtualGroup[],
): Promise<Result<CategoryNodeScan, LibraryScanError>> {
  const categoryPath = resolveLibraryPath(libraryRoot, relativePath);
  if (!categoryPath.ok) return categoryPath;

  try {
    const entries = await readdir(categoryPath.value, { withFileTypes: true });
    const fileNames = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
    const virtualGroups = groups.filter(
      (group) => pathKey(group.categoryRelativePath) === pathKey(relativePath),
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
      const memberCount = liveGroupMemberCount(group, fileNames, relativePath);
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
        const group = await scanGroupItem(directory, childRelativePath, marker);
        groupedPatchCount += group.patchCount;
        ownGroups.push(group);
        continue;
      }
      const child = await scanCategoryNode(libraryRoot, childRelativePath, savedOrders, groups);
      if (!child.ok) return child;
      childScans.push(child.value);
    }

    return ok({
      child: {
        name: win32.basename(relativePath),
        relativePath,
        patchCount: ownPatches.length + virtualMemberCount + groupedPatchCount,
        childCategories: orderCategories(
          childScans.map((scan) => scan.child),
          savedOrders[relativePath] ?? [],
        ),
      },
      ownPatches,
      ownGroups,
      descendantPatches: childScans.flatMap((scan) => [
        ...scan.ownPatches,
        ...scan.descendantPatches,
      ]),
      descendantGroups: childScans.flatMap((scan) => [...scan.ownGroups, ...scan.descendantGroups]),
      descendantPatchCount: childScans.reduce(
        (count, scan) => count + scan.child.patchCount + scan.descendantPatchCount,
        0,
      ),
    });
  } catch (error) {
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
  if (options.groups !== undefined) {
    const state = await options.groups.list();
    if (!state.ok) return state;
    groups = state.value.groups;
  }

  const scanned = await scanCategoryNode(libraryRoot, relativePath, savedOrders, groups);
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
    const memberNames = group.value.memberRelativePaths
      .filter((member) =>
        fileNames.some(
          (fileName) =>
            pathKey(win32.join(group.value.categoryRelativePath, fileName)) === pathKey(member),
        ),
      )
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
