import { createHash } from "node:crypto";
import { access, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copyFileAtomic, copyFileAtomicWithHash } from "../../src/core/filesystem/copy-file-atomic";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

async function createFixture(): Promise<{ readonly root: string }> {
  const root = await mkdtemp(join(tmpdir(), "dnf-atomic-copy-"));
  temporaryDirectories.push(root);
  return { root };
}

describe("copyFileAtomic", () => {
  it("copies the file and leaves no staging artifact", async () => {
    const { root } = await createFixture();
    const source = join(root, "source.npk");
    const target = join(root, "target.npk");
    await writeFile(source, "patch-bytes");

    await copyFileAtomic(source, target);

    expect(await readFile(target, "utf8")).toBe("patch-bytes");
    expect(await readdir(root)).toEqual(expect.arrayContaining(["source.npk", "target.npk"]));
    expect((await readdir(root)).some((name) => name.includes(".staging-"))).toBe(false);
  });

  it("refuses to replace an existing target unless asked", async () => {
    const { root } = await createFixture();
    const source = join(root, "source.npk");
    const target = join(root, "target.npk");
    await Promise.all([writeFile(source, "new"), writeFile(target, "old")]);

    await expect(copyFileAtomic(source, target)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(target, "utf8")).toBe("old");
    expect((await readdir(root)).some((name) => name.includes(".staging-"))).toBe(false);

    await copyFileAtomic(source, target, { replaceExisting: true });
    expect(await readFile(target, "utf8")).toBe("new");
  });

  it("leaves no target or staging artifact when the source cannot be read", async () => {
    const { root } = await createFixture();
    const target = join(root, "target.npk");

    await expect(copyFileAtomic(join(root, "missing.npk"), target)).rejects.toBeInstanceOf(Error);

    await expect(access(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readdir(root)).some((name) => name.includes(".staging-"))).toBe(false);
  });

  it("copies and hashes in one pass without leaving staging files", async () => {
    const { root } = await createFixture();
    const source = join(root, "source.npk");
    const target = join(root, "target.npk");
    await writeFile(source, "patch-bytes");

    await expect(copyFileAtomicWithHash(source, target)).resolves.toBe(
      createHash("sha256").update("patch-bytes").digest("hex"),
    );
    expect(await readFile(target, "utf8")).toBe("patch-bytes");
    expect((await readdir(root)).some((name) => name.includes(".staging-"))).toBe(false);
  });
});
