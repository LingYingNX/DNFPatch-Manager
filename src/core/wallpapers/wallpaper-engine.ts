import { win32 } from "node:path";
import { isPathWithin } from "../../shared/path-key";
import { isSafeRelativePath } from "../../shared/relative-path-guard";
import { err, ok, type Result } from "../../shared/result";
import { WALLPAPER_SCHEME } from "../../shared/wallpaper-scheme";
import { normalizedPathKey } from "../paths/relative-path";

export type WallpaperEngineSource = "workshop" | "default" | "my";

export type WallpaperEngineKind = "video" | "web" | "scene" | "other";

export type WallpaperEngineProjectJson = {
  readonly title: string | null;
  readonly type: string;
  readonly file: string | null;
  readonly preview: string | null;
};

export type WallpaperEngineProject = {
  readonly id: string;
  readonly source: WallpaperEngineSource;
  readonly directory: string;
  readonly title: string;
  readonly type: WallpaperEngineKind;
  /** 能否在软件窗口内渲染：仅 video（mp4/webm）与 web（html/htm）且入口文件存在。 */
  readonly embeddable: boolean;
  readonly entryRelativePath: string | null;
  readonly previewRelativePath: string | null;
};

export const WALLPAPER_VIDEO_EXTENSIONS = new Set([".mp4", ".webm"]);
export const WALLPAPER_WEB_EXTENSIONS = new Set([".html", ".htm"]);
export const WALLPAPER_PREVIEW_EXTENSIONS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
]);

function unescapeVdfString(value: string): string {
  return value.replaceAll("\\\\", "\\");
}

/**
 * 解析 Steam 的 `steamapps/libraryfolders.vdf`，取出所有库目录。
 * 同时兼容新版 `"path" "D:\\SteamLibrary"` 与旧版 `"1" "D:\\SteamLibrary"` 两种写法。
 */
export function parseSteamLibraryFolders(content: string): readonly string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const push = (value: string): void => {
    const trimmed = value.trim();
    if (trimmed === "") return;
    const key = normalizedPathKey(trimmed);
    if (seen.has(key)) return;
    seen.add(key);
    paths.push(trimmed);
  };
  for (const match of content.matchAll(/"path"\s+"([^"]*)"/gu)) {
    const value = match[1];
    if (value !== undefined) push(unescapeVdfString(value));
  }
  if (paths.length > 0) return paths;
  for (const match of content.matchAll(/^\s*"\d+"\s+"([^"]*)"/gmu)) {
    const value = match[1];
    if (value !== undefined && /^[a-z]:[\\/]/iu.test(value)) push(unescapeVdfString(value));
  }
  return paths;
}

