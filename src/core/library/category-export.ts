import { mkdir, readdir, stat } from "node:fs/promises";
import { win32 } from "node:path";
import type { LibraryRoot } from "../../main/app-paths";
import { isLibraryPatchPath } from "../../shared/library-patch-extensions";
import { isPathWithinKey } from "../../shared/path-key";
import { err, ok, type Result } from "../../shared/result";
import { copyFileAtomic } from "../filesystem/copy-file-atomic";
import { pathExists } from "../filesystem/path-exists";
import { resolveLibraryPath } from "../paths/library-path";
import { normalizedPathKey } from "../paths/relative-path";

export type CategoryExportError =
  | { readonly code: "CATEGORY_TYPE_MISMATCH" }
  | { readonly code: "INVALID_TARGET_DIRECTORY" }
  | { readonly code: "CATEGORY_EXPORT_TARGET_EXISTS" }
  | { readonly code: "CATEGORY_EXPORT_IO" };

export type CategoryExportRequest = {
  readonly libraryRoot: LibraryRoot;
  readonly relativePath: string;
  readonly destinationDirectory: string;
};

export type CategoryExportResult = {
  readonly exportedCount: number;
  readonly folderName: string;
};

/**
 * 递归复制分类目录下所有补丁到目标目录的同名子文件夹，保留子分类层级。
 * 只复制 `.npk` / `.bk2` 补丁本体，原位置文件保持不变。
 */
export async function exportCategoryPatches(
  request: CategoryExportRequest,
): Promise<Result<CategoryExportResult, CategoryExportError>> {
  const source = resolveLibraryPath(request.libraryRoot, request.relativePath);
  if (!source.ok) return err({ code: "CATEGORY_TYPE_MISMATCH" });

  try {
    if (!(await stat(source.value)).isDirectory()) {
      return err({ code: "CATEGORY_TYPE_MISMATCH" });
    }
  } catch {
    return err({ code: "CATEGORY_TYPE_MISMATCH" });
  }

  if (!win32.isAbsolute(request.destinationDirectory)) {
    return err({ code: "INVALID_TARGET_DIRECTORY" });
  }
  const destination = win32.resolve(request.destinationDirectory);
  try {
    if (!(await stat(destination)).isDirectory()) {
      return err({ code: "INVALID_TARGET_DIRECTORY" });
    }
  } catch {
    return err({ code: "INVALID_TARGET_DIRECTORY" });
  }
  if (
    isPathWithinKey(normalizedPathKey(destination), normalizedPathKey(source.value)) ||
    isPathWithinKey(normalizedPathKey(destination), normalizedPathKey(request.libraryRoot))
  ) {
    return err({ code: "INVALID_TARGET_DIRECTORY" });
  }

  const folderName = win32.basename(source.value);
  const targetRoot = win32.join(destination, folderName);
  if (await pathExists(targetRoot)) {
    return err({ code: "CATEGORY_EXPORT_TARGET_EXISTS" });
  }

  try {
    const exportedCount = await copyCategoryPatches(source.value, targetRoot);
    return ok({ exportedCount, folderName });
  } catch {
    return err({ code: "CATEGORY_EXPORT_IO" });
  }
}

async function copyCategoryPatches(
  sourceDirectory: string,
  targetDirectory: string,
): Promise<number> {
  let exportedCount = 0;
  const entries = await readdir(sourceDirectory, { withFileTypes: true });
  for (const entry of entries) {
    const sourcePath = win32.join(sourceDirectory, entry.name);
    const targetPath = win32.join(targetDirectory, entry.name);
    if (entry.isDirectory()) {
      exportedCount += await copyCategoryPatches(sourcePath, targetPath);
    } else if (entry.isFile() && isLibraryPatchPath(entry.name)) {
      await mkdir(targetDirectory, { recursive: true });
      await copyFileAtomic(sourcePath, targetPath);
      exportedCount += 1;
    }
  }
  return exportedCount;
}
