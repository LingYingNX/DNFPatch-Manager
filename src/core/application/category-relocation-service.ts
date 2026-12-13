import { win32 } from "node:path";
import { pathKey } from "../../shared/path-key";
import type { Result } from "../../shared/result";
import { err, ok } from "../../shared/result";
import {
  executeFileTransaction,
  type FileTransactionError,
  type FileTransactionStep,
} from "../filesystem/file-transaction";
import type { VirtualGroupService, VirtualGroupServiceError } from "../groups/group-service";
import type { InstallService, InstallServiceError } from "../install/install-service";
import type { CategoryCommandError, CategoryCommands } from "../library/category-commands";
import type { CategoryOrderService } from "../library/category-order-service";
import type { CategoryStyleService } from "../library/category-style-service";
import {
  normalizeRelativePath,
  normalizedPathKey,
  parentRelativePath,
} from "../paths/relative-path";
import type { PresetService, PresetServiceError } from "../presets/preset-service";
import type { PreviewService, PreviewServiceError } from "../previews/preview-service";
import type { StateStoreError } from "../state/atomic-json-store";

export type CategoryRelocationError =
  | CategoryCommandError
  | VirtualGroupServiceError
  | PreviewServiceError
  | PresetServiceError
  | InstallServiceError
  | StateStoreError
  | FileTransactionError
  | { readonly code: string }
  | { readonly code: "LIFECYCLE_ROLLBACK_FAILED" };

export type CategoryRelocationService = {
  readonly rename: (request: {
    readonly relativePath: string;
    readonly name: string;
  }) => Promise<Result<{ readonly relativePath: string }, CategoryRelocationError>>;
  readonly move: (request: {
    readonly sourceRelativePath: string;
    readonly sourceParentRelativePath: string;
    readonly targetParentRelativePath: string;
    readonly targetIndex: number;
    readonly sourceParentChildRelativePaths: readonly string[];
    readonly targetParentChildRelativePaths: readonly string[];
  }) => Promise<Result<{ readonly relativePath: string }, CategoryRelocationError>>;
};

type CategoryRelocationOptions = {
  readonly commands: CategoryCommands;
  readonly groups: VirtualGroupService;
  readonly previews: PreviewService;
  readonly presets: PresetService;
  readonly categoryOrder: CategoryOrderService;
  readonly categoryStyle: CategoryStyleService;
  readonly getInstallService: () => Result<InstallService, { readonly code: string }>;
};

async function prepareStateSteps(
  options: CategoryRelocationOptions,
  sourceRelativePath: string,
  targetRelativePath: string,
  prepareOrder: () => Promise<
    Result<{ readonly steps: readonly FileTransactionStep[] }, CategoryRelocationError>
  >,
): Promise<Result<readonly FileTransactionStep[], CategoryRelocationError>> {
  const steps: FileTransactionStep[] = [];
  const groupPlan = await options.groups.prepareSubtreeRelocation(
    sourceRelativePath,
    targetRelativePath,
  );
  if (!groupPlan.ok) return groupPlan;
  steps.push(...groupPlan.value.steps);

  const previewPlan = await options.previews.prepareRelocatePrefix(
    sourceRelativePath,
    targetRelativePath,
  );
  if (!previewPlan.ok) return previewPlan;
  steps.push(...previewPlan.value.steps);

  const presetPlan = await options.presets.prepareRelocatePrefix(
    sourceRelativePath,
    targetRelativePath,
  );
  if (!presetPlan.ok) return presetPlan;
  steps.push(...presetPlan.value.steps);

  const orderPlan = await prepareOrder();
  if (!orderPlan.ok) return orderPlan;
  steps.push(...orderPlan.value.steps);

  const stylePlan = await options.categoryStyle.prepareRelocate(
    sourceRelativePath,
    targetRelativePath,
  );
  if (!stylePlan.ok) return stylePlan;
  steps.push(...stylePlan.value.steps);

  const install = options.getInstallService();
  if (install.ok) {
    const installPlan = await install.value.prepareRelocatePrefix(
      sourceRelativePath,
      targetRelativePath,
    );
    if (!installPlan.ok) return installPlan;
    steps.push(...installPlan.value.steps);
  } else if (install.error.code !== "GAME_DIRECTORY_REQUIRED") {
    return err({ code: install.error.code });
  }
  return ok(steps);
}

