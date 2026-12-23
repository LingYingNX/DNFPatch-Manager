import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createStartupMigrationsStore,
  markStartupMigrationsDone,
  startupMigrationsDone,
} from "../../src/core/state/startup-migrations";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

async function createStore() {
  const directory = await mkdtemp(join(tmpdir(), "dnf-startup-migrations-"));
  temporaryDirectories.push(directory);
  return {
    directory,
    file: join(directory, "startup-migrations.json"),
    store: createStartupMigrationsStore(join(directory, "startup-migrations.json")),
  };
}

describe("startup migration marker", () => {
  it("is incomplete before the first successful run", async () => {
    const { store } = await createStore();

    expect(await startupMigrationsDone(store, "E:\\mod", "1.3.4")).toBe(false);
  });

  it("only treats the same library root and app version as complete", async () => {
    const { store } = await createStore();

    expect(await markStartupMigrationsDone(store, "E:\\mod", "1.3.4")).toBe(true);
    expect(await startupMigrationsDone(store, "E:\\mod", "1.3.4")).toBe(true);
    expect(await startupMigrationsDone(store, "E:\\other", "1.3.4")).toBe(false);
    expect(await startupMigrationsDone(store, "E:\\mod", "1.3.5")).toBe(false);
  });

  it("reruns when the marker is corrupt and can be repaired", async () => {
    const { file, store } = await createStore();
    await writeFile(file, "{broken");

    expect(await startupMigrationsDone(store, "E:\\mod", "1.3.4")).toBe(false);
    expect(await markStartupMigrationsDone(store, "E:\\mod", "1.3.4")).toBe(true);
    expect(await startupMigrationsDone(store, "E:\\mod", "1.3.4")).toBe(true);
  });
});
