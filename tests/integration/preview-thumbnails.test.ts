import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readOrCreateThumbnail,
  type ThumbnailGenerator,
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

describe("preview thumbnails", () => {
  it("generates a large thumbnail once and reuses the cached PNG", async () => {
    const { cacheRoot, source } = await createFixture();
    const requests: Array<{ readonly sourcePath: string; readonly maxSize: number }> = [];
    const generateThumbnail: ThumbnailGenerator = async (request) => {
      requests.push(request);
      return Buffer.from("thumb");
    };

    const first = await readOrCreateThumbnail({ cacheRoot, generateThumbnail, sourcePath: source });
    const second = await readOrCreateThumbnail({
      cacheRoot,
      generateThumbnail,
      sourcePath: source,
    });

    expect(first).toEqual(Buffer.from("thumb"));
    expect(second).toEqual(Buffer.from("thumb"));
    expect(requests).toEqual([{ sourcePath: source, maxSize: 512 }]);
    const entries = await readdir(cacheRoot);
    expect(entries).toHaveLength(1);
    expect(await readFile(join(cacheRoot, entries[0] ?? ""))).toEqual(Buffer.from("thumb"));
  });

  it("skips small files, GIFs, and unsupported extensions without generating", async () => {
    const { cacheRoot, source } = await createFixture();
    const requests: string[] = [];
    const generateThumbnail: ThumbnailGenerator = async (request) => {
      requests.push(request.sourcePath);
      return Buffer.from("thumb");
    };

    expect(
      await readOrCreateThumbnail({
        cacheRoot,
        generateThumbnail,
        minSourceBytes: 1024 * 1024,
        sourcePath: source,
      }),
    ).toBeNull();

    const gif = join(dirname(source), "animation.gif");
    await writeFile(gif, Buffer.alloc(600 * 1024, 8));
    expect(
      await readOrCreateThumbnail({ cacheRoot, generateThumbnail, sourcePath: gif }),
    ).toBeNull();

    const video = join(dirname(source), "clip.mp4");
    await writeFile(video, Buffer.alloc(600 * 1024, 9));
    expect(
      await readOrCreateThumbnail({ cacheRoot, generateThumbnail, sourcePath: video }),
    ).toBeNull();

    expect(requests).toEqual([]);
    expect(await readdir(cacheRoot)).toEqual([]);
  });

  it("returns null and caches nothing when generation is skipped or fails", async () => {
    const { cacheRoot, source } = await createFixture();

    expect(
      await readOrCreateThumbnail({
        cacheRoot,
        generateThumbnail: async () => null,
        sourcePath: source,
      }),
    ).toBeNull();
    expect(
      await readOrCreateThumbnail({
        cacheRoot,
        generateThumbnail: async () => {
          throw new Error("decode failed");
        },
        sourcePath: source,
      }),
    ).toBeNull();
    expect(await readdir(cacheRoot)).toEqual([]);
  });

  it("deduplicates concurrent generation for the same source", async () => {
    const { cacheRoot, source } = await createFixture();
    let resolveGeneration: (value: Buffer | null) => void = () => {};
    let calls = 0;
    const generateThumbnail: ThumbnailGenerator = () => {
      calls += 1;
      return new Promise((resolve) => {
        resolveGeneration = resolve;
      });
    };

    const first = readOrCreateThumbnail({ cacheRoot, generateThumbnail, sourcePath: source });
    const second = readOrCreateThumbnail({ cacheRoot, generateThumbnail, sourcePath: source });
    while (calls === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    resolveGeneration(Buffer.from("thumb"));

    expect(await Promise.all([first, second])).toEqual([
      Buffer.from("thumb"),
      Buffer.from("thumb"),
    ]);
    expect(calls).toBe(1);
    expect(
      await readOrCreateThumbnail({ cacheRoot, generateThumbnail, sourcePath: source }),
    ).toEqual(Buffer.from("thumb"));
    expect(calls).toBe(1);
  });

  it("warms existing large preview assets", async () => {
    const { cacheRoot, source } = await createFixture();
    const requests: string[] = [];

    await expect(
      warmPreviewThumbnails({
        assetsRoot: dirname(source),
        cacheRoot,
        generateThumbnail: async (request) => {
          requests.push(request.sourcePath);
          return Buffer.from("thumb");
        },
      }),
    ).resolves.toBe(1);
    expect(requests).toEqual([source]);
    expect(await readdir(cacheRoot)).toHaveLength(1);
  });
});