async function runRelocation(
  options: CategoryRelocationOptions,
  sourceRelativePath: string,
  targetRelativePath: string,
  moveDirectory: () => Promise<Result<{ readonly relativePath: string }, CategoryCommandError>>,
  rollbackDirectory: () => Promise<Result<{ readonly relativePath: string }, CategoryCommandError>>,
  prepareOrder: () => Promise<
    Result<{ readonly steps: readonly FileTransactionStep[] }, CategoryRelocationError>
  >,
): Promise<Result<{ readonly relativePath: string }, CategoryRelocationError>> {
  const stateSteps = await prepareStateSteps(
    options,
    sourceRelativePath,
    targetRelativePath,
    prepareOrder,
  );
  if (!stateSteps.ok) return stateSteps;

  const moved = await moveDirectory();
  if (!moved.ok) return moved;

  const transaction = await executeFileTransaction(stateSteps.value);
  if (transaction.ok) return ok({ relativePath: moved.value.relativePath });

  const rolledBack = await rollbackDirectory();
  return rolledBack.ok ? transaction : err({ code: "LIFECYCLE_ROLLBACK_FAILED" });
}

export function createCategoryRelocationService(
  options: CategoryRelocationOptions,
): CategoryRelocationService {
  return {
    rename(request) {
      const targetRelativePath = win32.join(
        win32.dirname(request.relativePath) === "." ? "" : win32.dirname(request.relativePath),
        request.name,
      );
      return runRelocation(
        options,
        request.relativePath,
        targetRelativePath,
        () => options.commands.rename(request),
        () =>
          options.commands.rename({
            relativePath: targetRelativePath,
            name: win32.basename(request.relativePath),
          }),
        () => options.categoryOrder.prepareRelocate(request.relativePath, targetRelativePath),
      );
    },
    move(request) {
      const sourceRelativePath = request.sourceRelativePath.replaceAll("/", "\\");
      const sourceParentRelativePath = parentRelativePath(sourceRelativePath);
      const targetRelativePath = win32.join(
        request.targetParentRelativePath,
        win32.basename(sourceRelativePath),
      );
      const targetAtIndex = request.targetParentChildRelativePaths[request.targetIndex];
      if (
        normalizedPathKey(sourceParentRelativePath) !==
          normalizedPathKey(normalizeRelativePath(request.sourceParentRelativePath)) ||
        request.sourceParentChildRelativePaths.some(
          (relativePath) => pathKey(relativePath) === pathKey(sourceRelativePath),
        ) ||
        targetAtIndex === undefined ||
        pathKey(targetAtIndex) !== pathKey(targetRelativePath)
      ) {
        return Promise.resolve(err({ code: "INVALID_INPUT" }));
      }
      return runRelocation(
        options,
        sourceRelativePath,
        targetRelativePath,
        () => options.commands.move({ ...request, sourceRelativePath }),
        () =>
          options.commands.move({
            sourceRelativePath: targetRelativePath,
            targetParentRelativePath: sourceParentRelativePath,
          }),
        () =>
          options.categoryOrder.prepareMove({
            sourceRelativePath,
            targetRelativePath,
            sourceParentRelativePath,
            sourceParentChildRelativePaths: request.sourceParentChildRelativePaths,
            targetParentRelativePath: request.targetParentRelativePath,
            targetParentChildRelativePaths: request.targetParentChildRelativePaths,
          }),
      );
    },
  };
}
