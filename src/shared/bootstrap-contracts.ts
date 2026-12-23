import { z } from "zod";
import { AppearanceSettingsDtoSchema, WallpaperStateDtoSchema } from "./appearance-contracts";
import {
  apiResultSchema,
  CategoryStyleStateDtoSchema,
  RecycleEntryDtoSchema,
  WindowStateSchema,
} from "./ipc-contracts";
import { PatchToolPathsSchema } from "./patch-tools";
import { PresetSummarySchema } from "./preset-contracts";
import { RecoveryStateDtoSchema } from "./recovery-contracts";

const GameDirectoryValueSchema = z.object({
  gameDirectory: z.string().nullable(),
});
const PatchLibraryDirectoryValueSchema = z.object({
  patchLibraryDirectory: z.string(),
});
const WallpaperEngineDirectoryValueSchema = z.object({
  wallpaperEngineDirectory: z.string().nullable(),
});
const PatchToolsValueSchema = z.object({
  patchTools: PatchToolPathsSchema,
});
const AppearanceValueSchema = z.object({
  appearance: AppearanceSettingsDtoSchema,
  wallpaper: WallpaperStateDtoSchema,
});
const RecycleListValueSchema = z.object({
  items: z.array(RecycleEntryDtoSchema),
});

export const BootstrapPayloadSchema = z.object({
  gameDirectory: apiResultSchema(GameDirectoryValueSchema),
  patchLibraryDirectory: apiResultSchema(PatchLibraryDirectoryValueSchema),
  wallpaperEngineDirectory: apiResultSchema(WallpaperEngineDirectoryValueSchema),
  patchTools: apiResultSchema(PatchToolsValueSchema),
  appearance: apiResultSchema(AppearanceValueSchema),
  categoryStyles: apiResultSchema(CategoryStyleStateDtoSchema),
  presets: apiResultSchema(z.array(PresetSummarySchema)),
  recycle: apiResultSchema(RecycleListValueSchema),
  recovery: apiResultSchema(RecoveryStateDtoSchema),
  windowState: apiResultSchema(WindowStateSchema),
});
export type BootstrapPayload = z.infer<typeof BootstrapPayloadSchema>;

export const BootstrapResultSchema = apiResultSchema(BootstrapPayloadSchema);
export type BootstrapResult = z.infer<typeof BootstrapResultSchema>;
