import { rename } from "node:fs/promises";
import { win32 } from "node:path";
import { isPathWithin } from "../../shared/path-key";
import { err, ok, type Result } from "../../shared/result";
import type { FileTransactionStep } from "../filesystem/file-transaction";
import { hashFile } from "../filesystem/hash-file";
import { pathExists } from "../filesystem/path-exists";
import { normalizedPathKey } from "../paths/relative-path";
import type { InstallationRecord, InstallationState } from "../state/schemas";
import type { InstallBatchContext, InstallServiceError } from "./install-service";
import { assertInstallTargetBoundary } from "./install-target-boundary";
import { installationRecordsForItem } from "./installation-records";
import {
  readInstallationState,
  restoreInstallationState,
  writeInstallationState,
} from "./installation-state";

export type RelocateInstallationRequest = {
  readonly kind: "patch" | "group";
  readonly fromRelativePath: string;
  readonly toRelativePath: string;
};

type Relocation = {
  readonly record: InstallationRecord;
  readonly nextRecord: InstallationRecord;
};

export type RelocateInstallationsPlan = {
  readonly steps: readonly FileTransactionStep[];
  readonly updatedCount: number;
};

function relocateSubtreePath(
  relativePath: string,
  sourceRelativePath: string,
  targetRelativePath: string,
): string {
  const path = win32.normalize(relativePath);
  const source = win32.normalize(sourceRelativePath);
  const target = win32.normalize(targetRelativePath);
  if (path.toLocaleLowerCase() === source.toLocaleLowerCase()) return target;
  const prefix = `${source}\\`;
  return path.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase())
    ? win32.join(target, path.slice(source.length + 1))
    : relativePath;
}

export async function prepareRelocatePrefix(
  context: InstallBatchContext,
  sourceRelativePath: string,
  targetRelativePath: string,
): Promise<Result<RelocateInstallationsPlan, InstallServiceError>> {
  const snapshot = await readInstallationState(context.store);
  if (!snapshot.ok) return snapshot;
  const relocations: Relocation[] = [];
  for (const record of snapshot.value.state.records) {
    if (!isPathWithin(record.sourceRelativePath, sourceRelativePath)) continue;
    const nextSourceRelativePath = relocateSubtreePath(
      record.sourceRelativePath,
      sourceRelativePath,
      targetRelativePath,
    );
    if (nextSourceRelativePath === record.sourceRelativePath) continue;
    relocations.push({
      record,
      nextRecord: { ...record, sourceRelativePath: nextSourceRelativePath },
    });
  }
  if (relocations.length === 0) return ok({ updatedCount: 0, steps: [] });
  const updates = new Map(
    relocations.map(({ record, nextRecord }) => [record.sourceRelativePath, nextRecord]),
  );
  const nextState: InstallationState = {
    ...snapshot.value.state,
    records: snapshot.value.state.records.map(
      (record) => updates.get(record.sourceRelativePath) ?? record,
    ),
  };
  return ok({
    updatedCount: relocations.length,
    steps: [
      {
        apply: () => writeInstallationState(context.store, nextState),
        compensate: () =>
          restoreInstallationState(context.store, context.stateFile, snapshot.value),
      },
    ],
  });
}

function relocatedSourcePath(
  record: InstallationRecord,
  request: RelocateInstallationRequest,
): string {
  return request.kind === "patch"
    ? request.toRelativePath
    : win32.join(request.toRelativePath, win32.basename(record.sourceRelativePath));
}

export async function relocateInstallations(
  context: InstallBatchContext,
  requests: readonly RelocateInstallationRequest[],
): Promise<Result<{ readonly updatedCount: number }, InstallServiceError>> {
  const planned = await prepareRelocateInstallations(context, requests);
  if (!planned.ok) return planned;
  const transaction = await context.executeTransaction(planned.value.steps);
  return transaction.ok ? ok({ updatedCount: planned.value.updatedCount }) : transaction;
}

