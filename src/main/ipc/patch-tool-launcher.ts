import { spawn } from "node:child_process";

export type LaunchResult = { readonly ok: true } | { readonly ok: false };

/**
 * 启动外部补丁制作工具并把补丁路径作为独立参数传入。
 * 工具与应用生命周期解耦（detached + unref），应用退出后工具继续运行。
 */
export function launchPatchTool(executable: string, patchPath: string): LaunchResult {
  try {
    const child = spawn(executable, [patchPath], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
