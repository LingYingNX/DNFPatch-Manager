import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const temporaryDirectories: string[] = [];
const script = join(process.cwd(), "scripts", "launcher-freshness.mjs");

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

async function createFixture(): Promise<{ readonly root: string; readonly out: string }> {
  const root = await mkdtemp(join(tmpdir(), "dnf-launcher-freshness-"));
  temporaryDirectories.push(root);
  const out = join(root, "out", "main", "main.js");
  await Promise.all([
    mkdir(join(root, "src"), { recursive: true }),
    mkdir(join(root, "out", "main"), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(root, "src", "main.ts"), "export {};"),
    writeFile(join(root, "package.json"), "{}"),
    writeFile(out, ""),
  ]);
  await setTimes(root, new Date("2026-12-23T00:00:00.000Z"), new Date("2026-12-23T00:01:00.000Z"));
  return { root, out };
}

async function setTimes(root: string, sourceTime: Date, outputTime: Date): Promise<void> {
  await Promise.all([
    utimes(join(root, "src", "main.ts"), sourceTime, sourceTime),
    utimes(join(root, "package.json"), sourceTime, sourceTime),
    utimes(join(root, "out", "main", "main.js"), outputTime, outputTime),
  ]);
}

function runFreshness(root: string): number | null {
  return spawnSync(process.execPath, [script], {
    env: { ...process.env, DNF_PROJECT_ROOT: root },
  }).status;
}

describe("launcher freshness check", () => {
  it("reports fresh when out is newer than all tracked sources", async () => {
    const { root } = await createFixture();

    expect(runFreshness(root)).toBe(0);
  });

  it("reports stale when a tracked source file is newer than out", async () => {
    const { root } = await createFixture();
    await setTimes(
      root,
      new Date("2026-12-23T00:02:00.000Z"),
      new Date("2026-12-23T00:01:00.000Z"),
    );

    expect(runFreshness(root)).toBe(1);
  });

  it("ignores untracked file extensions and reports error when out is missing", async () => {
    const { root, out } = await createFixture();
    await writeFile(join(root, "src", "notes.txt"), "ignore");
    await utimes(
      join(root, "src", "notes.txt"),
      new Date("2026-12-23T00:05:00.000Z"),
      new Date("2026-12-23T00:05:00.000Z"),
    );

    expect(runFreshness(root)).toBe(0);
    await rm(out);
    expect(runFreshness(root)).toBe(2);
  });

  it("reports stale when a tracked image asset is newer than out", async () => {
    const { root } = await createFixture();
    const asset = join(root, "src", "patch-drag-icon.png");
    await writeFile(asset, "png");
    await utimes(asset, new Date("2026-12-23T00:05:00.000Z"), new Date("2026-12-23T00:05:00.000Z"));

    expect(runFreshness(root)).toBe(1);
  });
});
