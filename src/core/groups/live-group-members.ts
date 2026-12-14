import { lstat } from "node:fs/promises";
import type { LibraryRoot } from "../../main/app-paths";
import { isLibraryPatchPath } from "../../shared/library-patch-extensions";
import { err, ok, type Result } from "../../shared/result";
import { isNotFoundError } from "../filesystem/path-exists";
import { resolveLibraryPath } from "../paths/library-path";
import type { VirtualGroup } from "./group-state";

export type LiveGroupMember = {
  readonly relativePath: string;
  readonly sourcePath: string;
};

export type LiveGroupMembersError = {
  readonly code: "LIVE_GROUP_MEMBERS_IO";
  readonly relativePath: string;
};

/**
 * 组的 live member 是当前仍可安装的成员：缺失、目录顶替、扩展名不符都跳过。
 * 这是安装源、分类扫描、组扫描和开关装饰共用的唯一判定。
 */
export async function listLiveGroupMembers(
  libraryRoot: LibraryRoot,
  group: VirtualGroup,
): Promise<Result<readonly LiveGroupMember[], LiveGroupMembersError>> {
  const liveMembers: LiveGroupMember[] = [];
  for (const relativePath of group.memberRelativePaths) {
    if (!isLibraryPatchPath(relativePath)) continue;
    const resolved = resolveLibraryPath(libraryRoot, relativePath);
    if (!resolved.ok) continue;
    try {
      const metadata = await lstat(resolved.value);
      if (!metadata.isFile()) continue;
      liveMembers.push({ relativePath, sourcePath: resolved.value });
    } catch (error) {
      if (isNotFoundError(error)) continue;
      return err({ code: "LIVE_GROUP_MEMBERS_IO", relativePath });
    }
  }
  return ok(liveMembers);
}
