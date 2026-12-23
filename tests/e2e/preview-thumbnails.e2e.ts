import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { _electron as electron, expect, test } from "@playwright/test";

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([length, typeAndData, checksum]);
}

function largePng(width: number, height: number): Buffer {
  const rowLength = width * 4 + 1;
  const pixels = Buffer.alloc(rowLength * height);
  let state = 0x12345678;
  for (let row = 0; row < height; row += 1) {
    const offset = row * rowLength;
    pixels[offset] = 0;
    for (let column = 0; column < width * 4; column += 1) {
      state = (state * 1664525 + 1013904223) >>> 0;
      pixels[offset + 1 + column] = state >>> 24;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("generates a large preview thumbnail in a hidden renderer window", async () => {
  const projectRoot = resolve(import.meta.dirname, "../..");
  const runtimeRoot = await mkdtemp(join(tmpdir(), "dnf-preview-thumbnails-e2e-"));
  const category = join(runtimeRoot, "patch-categories", "分类A");
  await mkdir(category, { recursive: true });
  await writeFile(join(category, "big.npk"), "patch");
  await writeFile(join(category, "big.png"), largePng(1024, 1024));
  const application = await electron.launch({
    args: [`--user-data-dir=${join(runtimeRoot, "electron-data")}`, projectRoot],
    cwd: runtimeRoot,
  });

  try {
    const page = await application.firstWindow();
    await page.getByRole("main", { name: "补丁工作区" }).waitFor();
    await page.getByRole("button", { name: "分类A", exact: true }).click();
    const card = page.getByRole("button", { name: "big.npk", exact: true });
    const preview = card.locator("img.item-preview-image");
    await expect(preview).toBeVisible();
    await expect
      .poll(() =>
        preview.evaluate((element) => {
          const image = element as HTMLImageElement;
          return {
            complete: image.complete,
            naturalHeight: image.naturalHeight,
            naturalWidth: image.naturalWidth,
          };
        }),
      )
      .toEqual({ complete: true, naturalHeight: 512, naturalWidth: 512 });
    await expect
      .poll(() => readdir(join(runtimeRoot, "data", "previews", "thumbs")))
      .toHaveLength(1);
    const windows = await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => ({
        visible: window.isVisible(),
        url: window.webContents.getURL(),
      })),
    );
    expect(windows.some((window) => window.url.endsWith("/thumbnail-worker.html"))).toBe(true);
    expect(windows.find((window) => window.url.endsWith("/thumbnail-worker.html"))?.visible).toBe(
      false,
    );
  } finally {
    await application.close();
    await rm(runtimeRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});
