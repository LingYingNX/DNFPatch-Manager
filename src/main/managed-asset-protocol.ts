import { readFile } from "node:fs/promises";
import { win32 } from "node:path";
import { nativeImage, protocol } from "electron";
import { resolveManagedAssetUrl } from "../core/assets/managed-image-assets";
import { statLibraryPreviewFile } from "../core/library/library-preview";
import type { AppPaths } from "./app-paths";
import { createFileRangeResponse } from "./file-response";
import {
  ASSET_SCHEME,
  ASSET_SCHEME_PRIVILEGES,
  LIBRARY_SCHEME,
  LIBRARY_SCHEME_PRIVILEGES,
  WALLPAPER_SCHEME,
  WALLPAPER_SCHEME_PRIVILEGES,
} from "./library-schemes";
import { readOrCreateThumbnail } from "./preview-thumbnails";

protocol.registerSchemesAsPrivileged([
  { scheme: ASSET_SCHEME, privileges: ASSET_SCHEME_PRIVILEGES },
  { scheme: LIBRARY_SCHEME, privileges: LIBRARY_SCHEME_PRIVILEGES },
  { scheme: WALLPAPER_SCHEME, privileges: WALLPAPER_SCHEME_PRIVILEGES },
]);

export function registerManagedAssetProtocol(paths: AppPaths): void {
  const roots = {
    previewRoot: win32.join(paths.dataRoot, "previews"),
    wallpaperRoot: win32.join(paths.dataRoot, "wallpapers"),
  };
  const thumbnailRoot = win32.join(paths.dataRoot, "previews", "thumbs");
  const createImage = (path: string) => nativeImage.createFromPath(path);
  protocol.handle(ASSET_SCHEME, async (request) => {
    const resolved = resolveManagedAssetUrl(roots, request.url);
    if (!resolved.ok) return new Response(null, { status: 404 });
    try {
      const requestUrl = new URL(request.url);
      if (requestUrl.searchParams.get("thumb") === "1") {
        const thumbnail = await readOrCreateThumbnail({
          cacheRoot: thumbnailRoot,
          createImage,
          sourcePath: resolved.value,
        });
        if (thumbnail !== null) {
          return new Response(new Uint8Array(thumbnail), {
            headers: {
              "Content-Type": "image/png",
              "Content-Length": String(thumbnail.byteLength),
              "Cache-Control": "public, max-age=31536000, immutable",
            },
          });
        }
      }
      const extension = win32.extname(resolved.value).slice(1).toLocaleLowerCase();
      const mime = extension === "jpg" ? "jpeg" : extension;
      const data = await readFile(resolved.value);
      return new Response(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), {
        headers: {
          "Content-Type": `image/${mime}`,
          "Content-Length": String(data.byteLength),
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      });
    } catch (error) {
      if (error instanceof Error) return new Response(null, { status: 404 });
      throw error;
    }
  });
}

export function registerLibraryPreviewProtocol(paths: AppPaths): void {
  const thumbnailRoot = win32.join(paths.dataRoot, "previews", "thumbs");
  const createImage = (path: string) => nativeImage.createFromPath(path);
  try {
    protocol.unhandle(LIBRARY_SCHEME);
  } catch {
    // 首次启动时该 scheme 还没有 handler。
  }
  protocol.handle(LIBRARY_SCHEME, async (request) => {
    const info = await statLibraryPreviewFile(paths.libraryRoot, request.url);
    if (!info.ok) return new Response(null, { status: 404 });
    const requestUrl = new URL(request.url);
    const { absolutePath, size, contentType } = info.value;
    const cacheControl = requestUrl.searchParams.has("v")
      ? "public, max-age=31536000, immutable"
      : "no-cache";
    if (requestUrl.searchParams.get("thumb") === "1") {
      const thumbnail = await readOrCreateThumbnail({
        cacheRoot: thumbnailRoot,
        createImage,
        sourcePath: absolutePath,
      });
      if (thumbnail !== null) {
        return new Response(new Uint8Array(thumbnail), {
          headers: {
            "Content-Type": "image/png",
            "Content-Length": String(thumbnail.byteLength),
            "Cache-Control": cacheControl,
          },
        });
      }
    }
    return createFileRangeResponse(
      absolutePath,
      size,
      contentType,
      request.headers.get("range"),
      cacheControl,
    );
  });
}
