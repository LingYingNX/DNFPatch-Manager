import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppearanceBundleDto,
  AppearanceSettingsDto,
  DynamicWallpaperListDto,
  WallpaperSlot,
} from "../../shared/appearance-contracts";
import { defaultAppearanceSettings } from "../../shared/appearance-defaults";
import type { DnfApi } from "../../shared/ipc-contracts";
import type { Notice } from "./model";

const EMPTY_WALLPAPER: AppearanceBundleDto["wallpaper"] = {
  slots: [null, null, null, null, null],
  activeSlot: null,
  dynamic: null,
};
const MINIMUM_WALLPAPER_CONTRAST_PERCENT = 50;
const APPEARANCE_PERSIST_DELAY_MS = 250;
// 壁纸可平移的外扩量（容器百分比）。左右 2 倍、上下 6 倍于原 24% 参数。
// 必须与 toolbar.css 中 .app-shell::before 的 inset 保持一致：
// position 走到 0/100 时位移正好顶到外扩边界，外扩量小于该值就会露出底色。
// 注意这同时决定壁纸缩放：外扩越大，cover 放得越大，可见画面越放大。
const WALLPAPER_PAN_MARGIN_X_PERCENT = 48;
const WALLPAPER_PAN_MARGIN_Y_PERCENT = 144;

function wallpaperPanOffset(position: number, marginPercent: number): string {
  const offset = ((50 - position) * marginPercent) / (50 + marginPercent);
  return `${offset}%`;
}

/**
 * 动态壁纸默认铺满窗口（inset: 0），没有静态壁纸那种外扩余量。
 * 平移只在缩放产生的溢出范围内移动：scale = 1 时偏移恒为 0，不会露出底色。
 */
function dynamicWallpaperPanOffset(position: number, scalePercent: number): string {
  const zoom = Math.max(1, scalePercent / 100);
  return `${(50 - position) * (zoom - 1)}%`;
}

function wallpaperTemperatureFilter(temperature: number): string {
  const magnitude = Math.abs(temperature) / 100;
  const hue = temperature > 0 ? -magnitude * 18 : magnitude * 18;
  return `sepia(${magnitude * 0.35}) hue-rotate(${hue}deg)`;
}

