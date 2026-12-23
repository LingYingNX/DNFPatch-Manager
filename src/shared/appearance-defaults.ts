export type WallpaperControlSettings = {
  temperature: number;
  saturation: number;
  contrast: number;
  scale: number;
  opacity: number;
  blur: number;
  positionX: number;
  positionY: number;
};

export type WallpaperControlDefaults = Readonly<WallpaperControlSettings>;

export type AppearanceDefaults = WallpaperControlDefaults & {
  readonly theme: "halo";
  readonly dynamicWallpaper: WallpaperControlDefaults;
  readonly categoryTextColor: string;
  readonly selectedTint: string;
  readonly navigationFontColor: string;
  readonly patchCardFontColor: string;
};

export function defaultWallpaperControls(): WallpaperControlDefaults {
  return {
    temperature: 0,
    saturation: 100,
    contrast: 100,
    scale: 100,
    opacity: 50,
    blur: 0,
    positionX: 50,
    positionY: 50,
  };
}

export function defaultAppearanceSettings(): AppearanceDefaults {
  return {
    theme: "halo",
    ...defaultWallpaperControls(),
    dynamicWallpaper: defaultWallpaperControls(),
    categoryTextColor: "#9AA0AE",
    selectedTint: "#5B6BFF",
    navigationFontColor: "#F2F4F8FF",
    patchCardFontColor: "#F2F4F8FF",
  };
}

export function resetWallpaperControls<T extends WallpaperControlDefaults>(appearance: T): T {
  return { ...appearance, ...defaultWallpaperControls() };
}

export function resetDynamicWallpaperControls<
  T extends { readonly dynamicWallpaper: WallpaperControlDefaults },
>(appearance: T): T {
  return { ...appearance, dynamicWallpaper: defaultWallpaperControls() };
}
