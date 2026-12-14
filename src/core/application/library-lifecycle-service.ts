import { win32 } from "node:path";
import type { LibraryRoot } from "../../main/app-paths";
import { pathKey } from "../../shared/path-key";
import { err, ok, type Result } from "../../shared/result";
import { executeFileTransaction } from "../filesystem/file-transaction";
import type { VirtualGroupService, VirtualGroupServiceError } from "../groups/group-service";
import type {
  FileTransactionExecutor,
  InstallService,
  InstallServiceError,
} from "../install/install-service";
import {
  type MoveLibraryGroupRequest,
  type MoveLibraryItemError,
  type MoveLibraryPatchRequest,
  prepareMoveLibraryItem,
} from "../library/move-library-item";
import {
  type MoveLibraryItemsError,
  type MoveLibraryItemsItem,
  prepareMoveLibraryItems,
} from "../library/move-library-items";
import type { PresetService, PresetServiceError } from "../presets/preset-service";
import type { PreviewService, PreviewServiceError } from "../previews/preview-service";
import type { RecycleItem, RecycleService, RecycleServiceError } from "../recycle/recycle-service";
import type { RecycleEntry } from "../state/schemas";

type LibraryLifecycleOptions = {
  readonly groups?: VirtualGroupService | undefined;
  readonly libraryRoot: LibraryRoot;
  readonly install: () => Result<InstallService, { readonly code: string }>;
  readonly previews?: PreviewService | undefined;
  readonly presets?: PresetService | undefined;
  readonly recycle: RecycleService;
  readonly executeTransaction?: FileTransactionExecutor;
};

export type LibraryLifecycleError =
  | MoveLibraryItemError
  | MoveLibraryItemsError
  | InstallServiceError
  | RecycleServiceError
  | PreviewServiceError
  | PresetServiceError
  | VirtualGroupServiceError
  | { readonly code: "GROUP_SERVICE_REQUIRED" }
  | { readonly code: "LIFECYCLE_ROLLBACK_FAILED" };

type LibraryLifecycleMoveRequest =
  | Omit<MoveLibraryPatchRequest, "libraryRoot">
  | Omit<MoveLibraryGroupRequest, "libraryRoot">;

type PatchRelocation = {
  readonly kind: "patch";
  readonly fromRelativePath: string;
  readonly toRelativePath: string;
};

export interface LibraryLifecycleService {
  recycleMany(
    items: readonly RecycleItem[],
  ): Promise<Result<{ readonly entries: readonly RecycleEntry[] }, LibraryLifecycleError>>;
  moveMany(request: {
    readonly items: readonly MoveLibraryItemsItem[];
    readonly targetDirectoryRelativePath: string;
  }): Promise<Result<{ readonly relativePaths: readonly string[] }, LibraryLifecycleError>>;
  move(
    request: LibraryLifecycleMoveRequest,
  ): Promise<Result<{ readonly relativePath: string }, LibraryLifecycleError>>;
  recycle(
    request: RecycleItem,
  ): Promise<Result<{ readonly entry: RecycleEntry }, LibraryLifecycleError>>;
  dissolveGroup(request: {
    readonly groupId: string;
  }): Promise<Result<{ readonly id: string }, LibraryLifecycleError>>;
}

export async function dissolveGroupLifecycle(options: {
  readonly groups: VirtualGroupService;
  readonly groupId: string;
  readonly previews?: PreviewService | undefined;
  readonly executeTransaction?: FileTransactionExecutor;
}): Promise<Result<{ readonly id: string }, LibraryLifecycleError>> {
  const libraryPlan = await options.groups.prepareDissolve(options.groupId);
  if (!libraryPlan.ok) return libraryPlan;

  const previewPlan = options.previews
    ? await options.previews.prepareRemoveGroupBindingById(options.groupId)
    : ok({ steps: [], cleanup: async () => {} });
  if (!previewPlan.ok) return previewPlan;

  const executeTransaction = options.executeTransaction ?? executeFileTransaction;
  const transaction = await executeTransaction([
    ...libraryPlan.value.steps,
    ...previewPlan.value.steps,
  ]);
  if (!transaction.ok) return transaction;
  await previewPlan.value.cleanup();
  return ok({ id: libraryPlan.value.id });
}

function relocationForMember(
  memberRelativePath: string,
  targetDirectoryRelativePath: string,
): PatchRelocation {
  return {
    kind: "patch",
    fromRelativePath: memberRelativePath,
    toRelativePath: win32.join(targetDirectoryRelativePath, win32.basename(memberRelativePath)),
  };
}

/**
 * 把组展开成成员补丁的迁移记录：组的文件移动不会经过单补丁生命周期，
 * 不展开就会留下指向旧库路径的安装记录。
 */
async function moveRelocations(
  groups: VirtualGroupService | undefined,
  items: readonly MoveLibraryItemsItem[],
  targetDirectoryRelativePath: string,
): Promise<Result<readonly PatchRelocation[], LibraryLifecycleError>> {
  const relocations: PatchRelocation[] = [];
  for (const item of items) {
    if (item.kind === "patch") {
      relocations.push(relocationForMember(item.sourceRelativePath, targetDirectoryRelativePath));
      continue;
    }
    if (groups === undefined) return err({ code: "GROUP_SERVICE_REQUIRED" });
    const group = await groups.get(item.groupId);
    if (!group.ok) return group;
    for (const memberRelativePath of group.value.memberRelativePaths) {
      relocations.push(relocationForMember(memberRelativePath, targetDirectoryRelativePath));
    }
  }
  return ok(
    relocations.filter(
      (relocation) => pathKey(relocation.fromRelativePath) !== pathKey(relocation.toRelativePath),
    ),
  );
}

