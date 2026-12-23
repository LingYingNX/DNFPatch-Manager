import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveAppPaths } from "../../src/main/app-paths";
import { inspectRecoveryState, recoveryBlocksChannel } from "../../src/main/ipc/recovery-mode";
import { IPC_CHANNELS } from "../../src/shared/ipc-contracts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("read-only recovery mode", () => {
  it("treats missing state as healthy defaults", async () => {
    const root = await mkdtemp(join(tmpdir(), "dnf-recovery-"));
    roots.push(root);

    expect(
      await inspectRecoveryState(resolveAppPaths({ mode: "development", projectRoot: root })),
    ).toEqual({ readOnly: false, files: [] });
  });

  it("reports every corrupted critical state file without modifying it", async () => {
    const root = await mkdtemp(join(tmpdir(), "dnf-recovery-"));
    roots.push(root);
    const paths = resolveAppPaths({ mode: "development", projectRoot: root });
    const settings = join(paths.dataRoot, "settings.json");
    const previews = join(paths.dataRoot, "previews.json");
    const presets = join(paths.dataRoot, "presets.json");
    const groups = join(paths.dataRoot, "groups.json");
    await mkdir(paths.dataRoot, { recursive: true });
    await writeFile(settings, "broken-settings");
    await writeFile(previews, "broken-previews");
    await writeFile(presets, "broken-presets");
    await writeFile(groups, "broken-groups");

    expect(await inspectRecoveryState(paths)).toEqual({
      readOnly: true,
      files: [settings, previews, presets, groups],
    });
  });

  it("keeps window controls available while blocking state mutations", () => {
    expect(recoveryBlocksChannel(IPC_CHANNELS.closeWindow)).toBe(false);
    expect(recoveryBlocksChannel(IPC_CHANNELS.minimizeWindow)).toBe(false);
    expect(recoveryBlocksChannel(IPC_CHANNELS.scan)).toBe(false);
    expect(recoveryBlocksChannel(IPC_CHANNELS.getBootstrap)).toBe(false);
    expect(recoveryBlocksChannel(IPC_CHANNELS.recycleItem)).toBe(true);
    expect(recoveryBlocksChannel(IPC_CHANNELS.updateAppearance)).toBe(true);
  });
});
