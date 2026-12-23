import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { win32 } from "node:path";

export type ThumbnailGenerationRequest = {
  readonly sourcePath: string;
  readonly maxSize: number;
};

/** 在渲染进程 Canvas 中解码、缩放并编码 PNG；返回 null 表示无需/无法生成缩略图。 */
export type ThumbnailGenerator = (request: ThumbnailGenerationRequest) => Promise<Buffer | null>;

type ThumbnailOptions = {
  readonly sourcePath: string;
  readonly cacheRoot: string;
  readonly generateThumbnail: ThumbnailGenerator;
  readonly maxSize?: number;
  readonly minSourceBytes?: number;
};

const DEFAULT_MAX_SIZE = 512;
const DEFAULT_MIN_SOURCE_BYTES = 512 * 1024;
const inFlight = new Map<string, Promise<Buffer | null>>();
const THUMBNAIL_SOURCE_EXTENSIONS = new Set([".bmp", ".gif", ".jpeg", ".jpg", ".png", ".webp"]);

/**
 * 大图卡片缩略图：命中磁盘缓存直接返回；否则交给异步生成器在渲染进程
 * 缩小到最长边 512px 并编码为 PNG（保留透明通道），避免阻塞主进程。
 * 小图、GIF 与不支持的扩展名返回 null，调用方继续返回原图。
 */
export async function readOrCreateThumbnail(options: ThumbnailOptions): Promise<Buffer | null> {
  const extension = win32.extname(options.sourcePath).toLocaleLowerCase();
  if (extension === ".gif" || !THUMBNAIL_SOURCE_EXTENSIONS.has(extension)) return null;

  let metadata: Awaited<ReturnType<typeof stat>>;
  try {
    metadata = await stat(options.sourcePath);
  } catch {
    return null;
  }
  if (metadata.size < (options.minSourceBytes ?? DEFAULT_MIN_SOURCE_BYTES)) return null;

  const key = `${options.sourcePath}|${metadata.mtimeMs}|${metadata.size}`;
  const file = win32.join(
    options.cacheRoot,
    `${createHash("sha256").update(key).digest("hex")}.png`,
  );
  try {
    return await readFile(file);
  } catch {
    // 未命中缓存，继续生成。
  }

  const existing = inFlight.get(file);
  if (existing !== undefined) return existing;

  const work = (async (): Promise<Buffer | null> => {
    try {
      const data = await options.generateThumbnail({
        sourcePath: options.sourcePath,
        maxSize: options.maxSize ?? DEFAULT_MAX_SIZE,
      });
      if (data === null || data.length === 0) return null;
      await mkdir(options.cacheRoot, { recursive: true });
      const staging = `${file}.${process.pid.toString()}.tmp`;
      try {
        await writeFile(staging, data);
        await rename(staging, file);
      } catch {
        await rm(staging, { force: true });
      }
      return data;
    } catch {
      return null;
    } finally {
      inFlight.delete(file);
    }
  })();
  inFlight.set(file, work);
  return work;
}

/** 启动后空闲预热已有预览，避免首次展示大图时才开始生成缩略图。 */
export async function warmPreviewThumbnails(options: {
  readonly assetsRoot: string;
  readonly cacheRoot: string;
  readonly generateThumbnail: ThumbnailGenerator;
}): Promise<number> {
  let entries: Dirent[];
  try {
    entries = await readdir(options.assetsRoot, { withFileTypes: true });
  } catch {
    return 0;
  }
  let warmed = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!THUMBNAIL_SOURCE_EXTENSIONS.has(win32.extname(entry.name).toLocaleLowerCase())) continue;
    const thumbnail = await readOrCreateThumbnail({
      cacheRoot: options.cacheRoot,
      generateThumbnail: options.generateThumbnail,
      sourcePath: win32.join(options.assetsRoot, entry.name),
    });
    if (thumbnail !== null) warmed += 1;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return warmed;
}
