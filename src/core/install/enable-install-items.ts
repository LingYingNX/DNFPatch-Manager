import { rm } from "node:fs/promises";
import { win32 } from "node:path";
import { err, ok, type Result } from "../../shared/result";
import { mapWithConcurrency } from "../concurrency/bounded-map";
import { copyFileAtomicWithHash } from "../filesystem/copy-file-atomic";
import type { FileTransactionStep } from "../filesystem/file-transaction";
import { pathExists } from "../filesystem/path-exists";
import { normalizedPathKey } from "../paths/relative-path";
import type { InstallationRecord, InstallationState } from "../state/schemas";
import { rejectDuplicateItems } from "./install-item-identity";
import type { InstallBatchContext, InstallItem, InstallServiceError } from "./install-service";
import { type InstallSource, resolveInstallSources } from "./install-sources";
import { assertInstallTargetBoundary } from "./install-target-boundary";
import {
  readInstallationState,
  restoreInstallationState,
  writeInstallationState,
} from "./installation-state";
import { classifyPatch, type NpkPatchKind } from "./npk-type";

type EnableCandidate = {
  readonly source: InstallSource;
  readonly targetPath: string;
};

const PREFLIGHT_CONCURRENCY = 4;
const COPY_CONCURRENCY = 4;

export async function enableInstallItems(
  context: InstallBatchContext,
  items: readonly InstallItem[],
): Promise<Result<{ readonly installedCount: number }, InstallServiceError>> {
  const duplicates = rejectDuplicateItems(items);
  if (!duplicates.ok) return duplicates;
  const snapshot = await readInstallationState(context.store);
  if (!snapshot.ok) return snapshot;

  try {
    const candidates = await buildCandidates(context, items, snapshot.value.state.records);
    if (!candidates.ok) return candidates;
    const transactionId = context.createId();
    const enabledAt = context.now().toISOString();
    const sourceHashes = new Map<string, string>();
    const nextState = (): InstallationState => {
      const records: InstallationRecord[] = candidates.value.map((candidate) => {
        const hash = sourceHashes.get(candidate.targetPath);
        if (hash === undefined) throw new Error("Missing copied file hash");
        return {
          sourceRelativePath: candidate.source.sourceRelativePath,
          sourceHash: hash,
          targetPath: candidate.targetPath,
          targetHash: hash,
          enabledAt,
          transactionId,
        };
      });
      return {
        ...snapshot.value.state,
        records: [...snapshot.value.state.records, ...records],
      };
    };
    const copies = candidates.value;
    const copySteps: FileTransactionStep[] =
      copies.length === 0
        ? []
        : [
            {
              label: "install-batch-copy",
              paths: copies.map((candidate) => candidate.targetPath),
              apply: async () => {
                const copiedTargets: string[] = [];
                const outcomes = await mapWithConcurrency(
                  copies,
                  COPY_CONCURRENCY,
                  async (candidate) => {
                    try {
                      await assertInstallTargetBoundary(context.gameRoot, candidate.targetPath);
                      const hash = await copyFileAtomicWithHash(
                        candidate.source.sourcePath,
                        candidate.targetPath,
                      );
                      sourceHashes.set(candidate.targetPath, hash);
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
                    copiedTargets.map(async (targetPath) => {
                      await assertInstallTargetBoundary(context.gameRoot, targetPath);
                      await rm(targetPath, { force: true });
                    }),
                  );
                  throw failure.error instanceof Error
                    ? failure.error
                    : new Error("Install copy failed");
                }
              },
              compensate: async () => {
                await Promise.all(
                  copies.map(async (candidate) => {
                    await assertInstallTargetBoundary(context.gameRoot, candidate.targetPath);
                    await rm(candidate.targetPath, { force: true });
                  }),
                );
              },
            },
          ];
    const transaction = await context.executeTransaction([
      ...copySteps,
      {
        apply: () => writeInstallationState(context.store, nextState()),
        compensate: () =>
          restoreInstallationState(context.store, context.stateFile, snapshot.value),
      },
    ]);
    return transaction.ok ? ok({ installedCount: candidates.value.length }) : transaction;
  } catch (error) {
    if (error instanceof Error) return err({ code: "INSTALL_IO" });
    throw error;
  }
}

/**
 * 路由目标目录：按补丁类型选 ImagePacks2 / SoundPacks / video；
 * 子目录缺失（外部被删或旧测试环境）时回落 gameRoot 直属，不阻塞安装。
 */
async function resolveTargetDir(context: InstallBatchContext, kind: NpkPatchKind): Promise<string> {
  const routed =
    kind === "sound"
      ? context.soundTargetDir
      : kind === "video"
        ? context.videoTargetDir
        : context.imageTargetDir;
  return (await pathExists(routed)) ? routed : context.gameRoot;
}

async function buildCandidates(
  context: InstallBatchContext,
  items: readonly InstallItem[],
  records: readonly InstallationRecord[],
): Promise<Result<readonly EnableCandidate[], InstallServiceError>> {
  const resolvedItems = await mapWithConcurrency(items, PREFLIGHT_CONCURRENCY, (item) =>
    resolveInstallSources(context.libraryRoot, item, context.groups),
  );
  const sources: InstallSource[] = [];
  for (const resolved of resolvedItems) {
    if (!resolved.ok) return resolved;
    sources.push(...resolved.value);
  }

  const sourcePaths = new Set<string>();
  const installedSources = new Set(records.map((record) => record.sourceRelativePath));
  const pendingSources: InstallSource[] = [];
  for (const source of sources) {
    const sourcePath = normalizedPathKey(source.sourceRelativePath);
    if (sourcePaths.has(sourcePath))
      return err({ code: "DUPLICATE_ITEM", relativePath: source.sourceRelativePath });
    sourcePaths.add(sourcePath);
    if (installedSources.has(source.sourceRelativePath)) {
      // 叠加安装：已启用的来源直接跳过，而不是让整批失败。
      continue;
    }
    pendingSources.push(source);
  }

  const targetDirByKind = new Map<NpkPatchKind, Promise<string>>();
  const targetDirFor = (kind: NpkPatchKind): Promise<string> => {
    const existing = targetDirByKind.get(kind);
    if (existing !== undefined) return existing;
    const pending = resolveTargetDir(context, kind);
    targetDirByKind.set(kind, pending);
    return pending;
  };
  const prepared = await mapWithConcurrency(
    pendingSources,
    PREFLIGHT_CONCURRENCY,
    async (source) => {
      const kind = await classifyPatch(source.sourcePath);
      const targetDir = await targetDirFor(kind);
      const targetPath = win32.join(targetDir, source.name);
      return { source, targetExists: await pathExists(targetPath), targetPath };
    },
  );

  const targetNames = new Set<string>();
  const candidates: EnableCandidate[] = [];
  for (const preparedSource of prepared) {
    const targetPath = preparedSource.targetPath;
    const targetName = win32.basename(targetPath).toLocaleLowerCase();
    if (targetNames.has(targetName) || preparedSource.targetExists) {
      return err({ code: "TARGET_CONFLICT", targetPath });
    }
    targetNames.add(targetName);
    candidates.push({ source: preparedSource.source, targetPath });
  }
  return ok(candidates);
}
