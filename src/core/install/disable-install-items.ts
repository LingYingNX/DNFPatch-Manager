import { COPYFILE_EXCL } from "node:constants";
import { copyFile, link, mkdir, rm } from "node:fs/promises";
import { win32 } from "node:path";
import { err, ok, type Result } from "../../shared/result";
import { mapWithConcurrency } from "../concurrency/bounded-map";
import type { FileTransactionStep } from "../filesystem/file-transaction";
import { hashFile } from "../filesystem/hash-file";
import { pathExists } from "../filesystem/path-exists";
import type { InstallationRecord, InstallationState } from "../state/schemas";
import { rejectDuplicateItems } from "./install-item-identity";
import type { InstallBatchContext, InstallItem, InstallServiceError } from "./install-service";
import { resolveInstallMemberPaths } from "./install-sources";
import { assertInstallTargetBoundary } from "./install-target-boundary";
import {
  readInstallationState,
  restoreInstallationState,
  writeInstallationState,
} from "./installation-state";

const BACKUP_CONCURRENCY = 4;
const DELETE_CONCURRENCY = 4;

export type DisableInstallItemsPlan = {
  readonly cleanup: () => Promise<void>;
  readonly removedCount: number;
  readonly steps: readonly FileTransactionStep[];
};

export async function disableInstallItems(
  context: InstallBatchContext,
  items: readonly InstallItem[],
): Promise<Result<{ readonly removedCount: number }, InstallServiceError>> {
  const planned = await prepareDisableInstallItems(context, items);
  if (!planned.ok) return planned;
  const transaction = await context.executeTransaction(planned.value.steps);
  if (!transaction.ok) return transaction;
  await planned.value.cleanup();
  return ok({ removedCount: planned.value.removedCount });
}

export async function prepareDisableInstallItems(
  context: InstallBatchContext,
  items: readonly InstallItem[],
): Promise<Result<DisableInstallItemsPlan, InstallServiceError>> {
  const duplicates = rejectDuplicateItems(items);
  if (!duplicates.ok) return duplicates;
  const snapshot = await readInstallationState(context.store);
  if (!snapshot.ok) return snapshot;
  const recordsResult = await resolveRecords(context, snapshot.value.state.records, items);
  if (!recordsResult.ok) return recordsResult;
  const records = recordsResult.value;
  if (records.length === 0) {
    return ok({ cleanup: async () => {}, removedCount: 0, steps: [] });
  }

  try {
    const checks = await Promise.all(
      records.map(async (record) => {
        if (!(await pathExists(record.targetPath))) return { kind: "missing" as const };
        if ((await hashFile(record.targetPath)) !== record.targetHash) {
          return { kind: "modified" as const, record };
        }
        return { kind: "live" as const, record };
      }),
    );
    const liveRecords: InstallationRecord[] = [];
    for (const check of checks) {
      if (check.kind === "modified") {
        return err({ code: "TARGET_MODIFIED", targetPath: check.record.targetPath });
      }
      if (check.kind === "live") liveRecords.push(check.record);
    }
    const transactionId = context.createId();
    const backupRoot = win32.join(context.dataRoot, "install-transactions", transactionId);
    const backupPath = (record: InstallationRecord): string =>
      win32.join(backupRoot, win32.basename(record.targetPath));
    const removedPaths = new Set(records.map((record) => record.sourceRelativePath));
    const nextState: InstallationState = {
      ...snapshot.value.state,
      records: snapshot.value.state.records.filter(
        (record) => !removedPaths.has(record.sourceRelativePath),
      ),
    };
    const deletedRecords: InstallationRecord[] = [];
    let deleteFailure: unknown = null;
    const steps: FileTransactionStep[] = [
      ...(liveRecords.length === 0
        ? []
        : [
            {
              label: "disable-batch-backup-root",
              apply: async () => {
                await mkdir(backupRoot, { recursive: true });
              },
              compensate: async () => {
                await rm(backupRoot, { force: true, recursive: true });
              },
            },
            {
              label: "disable-batch-backup",
              paths: liveRecords.map((record) => backupPath(record)),
              apply: async () => {
                await mapWithConcurrency(liveRecords, BACKUP_CONCURRENCY, async (record) => {
                  try {
                    // 同卷硬链接瞬时备份，跨卷或不支持链接的文件系统回落到整文件复制。
                    await link(record.targetPath, backupPath(record));
                  } catch {
                    await copyFile(record.targetPath, backupPath(record), COPYFILE_EXCL);
                  }
                });
              },
              compensate: async () => {
                await mapWithConcurrency(liveRecords, BACKUP_CONCURRENCY, (record) =>
                  rm(backupPath(record), { force: true }),
                );
              },
            },
            {
              label: "disable-batch-delete",
              paths: liveRecords.map((record) => record.targetPath),
              apply: async () => {
                deletedRecords.length = 0;
                deleteFailure = null;
                const outcomes = await mapWithConcurrency(
                  liveRecords,
                  DELETE_CONCURRENCY,
                  async (record) => {
                    try {
                      await assertInstallTargetBoundary(context.gameRoot, record.targetPath);
                      await rm(record.targetPath);
                      return { ok: true as const, record };
                    } catch (error) {
                      return { ok: false as const, error };
                    }
                  },
                );
                for (const outcome of outcomes) {
                  if (outcome.ok) {
                    deletedRecords.push(outcome.record);
                  } else if (deleteFailure === null) {
                    deleteFailure = outcome.error;
                  }
                }
              },
              compensate: async () => {
                await mapWithConcurrency(deletedRecords, DELETE_CONCURRENCY, async (record) => {
                  await assertInstallTargetBoundary(context.gameRoot, record.targetPath);
                  await copyFile(backupPath(record), record.targetPath, COPYFILE_EXCL);
                });
              },
            },
            {
              label: "disable-batch-verify",
              apply: async () => {
                if (deleteFailure !== null) {
                  throw deleteFailure instanceof Error
                    ? deleteFailure
                    : new Error("Disable delete failed");
                }
              },
              compensate: async () => {},
            },
          ]),
      {
        label: "disable-write-state",
        apply: () => writeInstallationState(context.store, nextState),
        compensate: () =>
          restoreInstallationState(context.store, context.stateFile, snapshot.value),
      },
    ];
    return ok({
      cleanup: () => rm(backupRoot, { force: true, recursive: true }),
      removedCount: records.length,
      steps,
    });
  } catch (error) {
    if (error instanceof Error) return err({ code: "INSTALL_IO" });
    throw error;
  }
}

async function resolveRecords(
  context: InstallBatchContext,
  records: readonly InstallationRecord[],
  items: readonly InstallItem[],
): Promise<Result<readonly InstallationRecord[], InstallServiceError>> {
  const selectedPaths = new Set<string>();
  for (const item of items) {
    const paths = await resolveInstallMemberPaths(item, context.groups);
    if (!paths.ok) return paths;
    for (const path of paths.value) selectedPaths.add(path);
  }
  return ok(records.filter((record) => selectedPaths.has(record.sourceRelativePath)));
}
