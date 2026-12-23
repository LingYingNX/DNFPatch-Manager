import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { win32 } from "node:path";

export type ThumbnailImage = {
  readonly isEmpty: () => boolean;
  readonly getSize: () => { readonly width: number; readonly height: number };
  readonly resize: (options: {
    readonly width: number;
    readonly height: number;
    readonly quality: "good";
  }) => ThumbnailImage;
  readonly toPNG: () => Buffer;
};

export type ThumbnailImageFactory = (path: string) => ThumbnailImage;

type ThumbnailOptions = {
  readonly sourcePath: string;
  readonly cacheRoot: string;
  readonly createImage: ThumbnailImageFactory;
  readonly maxSize?: number;
  readonly minSourceBytes?: number;
};

const DEFAULT_MAX_SIZE = 512;
const DEFAULT_MIN_SOURCE_BYTES = 512 * 1024;
const inFlight = new Map<string, Promise<Buffer | null>>();
const THUMBNAIL_SOURCE_EXTENSIONS = new Set([".bmp", ".gif", ".jpeg", ".jpg", ".png", ".webp"]);

/**
 * 大图卡片缩略图：命中磁盘缓存直接返回；否则用 Electron nativeImage
 * 缩小到最长边 512px、编码为 PNG（保留透明通道）。小图与 GIF 返回 null，
 * 调用方继续返回原图，避免无收益的重编码和动画丢失。
 */
export async function readOrCreateThumbnail(options: ThumbnailOptions): Promise<Buffer | null> {
  if (win32.extname(options.sourcePath).toLocaleLowerCase() === ".gif") return null;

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
      const image = options.createImage(options.sourcePath);
      if (image.isEmpty()) return null;
      const size = image.getSize();
      const largest = Math.max(size.width, size.height);
      const maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;
      if (largest <= maxSize) return null;
      const scale = maxSize / largest;
      const resized = image.resize({
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
        quality: "good",
      });
      const data = resized.toPNG();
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

/** 启动后空闲预热已有预览，避免首次展示大图时在主线程同步生成缩略图。 */
export async function warmPreviewThumbnails(options: {
  readonly assetsRoot: string;
  readonly cacheRoot: string;
  readonly createImage: ThumbnailImageFactory;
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
      createImage: options.createImage,
      sourcePath: win32.join(options.assetsRoot, entry.name),
    });
    if (thumbnail !== null) warmed += 1;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return warmed;
}