export function createLibraryLifecycleService(
  options: LibraryLifecycleOptions,
): LibraryLifecycleService {
  const executeTransaction = options.executeTransaction ?? executeFileTransaction;
  const installAvailable = (): Result<InstallService, { readonly code: string }> =>
    options.install();
  return {
    async recycleMany(items) {
      const install = installAvailable();
      if (!install.ok && install.error.code !== "GAME_DIRECTORY_REQUIRED") return install;
      const disablePlan = install.ok
        ? await install.value.prepareDisableMany(items)
        : ok({ steps: [], cleanup: async () => {} });
      if (!disablePlan.ok) return disablePlan;
      const recyclePlan = await options.recycle.prepareRecycleMany(items);
      if (!recyclePlan.ok) return recyclePlan;
      const previewPlan = options.previews
        ? await options.previews.prepareRecycleMany(recyclePlan.value.entries)
        : ok({ steps: [] });
      if (!previewPlan.ok) return previewPlan;
      const transaction = await executeTransaction([
        ...disablePlan.value.steps,
        ...recyclePlan.value.steps,
        ...previewPlan.value.steps,
      ]);
      if (!transaction.ok) return transaction;
      await disablePlan.value.cleanup();
      await recyclePlan.value.cleanup();
      return { ok: true, value: { entries: recyclePlan.value.entries } };
    },
    async moveMany(request) {
      const groupOverrides = options.groups === undefined ? {} : { groups: options.groups };
      const libraryPlan = await prepareMoveLibraryItems(
        { ...request, libraryRoot: options.libraryRoot },
        groupOverrides,
      );
      if (!libraryPlan.ok) return libraryPlan;
      const relocations = await moveRelocations(
        options.groups,
        request.items,
        request.targetDirectoryRelativePath,
      );
      if (!relocations.ok) return relocations;
      const install = installAvailable();
      if (!install.ok && install.error.code !== "GAME_DIRECTORY_REQUIRED") return install;
      const installationPlan = install.ok
        ? await install.value.prepareRelocateMany(relocations.value)
        : ok({ steps: [] });
      if (!installationPlan.ok) return installationPlan;
      const previewPlan = options.previews
        ? await options.previews.prepareMoveMany(relocations.value)
        : ok({ steps: [] });
      if (!previewPlan.ok) return previewPlan;
      const presetPlan = options.presets
        ? await options.presets.prepareRelocateMany(relocations.value)
        : ok({ steps: [] });
      if (!presetPlan.ok) return presetPlan;
      const transaction = await executeTransaction([
        ...libraryPlan.value.steps,
        ...installationPlan.value.steps,
        ...previewPlan.value.steps,
        ...presetPlan.value.steps,
      ]);
      return transaction.ok
        ? { ok: true, value: { relativePaths: libraryPlan.value.relativePaths } }
        : transaction;
    },
    async move(request) {
      if (request.kind === "group" && options.groups === undefined) {
        return err({ code: "GROUP_SERVICE_REQUIRED" });
      }
      const groupOverrides = options.groups === undefined ? {} : { groups: options.groups };
      const libraryPlan = await prepareMoveLibraryItem(
        { ...request, libraryRoot: options.libraryRoot },
        groupOverrides,
      );
      if (!libraryPlan.ok) return libraryPlan;
      let relocations: readonly PatchRelocation[];
      if (request.kind === "patch") {
        relocations =
          pathKey(request.sourceRelativePath) === pathKey(libraryPlan.value.relativePath)
            ? []
            : [
                {
                  kind: "patch",
                  fromRelativePath: request.sourceRelativePath,
                  toRelativePath: libraryPlan.value.relativePath,
                },
              ];
      } else {
        const expanded = await moveRelocations(
          options.groups,
          [{ kind: "group", groupId: request.groupId }],
          request.targetDirectoryRelativePath,
        );
        if (!expanded.ok) return expanded;
        relocations = expanded.value;
      }
      const install = installAvailable();
      if (!install.ok && install.error.code !== "GAME_DIRECTORY_REQUIRED") return install;
      const installationPlan = install.ok
        ? await install.value.prepareRelocateMany(relocations)
        : ok({ steps: [] });
      if (!installationPlan.ok) return installationPlan;
      const previewPlan = options.previews
        ? await options.previews.prepareMoveMany(relocations)
        : ok({ steps: [] });
      if (!previewPlan.ok) return previewPlan;
      const presetPlan = options.presets
        ? await options.presets.prepareRelocateMany(relocations)
        : ok({ steps: [] });
      if (!presetPlan.ok) return presetPlan;
      const transaction = await executeTransaction([
        ...libraryPlan.value.steps,
        ...installationPlan.value.steps,
        ...previewPlan.value.steps,
        ...presetPlan.value.steps,
      ]);
      return transaction.ok ? ok({ relativePath: libraryPlan.value.relativePath }) : transaction;
    },

    dissolveGroup(request) {
      if (options.groups === undefined) {
        return Promise.resolve({
          ok: false,
          error: { code: "GROUP_SERVICE_REQUIRED" },
        } as const);
      }
      return dissolveGroupLifecycle({
        executeTransaction,
        groupId: request.groupId,
        groups: options.groups,
        previews: options.previews,
      });
    },

    async recycle(request) {
      const result = await this.recycleMany([request]);
      if (!result.ok) return result;
      const entry = result.value.entries[0];
      return entry === undefined
        ? { ok: false, error: { code: "RECYCLE_IO" } }
        : { ok: true, value: { entry } };
    },
  };
}
