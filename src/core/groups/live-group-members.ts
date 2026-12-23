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
  const results = await Promise.all(
    group.memberRelativePaths.map(
      async (relativePath): Promise<Result<LiveGroupMember | null, LiveGroupMembersError>> => {
        if (!isLibraryPatchPath(relativePath)) return ok(null);
        const resolved = resolveLibraryPath(libraryRoot, relativePath);
        if (!resolved.ok) return ok(null);
        try {
          const metadata = await lstat(resolved.value);
          if (!metadata.isFile()) return ok(null);
          return ok({ relativePath, sourcePath: resolved.value });
        } catch (error) {
          if (isNotFoundError(error)) return ok(null);
          return err({ code: "LIVE_GROUP_MEMBERS_IO", relativePath });
        }
      },
    ),
  );
  const liveMembers: LiveGroupMember[] = [];
  for (const result of results) {
    if (!result.ok) return result;
    if (result.value !== null) liveMembers.push(result.value);
  }
  return ok(liveMembers);
}