export async function prepareRelocateInstallations(
  context: InstallBatchContext,
  requests: readonly RelocateInstallationRequest[],
): Promise<Result<RelocateInstallationsPlan, InstallServiceError>> {
  const seenSources = new Set<string>();
  for (const request of requests) {
    const sourceIdentity = normalizedPathKey(request.fromRelativePath);
    if (seenSources.has(sourceIdentity)) {
      return err({ code: "DUPLICATE_ITEM", relativePath: request.fromRelativePath });
    }
    seenSources.add(sourceIdentity);
  }
  const snapshot = await readInstallationState(context.store);
  if (!snapshot.ok) return snapshot;

  try {
    const relocations: Relocation[] = [];
    const selectedRecords = new Set<string>();
    const nextSources = new Set<string>();
    const nextTargets = new Set<string>();
    const entries = requests.flatMap((request) =>
      installationRecordsForItem(
        snapshot.value.state.records,
        request.kind,
        request.fromRelativePath,
      ).map((record) => {
        const nextSourcePath = relocatedSourcePath(record, request);
        // 源文件内容不变，分类不变：保留原记录所在目录（根目录或 ImagePacks2/SoundPacks），只替换文件名。
        const nextTargetPath = win32.join(
          win32.dirname(record.targetPath),
          win32.basename(nextSourcePath),
        );
        return { nextSourcePath, nextTargetPath, record };
      }),
    );
    const verifications = await Promise.all(
      entries.map(async ({ nextTargetPath, record }) => {
        const targetExists = await pathExists(record.targetPath);
        const targetHash = targetExists ? await hashFile(record.targetPath) : null;
        const nextTargetExists =
          nextTargetPath !== record.targetPath ? await pathExists(nextTargetPath) : false;
        return { nextTargetExists, targetExists, targetHash };
      }),
    );
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const verification = verifications[index];
      if (entry === undefined || verification === undefined) continue;
      const { nextSourcePath, nextTargetPath, record } = entry;
      const recordIdentity = normalizedPathKey(record.sourceRelativePath);
      if (selectedRecords.has(recordIdentity)) {
        return err({ code: "DUPLICATE_ITEM", relativePath: record.sourceRelativePath });
      }
      selectedRecords.add(recordIdentity);
      if (!verification.targetExists) {
        return err({ code: "TARGET_MISSING", targetPath: record.targetPath });
      }
      if (verification.targetHash !== record.targetHash) {
        return err({ code: "TARGET_MODIFIED", targetPath: record.targetPath });
      }
      const nextSourceIdentity = normalizedPathKey(nextSourcePath);
      const nextTargetIdentity = normalizedPathKey(nextTargetPath);
      if (nextSources.has(nextSourceIdentity) || nextTargets.has(nextTargetIdentity)) {
        return err({ code: "TARGET_CONFLICT", targetPath: nextTargetPath });
      }
      nextSources.add(nextSourceIdentity);
      nextTargets.add(nextTargetIdentity);
      if (verification.nextTargetExists) {
        return err({ code: "TARGET_CONFLICT", targetPath: nextTargetPath });
      }
      relocations.push({
        record,
        nextRecord: { ...record, sourceRelativePath: nextSourcePath, targetPath: nextTargetPath },
      });
    }
    if (relocations.length === 0) return ok({ updatedCount: 0, steps: [] });

    const updates = new Map(
      relocations.map(({ record, nextRecord }) => [record.sourceRelativePath, nextRecord]),
    );
    const nextState: InstallationState = {
      ...snapshot.value.state,
      records: snapshot.value.state.records.map(
        (record) => updates.get(record.sourceRelativePath) ?? record,
      ),
    };
    const steps: FileTransactionStep[] = [
      ...relocations
        .filter(({ record, nextRecord }) => record.targetPath !== nextRecord.targetPath)
        .map(
          ({ record, nextRecord }): FileTransactionStep => ({
            // 同一目标目录内改名，rename 不搬数据；跨卷不适用于这里。
            apply: async () => {
              await assertInstallTargetBoundary(context.gameRoot, record.targetPath);
              await assertInstallTargetBoundary(context.gameRoot, nextRecord.targetPath);
              if (await pathExists(nextRecord.targetPath)) {
                const error: NodeJS.ErrnoException = new Error(
                  `Target already exists: ${nextRecord.targetPath}`,
                );
                error.code = "EEXIST";
                throw error;
              }
              await rename(record.targetPath, nextRecord.targetPath);
            },
            compensate: async () => {
              await assertInstallTargetBoundary(context.gameRoot, record.targetPath);
              await assertInstallTargetBoundary(context.gameRoot, nextRecord.targetPath);
              await rename(nextRecord.targetPath, record.targetPath);
            },
          }),
        ),
      {
        apply: () => writeInstallationState(context.store, nextState),
        compensate: () =>
          restoreInstallationState(context.store, context.stateFile, snapshot.value),
      },
    ];
    return ok({ updatedCount: relocations.length, steps });
  } catch (error) {
    if (error instanceof Error) return err({ code: "INSTALL_IO" });
    throw error;
  }
}
