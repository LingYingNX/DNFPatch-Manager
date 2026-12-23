import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hashFile } from "../../src/core/filesystem/hash-file";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("hashFile", () => {
  it("hashes an empty file and a multi-chunk file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dnf-hash-file-"));
    temporaryDirectories.push(directory);
    const empty = join(directory, "empty.bin");
    const large = join(directory, "large.bin");
    const content = Buffer.alloc(3 * 1024 * 1024, 0x5a);
    await Promise.all([writeFile(empty, Buffer.alloc(0)), writeFile(large, content)]);

    await expect(hashFile(empty)).resolves.toBe(
      createHash("sha256").update(Buffer.alloc(0)).digest("hex"),
    );
    await expect(hashFile(large)).resolves.toBe(createHash("sha256").update(content).digest("hex"));
  });

  it("returns the same digest from the worker path", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dnf-hash-worker-"));
    temporaryDirectories.push(directory);
    const file = join(directory, "worker.bin");
    const content = Buffer.alloc(2 * 1024 * 1024, 9);
    await writeFile(file, content);

    await expect(hashFile(file, { workerThresholdBytes: 1 })).resolves.toBe(
      createHash("sha256").update(content).digest("hex"),
    );
    const second = join(directory, "worker-second.bin");
    const secondContent = Buffer.alloc(1024 * 1024, 3);
    await writeFile(second, secondContent);
    await expect(hashFile(second, { workerThresholdBytes: 1 })).resolves.toBe(
      createHash("sha256").update(secondContent).digest("hex"),
    );
  });
});
