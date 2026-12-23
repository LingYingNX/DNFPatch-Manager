import { lstat, rm } from "node:fs/promises";
import { win32 } from "node:path";
import type { LibraryRoot } from "../../main/app-paths";
import { isLibraryPatchPath } from "../../shared/library-patch-extensions";
import { err, ok, type Result } from "../../shared/result";
import { mapWithConcurrency } from "../concurrency/bounded-map";
import { copyFileAtomic } from "../filesystem/copy-file-atomic";
import {
  executeFileTransaction,
  type FileTransactionError,
  type FileTransactionStep,
} from "../filesystem/file-transaction";
import { hashFile } from "../filesystem/hash-file";
import { pathExists } from "../filesystem/path-exists";
import { type LibraryPathError, resolveLibraryPath } from "../paths/library-path";

export type ImportPatchesRequest = {
  readonly libraryRoot: LibraryRoot;
  readonly categoryRelativePath: string;
  readonly sourcePaths: readonly string[];
};

export type ImportPatchesResult = {
  readonly importedRelativePaths: readonly string[];
  readonly duplicateRelativePaths: readonly string[];
};

export type ImportPatchesError =
  | LibraryPathError
  | FileTransactionError
  | { readonly code: "INVALID_IMPORT_SOURCE"; readonly sourcePath: string }
  | { readonly code: "TARGET_CONFLICT"; readonly relativePath: string }
  | { readonly code: "IMPORT_IO" };

type ImportCandidate = {
  readonly sourcePath: string;
  readonly targetPath: string;
  readonly relativePath: string;
};

const IMPORT_CONCURRENCY = 4;

export async function importPatches(
  request: ImportPatchesRequest,
): Promise<Result<ImportPatchesResult, ImportPatchesError>> {
  const seenNames = new Set<string>();
  const candidates: ImportCandidate[] = [];

  try {
    for (const sourcePath of request.sourcePaths) {
      const name = win32.basename(sourcePath);
      const normalizedName = name.toLocaleLowerCase();
      if (
        !win32.isAbsolute(sourcePath) ||
        !isLibraryPatchPath(sourcePath) ||
        seenNames.has(normalizedName)
      ) {
        return err({ code: "INVALID_IMPORT_SOURCE", sourcePath });
      }
      const metadata = await lstat(sourcePath);
      if (!metadata.isFile()) {
        return err({ code: "INVALID_IMPORT_SOURCE", sourcePath });
      }
      seenNames.add(normalizedName);

      const relativePath = win32.join(request.categoryRelativePath, name);
      const target = resolveLibraryPath(request.libraryRoot, relativePath);
      if (!target.ok) {
        return target;
      }
      candidates.push({ sourcePath, targetPath: target.value, relativePath });
    }

    const importCandidates: ImportCandidate[] = [];
    const duplicateRelativePaths: string[] = [];
    const checks = await mapWithConcurrency(candidates, IMPORT_CONCURRENCY, async (candidate) => {
      if (!(await pathExists(candidate.targetPath))) {
        return { candidate, kind: "import" as const };
      }
      const [sourceHash, targetHash] = await Promise.all([
        hashFile(candidate.sourcePath),
        hashFile(candidate.targetPath),
      ]);
      return sourceHash === targetHash
        ? { candidate, kind: "duplicate" as const }
        : { candidate, kind: "conflict" as const };
    });
    for (const check of checks) {
      if (check.kind === "conflict") {
        return err({ code: "TARGET_CONFLICT", relativePath: check.candidate.relativePath });
      }
      if (check.kind === "import") importCandidates.push(check.candidate);
      else duplicateRelativePaths.push(check.candidate.relativePath);
    }

    const steps: FileTransactionStep[] =
      importCandidates.length === 0
        ? []
        : [
            {
              label: "import-patches-copy",
              paths: importCandidates.map((candidate) => candidate.targetPath),
              apply: async () => {
                const copiedTargets: string[] = [];
                const outcomes = await mapWithConcurrency(
                  importCandidates,
                  IMPORT_CONCURRENCY,
                  async (candidate) => {
                    try {
                      await copyFileAtomic(candidate.sourcePath, candidate.targetPath);
                      copiedTargets.push(candidate.targetPath);
                      return { ok: true as const };
                    } catch (error) {
                      return { ok: false as const, error };
                    }
                  },
                );
                const failure = outcomes.find(
                  (outcome): outcome is { readonly ok: false; readonly error: unknown } =>
                    !outcome.ok,
                );
                if (failure !== undefined) {
                  await Promise.all(
                    copiedTargets.map((targetPath) => rm(targetPath, { force: true })),
                  );
                  throw failure.error instanceof Error
                    ? failure.error
                    : new Error("Import copy failed");
                }
              },
              compensate: async () => {
                await Promise.all(
                  importCandidates.map((candidate) => rm(candidate.targetPath, { force: true })),
                );
              },
            },
          ];
    const transaction = await executeFileTransaction(steps);
    if (!transaction.ok) {
      return transaction;
    }

    return ok({
      importedRelativePaths: importCandidates.map((candidate) => candidate.relativePath),
      duplicateRelativePaths,
    });
  } catch (error) {
    if (error instanceof Error) {
      return err({ code: "IMPORT_IO" });
    }
    throw error;
  }
}
