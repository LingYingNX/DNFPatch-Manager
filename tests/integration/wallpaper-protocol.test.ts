import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFileRangeResponse } from "../../src/main/file-response";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("file range responses", () => {
  it("serves full content, byte ranges, and rejects unsatisfiable ranges", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dnf-file-response-"));
    temporaryDirectories.push(directory);
    const file = join(directory, "clip.mp4");
    await writeFile(file, "0123456789");

    const full = await createFileRangeResponse(file, 10, "video/mp4", null);
    expect(full.status).toBe(200);
    expect(full.headers.get("Content-Type")).toBe("video/mp4");
    expect(full.headers.get("Content-Length")).toBe("10");
    expect(full.headers.get("Accept-Ranges")).toBe("bytes");
    expect(await full.text()).toBe("0123456789");

    const partial = await createFileRangeResponse(file, 10, "video/mp4", "bytes=2-5");
    expect(partial.status).toBe(206);
    expect(partial.headers.get("Content-Range")).toBe("bytes 2-5/10");
    expect(partial.headers.get("Content-Length")).toBe("4");
    expect(await partial.text()).toBe("2345");

    const suffix = await createFileRangeResponse(file, 10, "video/mp4", "bytes=-3");
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe("789");

    const cached = await createFileRangeResponse(
      file,
      10,
      "video/mp4",
      null,
      "public, max-age=31536000, immutable",
    );
    expect(cached.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(full.headers.get("Cache-Control")).toBeNull();

    const unsatisfiable = await createFileRangeResponse(file, 10, "video/mp4", "bytes=20-");
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get("Content-Range")).toBe("bytes */10");

    const missing = await createFileRangeResponse(
      join(directory, "missing.mp4"),
      10,
      "video/mp4",
      null,
    );
    expect(missing.status).toBe(404);
  });
});