/** 解析 Wallpaper Engine 的 `project.json`；预设（preset）与无类型条目返回 null。 */
export function parseWallpaperEngineProjectJson(
  content: string,
): WallpaperEngineProjectJson | null {
  let raw: unknown;
  try {
    raw = JSON.parse(content.replace(/^\uFEFF/u, ""));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const type = typeof record["type"] === "string" ? record["type"].trim().toLocaleLowerCase() : "";
  if (type === "" || type === "preset") return null;
  const title =
    typeof record["title"] === "string" && record["title"].trim() !== ""
      ? record["title"].trim()
      : null;
  const file = typeof record["file"] === "string" ? record["file"].trim() : "";
  const preview = typeof record["preview"] === "string" ? record["preview"].trim() : "";
  return {
    title,
    type,
    file: file === "" ? null : file,
    preview: preview === "" ? null : preview,
  };
}

export function classifyWallpaperEngineType(type: string): WallpaperEngineKind {
  switch (type.trim().toLocaleLowerCase()) {
    case "video":
      return "video";
    case "web":
      return "web";
    case "scene":
      return "scene";
    default:
      return "other";
  }
}

export function wallpaperEngineProjectId(
  source: WallpaperEngineSource,
  folderName: string,
): string {
  return `${source}:${folderName}`;
}

/** 校验入口文件是否属于该类型可内嵌的格式。 */
export function isWallpaperEntryFile(kind: WallpaperEngineKind, relativePath: string): boolean {
  if (relativePath.includes("\0") || !isSafeRelativePath(relativePath)) return false;
  const extension = win32.extname(relativePath).toLocaleLowerCase();
  if (kind === "video") return WALLPAPER_VIDEO_EXTENSIONS.has(extension);
  if (kind === "web") return WALLPAPER_WEB_EXTENSIONS.has(extension);
  return false;
}

export function isWallpaperPreviewFile(relativePath: string): boolean {
  if (relativePath.includes("\0") || !isSafeRelativePath(relativePath)) return false;
  return WALLPAPER_PREVIEW_EXTENSIONS.has(win32.extname(relativePath).toLocaleLowerCase());
}

/** 能否在软件窗口内播放（video/web 且入口文件存在）；场景类等只能由 Wallpaper Engine 播放。 */
export function isEmbeddableWallpaperProject(project: WallpaperEngineProject): boolean {
  return (
    project.embeddable &&
    (project.type === "video" || project.type === "web") &&
    project.entryRelativePath !== null
  );
}

export function wallpaperProtocolUrl(projectId: string, relativePath: string): string {
  const normalized = relativePath.replaceAll("\\", "/");
  const encoded = normalized
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${WALLPAPER_SCHEME}://project/${encodeURIComponent(projectId)}/${encoded}`;
}

export type WallpaperProtocolTarget = {
  readonly projectId: string;
  readonly relativePath: string;
};

export type WallpaperProtocolUrlError = { readonly code: "WALLPAPER_URL_INVALID" };

export function resolveWallpaperProtocolUrl(
  value: string,
): Result<WallpaperProtocolTarget, WallpaperProtocolUrlError> {
  try {
    const url = new URL(value);
    if (
      url.protocol !== `${WALLPAPER_SCHEME}:` ||
      url.hostname !== "project" ||
      url.username !== "" ||
      url.password !== "" ||
      url.port !== "" ||
      url.search !== "" ||
      url.hash !== ""
    ) {
      return err({ code: "WALLPAPER_URL_INVALID" });
    }
    const segments = url.pathname.split("/").slice(1);
    const [rawProjectId, ...rest] = segments;
    if (rawProjectId === undefined || rawProjectId === "" || rest.length === 0) {
      return err({ code: "WALLPAPER_URL_INVALID" });
    }
    if (rest.some((segment) => segment === "")) {
      return err({ code: "WALLPAPER_URL_INVALID" });
    }
    const projectId = decodeURIComponent(rawProjectId);
    const relativePath = rest.map((segment) => decodeURIComponent(segment)).join("/");
    if (
      projectId === "" ||
      relativePath === "" ||
      relativePath.includes("\0") ||
      !isSafeRelativePath(relativePath)
    ) {
      return err({ code: "WALLPAPER_URL_INVALID" });
    }
    return ok({ projectId, relativePath });
  } catch (error) {
    if (error instanceof Error) return err({ code: "WALLPAPER_URL_INVALID" });
    throw error;
  }
}

/** 把项目内相对路径解析为绝对路径；越界、绝对路径或非法字符一律返回 null。 */
export function resolveWallpaperFilePath(directory: string, relativePath: string): string | null {
  if (relativePath.includes("\0") || !isSafeRelativePath(relativePath)) return null;
  const candidate = win32.resolve(directory, relativePath);
  return isPathWithin(candidate, directory) ? candidate : null;
}

const WALLPAPER_CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".bmp": "image/bmp",
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".htm": "text/html; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".m4a": "audio/mp4",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".ogg": "audio/ogg",
  ".ogv": "video/ogg",
  ".otf": "font/otf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wav": "audio/wav",
  ".wasm": "application/wasm",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml",
};

export function wallpaperContentType(path: string): string {
  const extension = win32.extname(path).toLocaleLowerCase();
  return WALLPAPER_CONTENT_TYPES[extension] ?? "application/octet-stream";
}
