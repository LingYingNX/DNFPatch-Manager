import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readOrCreateThumbnail,
  type ThumbnailImage,
  type ThumbnailImageFactory,
  warmPreviewThumbnails,
} from "../../src/main/preview-thumbnails";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

async function createFixture(): Promise<{
  readonly cacheRoot: string;
  readonly source: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "dnf-preview-thumbnails-"));
  temporaryDirectories.push(root);
  const cacheRoot = join(root, "thumbs");
  const source = join(root, "large.png");
  await mkdir(cacheRoot, { recursive: true });
  await writeFile(source, Buffer.alloc(600 * 1024, 7));
  return { cacheRoot, source };
}

function image(width: number, height: number, data = Buffer.from("thumb")): ThumbnailImage {
  return {
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    resize: (options) => image(options.width, options.height, data),
    toPNG: () => data,
  };
}

describe("preview thumbnails", () => {
  it("resizes a large image once and reuses the cached PNG", async () => {
    const { cacheRoot, source } = await createFixture();
    let created = 0;
    let resized: { width: number; height: number } | null = null;
    const createImage: ThumbnailImageFactory = () => {
      created += 1;
      const original = image(2000, 1000);
      return {
        ...original,
        resize: (options) => {
          resized = { width: options.width, height: options.height };
          return image(options.width, options.height);
        },
      };
    };

    const first = await readOrCreateThumbnail({ cacheRoot, createImage, sourcePath: source });
    const second = await readOrCreateThumbnail({ cacheRoot, createImage, sourcePath: source });

    expect(first).toEqual(Buffer.from("thumb"));
    expect(second).toEqual(Buffer.from("thumb"));
    expect(created).toBe(1);
    expect(resized).toEqual({ width: 512, height: 256 });
    const entries = await readdir(cacheRoot);
    expect(entries).toHaveLength(1);
    expect(await readFile(join(cacheRoot, entries[0] ?? ""))).toEqual(Buffer.from("thumb"));
  });

  it("skips files below the byte threshold, small dimensions, and GIFs", async () => {
    const { cacheRoot, source } = await createFixture();
    let created = 0;
    const createImage: ThumbnailImageFactory = () => {
      created += 1;
      return image(100, 100);
    };
    const small = await readOrCreateThumbnail({
      cacheRoot,
      createImage,
      minSourceBytes: 1024 * 1024,
      sourcePath: source,
    });
    expect(small).toBeNull();
    expect(created).toBe(0);

    expect(
      await readOrCreateThumbnail({
        cacheRoot,
        createImage,
        sourcePath: source,
      }),
    ).toBeNull();
    expect(created).toBe(1);

    const gif = join(dirname(source), "animation.gif");
    await writeFile(gif, Buffer.alloc(600 * 1024, 8));
    expect(await readOrCreateThumbnail({ cacheRoot, createImage, sourcePath: gif })).toBeNull();
    expect(created).toBe(1);
  });

  it("warms existing large preview assets", async () => {
    const { cacheRoot, source } = await createFixture();
    let created = 0;
    const createImage: ThumbnailImageFactory = () => {
      created += 1;
      return image(2000, 1000);
    };

    await expect(
      warmPreviewThumbnails({
        assetsRoot: dirname(source),
        cacheRoot,
        createImage,
      }),
    ).resolves.toBe(1);
    expect(created).toBe(1);
    expect(await readdir(cacheRoot)).toHaveLength(1);
  });
});
