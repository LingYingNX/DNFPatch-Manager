import { ipcMain } from "electron";
import type { LibraryLifecycleService } from "../../core/application/library-lifecycle-service";
import type { AsyncMutex } from "../../core/concurrency/async-mutex";
import {
  IPC_CHANNELS,
  MoveItemRequestSchema,
  MoveItemsRequestSchema,
} from "../../shared/ipc-contracts";
import { toApiResult } from "./api-result";
import { createValidatedHandler } from "./validated-handler";

type MoveIpcDependencies = {
  readonly lifecycle: LibraryLifecycleService;
  readonly mutationMutex: AsyncMutex;
};

export function registerMoveIpc({ lifecycle, mutationMutex }: MoveIpcDependencies): void {
  ipcMain.removeHandler(IPC_CHANNELS.moveItem);
  const moveItem = createValidatedHandler(MoveItemRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => {
      return toApiResult(await lifecycle.move(request));
    }),
  );
  ipcMain.handle(IPC_CHANNELS.moveItem, (_event, input: unknown) => moveItem(input));

  ipcMain.removeHandler(IPC_CHANNELS.moveItems);
  const moveItems = createValidatedHandler(MoveItemsRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => {
      return toApiResult(await lifecycle.moveMany(request));
    }),
  );
  ipcMain.handle(IPC_CHANNELS.moveItems, (_event, input: unknown) => moveItems(input));
}
