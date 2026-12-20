import type { ActiveDynamicWallpaperDto } from "../../shared/appearance-contracts";

type Props = {
  readonly wallpaper: ActiveDynamicWallpaperDto | null;
};

/** 软件窗口内的动态壁纸背景层：视频类用循环静音 <video>，网页类用沙箱 <iframe>。 */
export function DynamicWallpaperLayer({ wallpaper }: Props): React.JSX.Element | null {
  if (wallpaper === null) return null;
  return (
    <div
      className="app-shell-dynamic-wallpaper"
      data-testid="dynamic-wallpaper-layer"
      data-wallpaper-type={wallpaper.type}
    >
      {wallpaper.type === "video" ? (
        <video
          aria-hidden="true"
          autoPlay
          key={wallpaper.id}
          loop
          muted
          playsInline
          src={wallpaper.playbackUrl}
          tabIndex={-1}
        />
      ) : (
        <iframe
          allow="autoplay"
          key={wallpaper.id}
          sandbox="allow-scripts allow-same-origin"
          src={wallpaper.playbackUrl}
          tabIndex={-1}
          title={`动态壁纸：${wallpaper.title}`}
        />
      )}
    </div>
  );
}
