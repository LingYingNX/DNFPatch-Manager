import { ipcMain } from "electron";
import type { ZodType } from "zod";
import type { AsyncMutex } from "../../core/concurrency/async-mutex";
import type { PresetService } from "../../core/presets/preset-service";
import { type ApiResult, IPC_CHANNELS } from "../../shared/ipc-contracts";
import {
  AddItemsToPresetRequestSchema,
  CreatePresetRequestSchema,
  DeletePresetRequestSchema,
  InstallPresetRequestSchema,
  RenamePresetRequestSchema,
} from "../../shared/preset-contracts";
import { toApiResult } from "./api-result";
import { createValidatedHandler } from "./validated-handler";

function register<T, U>(
  channel: string,
  schema: ZodType<T>,
  action: (request: T) => Promise<ApiResult<U>>,
): void {
  ipcMain.removeHandler(channel);
  const handler = createValidatedHandler(schema, action);
  ipcMain.handle(channel, (_event, input: unknown) => handler(input));
}

type PresetIpcOptions = {
  readonly service: PresetService;
  readonly mutationMutex: AsyncMutex;
};

export function registerPresetIpc({ service, mutationMutex }: PresetIpcOptions): void {
  ipcMain.removeHandler(IPC_CHANNELS.presetsList);
  ipcMain.handle(IPC_CHANNELS.presetsList, async () => toApiResult(await service.list()));

  register(IPC_CHANNELS.presetsCreate, CreatePresetRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => toApiResult(await service.create(request))),
  );
  register(IPC_CHANNELS.presetsRename, RenamePresetRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => toApiResult(await service.rename(request))),
  );
  register(IPC_CHANNELS.presetsDelete, DeletePresetRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => toApiResult(await service.remove(request))),
  );
  register(IPC_CHANNELS.presetsAddItems, AddItemsToPresetRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => toApiResult(await service.addItems(request))),
  );
  register(IPC_CHANNELS.presetsInstall, InstallPresetRequestSchema, (request) =>
    mutationMutex.runExclusive(async () => toApiResult(await service.install(request.id))),
  );
}
