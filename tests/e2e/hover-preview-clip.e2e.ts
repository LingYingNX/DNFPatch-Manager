import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("hover preview paints outside the card shell", async () => {
  const projectRoot = resolve(import.meta.dirname, "../..");
  const runtimeRoot = await mkdtemp(join(tmpdir(), "dnf-hover-preview-clip-"));
  const libraryRoot = join(runtimeRoot, "patch-categories");
  await mkdir(libraryRoot, { recursive: true });
  await Promise.all([
    writeFile(join(libraryRoot, "coat.npk"), "coat-payload"),
    writeFile(join(libraryRoot, "coat.png"), ONE_PIXEL_PNG),
  ]);
  const application = await electron.launch({
    args: [`--user-data-dir=${join(runtimeRoot, "electron-data")}`, projectRoot],
    cwd: runtimeRoot,
  });

  try {
    const page = await application.firstWindow();
    await page.setViewportSize({ width: 1280, height: 720 });
    const card = page.getByRole("button", { name: "coat.npk", exact: true });
    const shell = card.locator("xpath=..");
    const zoomImage = shell.locator(".item-preview-hover-image");
    const cardBox = await card.boundingBox();
    if (cardBox === null) {
      throw new Error("Card did not expose a visible bounding box");
    }
    await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
    await page.waitForTimeout(60);
    await page.mouse.move(cardBox.x + 2, cardBox.y + 2);
    await page.waitForTimeout(60);
    await expect
      .poll(() =>
        zoomImage.evaluate((element) => Number.parseFloat(getComputedStyle(element).opacity)),
      )
      .toBeGreaterThan(0.99);
    const zoomBox = await zoomImage.boundingBox();
    if (zoomBox === null) {
      throw new Error("Zoom image did not expose a visible bounding box");
    }
    const point = {
      x: cardBox.x + cardBox.width / 2,
      y: cardBox.y + cardBox.height + 20,
    };
    expect(point.y).toBeLessThan(zoomBox.y + zoomBox.height);
    const paintedOutside = await zoomImage.evaluate((element, target) => {
      (element as HTMLElement).style.pointerEvents = "auto";
      return document.elementFromPoint(target.x, target.y) === element;
    }, point);
    expect(paintedOutside).toBe(true);
  } finally {
    await application.close();
    await rm(runtimeRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});
