import { realpath, stat } from "node:fs/promises";
import { protocol } from "electron";
import {
  resolveWallpaperFilePath,
  resolveWallpaperProtocolUrl,
  wallpaperContentType,
} from "../core/wallpapers/wallpaper-engine";
import type { WallpaperEngineCatalog } from "../core/wallpapers/wallpaper-engine-catalog";
import { isPathWithin } from "../shared/path-key";
import { createFileRangeResponse } from "./file-response";
import { WALLPAPER_SCHEME } from "./library-schemes";

/**
 * 提供 `dnf-wallpaper://project/<id>/<相对路径>`：
 * 只服务已扫描到的 Wallpaper Engine 项目目录内的文件（预览图、视频、网页壁纸及其静态资源）。
 */
export function registerWallpaperEngineProtocol(catalog: WallpaperEngineCatalog): void {
  try {
    protocol.unhandle(WALLPAPER_SCHEME);
  } catch {
    // 首次启动时该 scheme 还没有 handler。
  }
  protocol.handle(WALLPAPER_SCHEME, async (request) => {
    const target = resolveWallpaperProtocolUrl(request.url);
    if (!target.ok) return new Response(null, { status: 404 });
    const project = await catalog.getProject(target.value.projectId);
    if (project === undefined) return new Response(null, { status: 404 });
    const absolutePath = resolveWallpaperFilePath(project.directory, target.value.relativePath);
    if (absolutePath === null) return new Response(null, { status: 404 });

    try {
      const metadata = await stat(absolutePath);
      if (!metadata.isFile()) return new Response(null, { status: 404 });
      // 两边都 realpath 再比较，既防止项目内符号链接越界，也兼容 8.3 短路径。
      const [realDirectory, realFile] = await Promise.all([
        realpath(project.directory),
        realpath(absolutePath),
      ]);
      if (!isPathWithin(realFile, realDirectory)) return new Response(null, { status: 404 });
      return await createFileRangeResponse(
        absolutePath,
        metadata.size,
        wallpaperContentType(absolutePath),
        request.headers.get("range"),
      );
    } catch (error) {
      if (error instanceof Error) return new Response(null, { status: 404 });
      throw error;
    }
  });
}
