import type { PatchToolPaths } from "../../shared/patch-tools";
import type { Result } from "../../shared/result";
import {
  type AtomicJsonStore,
  createAtomicJsonStore,
  readOrFallback,
  type StateStoreError,
} from "../state/atomic-json-store";
import { type AppSettings, AppSettingsSchema, defaultAppSettings } from "../state/schemas";

export function createAppSettingsStore(file: string): AtomicJsonStore<AppSettings> {
  return createAtomicJsonStore(file, AppSettingsSchema);
}

export async function readAppSettings(
  store: AtomicJsonStore<AppSettings>,
): Promise<Result<AppSettings, StateStoreError>> {
  return readOrFallback(store, defaultAppSettings);
}

export function withGameDirectory(
  settings: AppSettings,
  gameDirectory: string | null,
): AppSettings {
  return { ...settings, gameDirectory };
}

export function withPatchLibraryDirectory(
  settings: AppSettings,
  patchLibraryDirectory: string | null,
): AppSettings {
  return { ...settings, patchLibraryDirectory };
}

export function withWallpaperEngineDirectory(
  settings: AppSettings,
  wallpaperEngineDirectory: string | null,
): AppSettings {
  return { ...settings, wallpaperEngineDirectory };
}

export function withPatchTools(settings: AppSettings, patchTools: PatchToolPaths): AppSettings {
  return { ...settings, patchTools };
}