export function useAppearance(
  client: DnfApi | undefined,
  showNotice: (notice: Notice | null) => void,
) {
  const [appearance, setAppearance] = useState<AppearanceSettingsDto>(defaultAppearanceSettings());
  const [wallpaper, setWallpaper] = useState(EMPTY_WALLPAPER);
  const [busy, setBusy] = useState(false);
  const [dynamicWallpapers, setDynamicWallpapers] = useState<DynamicWallpaperListDto | null>(null);
  const [dynamicWallpapersLoading, setDynamicWallpapersLoading] = useState(false);
  const pendingAppearanceRef = useRef<AppearanceSettingsDto | null>(null);
  const persistedAppearanceRef = useRef<AppearanceSettingsDto>(appearance);
  const persistTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    const activeName = wallpaper.activeSlot === null ? null : wallpaper.slots[wallpaper.activeSlot];
    const dynamicControls = appearance.dynamicWallpaper;
    const navigationFontColor =
      appearance.theme === "high-contrast" ? "#FFFFFFFF" : appearance.navigationFontColor;
    const patchCardFontColor =
      appearance.theme === "high-contrast" ? "#FFFFFFFF" : appearance.patchCardFontColor;
    root.dataset["theme"] = appearance.theme;
    root.style.setProperty("--appearance-temperature", `${appearance.temperature}`);
    root.style.setProperty("--appearance-saturation", `${appearance.saturation}%`);
    root.style.setProperty(
      "--appearance-contrast",
      `${Math.max(MINIMUM_WALLPAPER_CONTRAST_PERCENT, appearance.contrast)}%`,
    );
    root.style.setProperty("--wallpaper-scale", `${appearance.scale / 100}`);
    root.style.setProperty("--wallpaper-opacity", `${appearance.opacity / 100}`);
    root.style.setProperty("--wallpaper-blur", `${appearance.blur}px`);
    root.style.setProperty("--wallpaper-position-x", `${appearance.positionX}%`);
    root.style.setProperty("--wallpaper-position-y", `${appearance.positionY}%`);
    root.style.setProperty(
      "--wallpaper-offset-x",
      wallpaperPanOffset(appearance.positionX, WALLPAPER_PAN_MARGIN_X_PERCENT),
    );
    root.style.setProperty(
      "--wallpaper-offset-y",
      wallpaperPanOffset(appearance.positionY, WALLPAPER_PAN_MARGIN_Y_PERCENT),
    );
    root.style.setProperty(
      "--wallpaper-temperature-filter",
      wallpaperTemperatureFilter(appearance.temperature),
    );
    // 动态壁纸使用独立的参数变量，与静态壁纸互不影响。
    root.style.setProperty("--dynamic-wallpaper-scale", `${dynamicControls.scale / 100}`);
    root.style.setProperty("--dynamic-wallpaper-opacity", `${dynamicControls.opacity / 100}`);
    root.style.setProperty("--dynamic-wallpaper-blur", `${dynamicControls.blur}px`);
    root.style.setProperty(
      "--dynamic-wallpaper-offset-x",
      dynamicWallpaperPanOffset(dynamicControls.positionX, dynamicControls.scale),
    );
    root.style.setProperty(
      "--dynamic-wallpaper-offset-y",
      dynamicWallpaperPanOffset(dynamicControls.positionY, dynamicControls.scale),
    );
    root.style.setProperty(
      "--dynamic-wallpaper-temperature-filter",
      wallpaperTemperatureFilter(dynamicControls.temperature),
    );
    root.style.setProperty("--dynamic-wallpaper-saturation", `${dynamicControls.saturation}%`);
    root.style.setProperty(
      "--dynamic-wallpaper-contrast",
      `${Math.max(MINIMUM_WALLPAPER_CONTRAST_PERCENT, dynamicControls.contrast)}%`,
    );
    root.style.setProperty("--selected-tint", appearance.selectedTint);
    root.style.setProperty("--navigation-font-color", navigationFontColor);
    root.style.setProperty("--patch-card-font-color", patchCardFontColor);
    root.style.setProperty(
      "--wallpaper-image",
      activeName === null ? "none" : `url("dnf-asset://wallpaper/${activeName}")`,
    );
  }, [appearance, wallpaper]);

  const applyBundle = useCallback((bundle: AppearanceBundleDto) => {
    pendingAppearanceRef.current = null;
    persistedAppearanceRef.current = bundle.appearance;
    setAppearance(bundle.appearance);
    setWallpaper(bundle.wallpaper);
  }, []);

  const persistPending = useCallback(async (): Promise<void> => {
    const pending = pendingAppearanceRef.current;
    if (pending === null || client === undefined) return;
    pendingAppearanceRef.current = null;
    try {
      const result = await client.updateAppearance(pending);
      if (result.ok) {
        persistedAppearanceRef.current = pending;
        return;
      }
      if (pendingAppearanceRef.current === null) {
        setAppearance(persistedAppearanceRef.current);
      }
      showNotice({ tone: "error", message: result.error.message });
    } catch {
      if (pendingAppearanceRef.current === null) {
        setAppearance(persistedAppearanceRef.current);
      }
      showNotice({ tone: "error", message: "保存外观设置失败。" });
    }
  }, [client, showNotice]);

  // 拖动滑杆会连续触发几十次更新：本地即时生效，磁盘写入按 250ms 合并。
  useEffect(
    () => () => {
      if (persistTimerRef.current !== null) window.clearTimeout(persistTimerRef.current);
      void persistPending();
    },
    [persistPending],
  );

  useEffect(() => {
    if (client === undefined) return;
    // 卸载或切换 client 后丢弃在途结果，避免旧结果覆盖新 client 的外观。
    let active = true;
    void client.getAppearance().then((result) => {
      if (!active) return;
      if (result.ok) applyBundle(result.value);
      else showNotice({ tone: "error", message: result.error.message });
    });
    return () => {
      active = false;
    };
  }, [applyBundle, client, showNotice]);

  const update = (next: AppearanceSettingsDto): void => {
    if (client === undefined) return;
    setAppearance(next);
    pendingAppearanceRef.current = next;
    if (persistTimerRef.current !== null) window.clearTimeout(persistTimerRef.current);
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null;
      void persistPending();
    }, APPEARANCE_PERSIST_DELAY_MS);
  };

  const runWallpaper = async (
    action: (slot: WallpaperSlot) => ReturnType<DnfApi["activateWallpaper"]>,
    slot: WallpaperSlot,
  ): Promise<void> => {
    setBusy(true);
    try {
      const result = await action(slot);
      if (result.ok) applyBundle(result.value);
      else showNotice({ tone: "error", message: result.error.message });
    } finally {
      setBusy(false);
    }
  };

  const loadDynamicWallpapers = useCallback(async (): Promise<void> => {
    if (client === undefined) return;
    setDynamicWallpapersLoading(true);
    try {
      const result = await client.listDynamicWallpapers();
      if (result.ok) setDynamicWallpapers(result.value);
      else showNotice({ tone: "error", message: result.error.message });
    } catch {
      showNotice({ tone: "error", message: "读取 Wallpaper Engine 壁纸失败。" });
    } finally {
      setDynamicWallpapersLoading(false);
    }
  }, [client, showNotice]);

  const setDynamicWallpaper = async (id: string | null): Promise<void> => {
    if (client === undefined) return;
    setBusy(true);
    try {
      const result = await client.setDynamicWallpaper({ id });
      if (result.ok) applyBundle(result.value);
      else showNotice({ tone: "error", message: result.error.message });
    } catch {
      showNotice({ tone: "error", message: "设置动态壁纸失败。" });
    } finally {
      setBusy(false);
    }
  };

  return {
    appearance,
    busy,
    wallpaper,
    update,
    dynamicWallpapers,
    dynamicWallpapersLoading,
    loadDynamicWallpapers,
    setDynamicWallpaper,
    importWallpaper: (slot: WallpaperSlot) =>
      client === undefined
        ? Promise.resolve()
        : runWallpaper((value) => client.importWallpaper({ slot: value }), slot),
    activateWallpaper: (slot: WallpaperSlot) =>
      client === undefined
        ? Promise.resolve()
        : runWallpaper((value) => client.activateWallpaper({ slot: value }), slot),
    deleteWallpaper: (slot: WallpaperSlot) =>
      client === undefined
        ? Promise.resolve()
        : runWallpaper((value) => client.deleteWallpaper({ slot: value }), slot),
  };
}
