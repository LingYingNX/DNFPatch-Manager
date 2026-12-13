import { ok, type Result } from "../../shared/result";
import type { FileTransactionStep } from "../filesystem/file-transaction";
import { normalizeRelativePath } from "../paths/relative-path";
import {
  createAtomicJsonStore,
  readOrFallback,
  type StateStoreError,
} from "../state/atomic-json-store";
import { type CategoryOrderState, CategoryOrderStateSchema } from "../state/schemas";

export type CategoryOrderService = {
  readonly getAll: () => Promise<Result<CategoryOrderState["orders"], StateStoreError>>;
  readonly get: (parentRelativePath: string) => Promise<Result<readonly string[], StateStoreError>>;
  readonly set: (
    parentRelativePath: string,
    orderedChildRelativePaths: readonly string[],
  ) => Promise<Result<void, StateStoreError>>;
  readonly move: (request: CategoryOrderMove) => Promise<Result<void, StateStoreError>>;
  readonly relocate: (
    sourceRelativePath: string,
    targetRelativePath: string,
  ) => Promise<Result<void, StateStoreError>>;
  readonly prepareMove: (
    request: CategoryOrderMove,
  ) => Promise<Result<{ readonly steps: readonly FileTransactionStep[] }, StateStoreError>>;
  readonly prepareRelocate: (
    sourceRelativePath: string,
    targetRelativePath: string,
  ) => Promise<Result<{ readonly steps: readonly FileTransactionStep[] }, StateStoreError>>;
};

export type CategoryOrderMove = {
  readonly sourceRelativePath: string;
  readonly targetRelativePath: string;
  readonly sourceParentRelativePath: string;
  readonly sourceParentChildRelativePaths: readonly string[];
  readonly targetParentRelativePath: string;
  readonly targetParentChildRelativePaths: readonly string[];
};

function relocateRelativePath(
  relativePath: string,
  sourceRelativePath: string,
  targetRelativePath: string,
): string {
  const normalizedPath = normalizeRelativePath(relativePath);
  const normalizedSource = normalizeRelativePath(sourceRelativePath);
  if (normalizedPath.toLocaleLowerCase() === normalizedSource.toLocaleLowerCase()) {
    return targetRelativePath;
  }
  const prefix = `${normalizedSource}\\`;
  return normalizedPath.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase())
    ? `${targetRelativePath}${normalizedPath.slice(normalizedSource.length)}`
    : normalizedPath;
}

export function createCategoryOrderService(file: string): CategoryOrderService {
  const store = createAtomicJsonStore(file, CategoryOrderStateSchema);

  const read = (): Promise<Result<CategoryOrderState, StateStoreError>> =>
    readOrFallback(store, () => ({ formatVersion: 1, orders: {} }));

  const relocateState = (
    state: CategoryOrderState,
    sourceRelativePath: string,
    targetRelativePath: string,
  ): CategoryOrderState => {
    const source = normalizeRelativePath(sourceRelativePath);
    const target = normalizeRelativePath(targetRelativePath);
    const orders: Record<string, string[]> = {};
    for (const [parentRelativePath, childRelativePaths] of Object.entries(state.orders)) {
      const nextParent = relocateRelativePath(parentRelativePath, source, target);
      orders[nextParent] = childRelativePaths.map((childRelativePath) =>
        relocateRelativePath(childRelativePath, source, target),
      );
    }
    return { formatVersion: 1, orders };
  };

  const moveState = (state: CategoryOrderState, request: CategoryOrderMove): CategoryOrderState => {
    const sourceParentRelativePath = normalizeRelativePath(request.sourceParentRelativePath);
    const targetParentRelativePath = normalizeRelativePath(request.targetParentRelativePath);
    const sourceRelativePath = normalizeRelativePath(request.sourceRelativePath);
    const targetRelativePath = normalizeRelativePath(request.targetRelativePath);
    const orders: Record<string, string[]> = {};
    for (const [parentRelativePath, childRelativePaths] of Object.entries(state.orders)) {
      const normalizedParent = normalizeRelativePath(parentRelativePath);
      if (
        normalizedParent.toLocaleLowerCase() === sourceParentRelativePath.toLocaleLowerCase() ||
        normalizedParent.toLocaleLowerCase() === targetParentRelativePath.toLocaleLowerCase()
      ) {
        continue;
      }
      const nextParent = relocateRelativePath(
        normalizedParent,
        sourceRelativePath,
        targetRelativePath,
      );
      orders[nextParent] = childRelativePaths.map((childRelativePath) =>
        relocateRelativePath(childRelativePath, sourceRelativePath, targetRelativePath),
      );
    }
    orders[sourceParentRelativePath] =
      request.sourceParentChildRelativePaths.map(normalizeRelativePath);
    orders[targetParentRelativePath] =
      request.targetParentChildRelativePaths.map(normalizeRelativePath);
    return { formatVersion: 1, orders };
  };

  return {
    async getAll() {
      const result = await read();
      return result.ok ? ok(result.value.orders) : result;
    },
    async get(parentRelativePath) {
      const result = await read();
      return result.ok ? ok(result.value.orders[parentRelativePath] ?? []) : result;
    },
    async set(parentRelativePath, orderedChildRelativePaths) {
      const result = await read();
      if (!result.ok) {
        return result;
      }
      return store.write({
        formatVersion: 1,
        orders: { ...result.value.orders, [parentRelativePath]: [...orderedChildRelativePaths] },
      });
    },
    async move(request) {
      const result = await read();
      if (!result.ok) return result;
      return store.write(moveState(result.value, request));
    },
    async prepareMove(request) {
      const result = await read();
      if (!result.ok) return result;
      const next = moveState(result.value, request);
      return ok({
        steps: [
          {
            apply: async () => {
              const written = await store.write(next);
              if (!written.ok) throw new Error("Unable to move category order");
            },
            compensate: async () => {
              const written = await store.write(result.value);
              if (!written.ok) throw new Error("Unable to restore category order");
            },
          },
        ],
      });
    },
    async relocate(sourceRelativePath, targetRelativePath) {
      const result = await read();
      if (!result.ok) return result;
      return store.write(relocateState(result.value, sourceRelativePath, targetRelativePath));
    },
    async prepareRelocate(sourceRelativePath, targetRelativePath) {
      const result = await read();
      if (!result.ok) return result;
      const next = relocateState(result.value, sourceRelativePath, targetRelativePath);
      return ok({
        steps: [
          {
            apply: async () => {
              const written = await store.write(next);
              if (!written.ok) throw new Error("Unable to relocate category order");
            },
            compensate: async () => {
              const written = await store.write(result.value);
              if (!written.ok) throw new Error("Unable to restore category order");
            },
          },
        ],
      });
    },
  };
}
