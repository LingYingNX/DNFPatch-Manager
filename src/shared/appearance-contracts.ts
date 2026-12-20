import { z } from "zod";
import { AppearanceSettingsSchema } from "../core/state/schemas";
import type { ApiResult } from "./ipc-contracts";

export const AppearanceSettingsDtoSchema = AppearanceSettingsSchema;
export type AppearanceSettingsDto = z.infer<typeof AppearanceSettingsDtoSchema>;

export const UpdateAppearanceRequestSchema = AppearanceSettingsDtoSchema;

export const WallpaperSlotSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);
export type WallpaperSlot = z.infer<typeof WallpaperSlotSchema>;

export const DynamicWallpaperTypeSchema = z.enum(["video", "web", "scene", "other"]);
export type DynamicWallpaperType = z.infer<typeof DynamicWallpaperTypeSchema>;

export const DynamicWallpaperDtoSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  type: DynamicWallpaperTypeSchema,
  embeddable: z.boolean(),
  previewUrl: z.string().min(1).nullable(),
});
export type DynamicWallpaperDto = z.infer<typeof DynamicWallpaperDtoSchema>;

export const DynamicWallpaperListDtoSchema = z.object({
  /** 已指定目录且扫到了壁纸项目。 */
  installed: z.boolean(),
  /** 用户是否已在设置里指定 Wallpaper Engine 目录。 */
  configured: z.boolean(),
  items: z.array(DynamicWallpaperDtoSchema),
});
export type DynamicWallpaperListDto = z.infer<typeof DynamicWallpaperListDtoSchema>;

export const ActiveDynamicWallpaperDtoSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  type: z.enum(["video", "web"]),
  previewUrl: z.string().min(1).nullable(),
  playbackUrl: z.string().min(1),
});
export type ActiveDynamicWallpaperDto = z.infer<typeof ActiveDynamicWallpaperDtoSchema>;

export const WallpaperStateDtoSchema = z.object({
  slots: z.tuple([
    z.string().min(1).nullable(),
    z.string().min(1).nullable(),
    z.string().min(1).nullable(),
    z.string().min(1).nullable(),
    z.string().min(1).nullable(),
  ]),
  activeSlot: WallpaperSlotSchema.nullable(),
  dynamic: ActiveDynamicWallpaperDtoSchema.nullable(),
});
export type WallpaperStateDto = z.infer<typeof WallpaperStateDtoSchema>;

export const AppearanceBundleDtoSchema = z.object({
  appearance: AppearanceSettingsDtoSchema,
  wallpaper: WallpaperStateDtoSchema,
});
export type AppearanceBundleDto = z.infer<typeof AppearanceBundleDtoSchema>;

export type WallpaperSlotRequest = { readonly slot: WallpaperSlot };
export type SetDynamicWallpaperRequest = { readonly id: string | null };
export type AppearanceApi = {
  readonly getAppearance: () => Promise<ApiResult<AppearanceBundleDto>>;
  readonly updateAppearance: (
    request: AppearanceSettingsDto,
  ) => Promise<ApiResult<{ readonly appearance: AppearanceSettingsDto }>>;
  readonly importWallpaper: (
    request: WallpaperSlotRequest,
  ) => Promise<ApiResult<AppearanceBundleDto>>;
  readonly activateWallpaper: (
    request: WallpaperSlotRequest,
  ) => Promise<ApiResult<AppearanceBundleDto>>;
  readonly deleteWallpaper: (
    request: WallpaperSlotRequest,
  ) => Promise<ApiResult<AppearanceBundleDto>>;
  readonly listDynamicWallpapers: () => Promise<ApiResult<DynamicWallpaperListDto>>;
  readonly setDynamicWallpaper: (
    request: SetDynamicWallpaperRequest,
  ) => Promise<ApiResult<AppearanceBundleDto>>;
};

export const WallpaperImportRequestSchema = z.object({ slot: WallpaperSlotSchema });
export const WallpaperSlotRequestSchema = z.object({ slot: WallpaperSlotSchema });
export const SetDynamicWallpaperRequestSchema = z.object({
  id: z.string().min(1).max(1024).nullable(),
});
