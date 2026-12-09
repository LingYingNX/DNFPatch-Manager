import { randomUUID } from "node:crypto";
import { copyFile, rename, rm } from "node:fs/promises";
import { pathExists } from "./path-exists";

export type AtomicCopyOptions = {
  /** 允许覆盖已存在的目标；默认拒绝并抛出 code=EEXIST 的错误。 */
  readonly replaceExisting?: boolean;
};

function targetExistsError(target: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`Target already exists: ${target}`);
  error.code = "EEXIST";
  return error;
}

/**
 * 先写同目录 staging 文件再 rename 到目标：进程中途崩溃最多留下 staging，
 * 不会把截断文件暴露成正式补丁或游戏文件。
 */
export async function copyFileAtomic(
  source: string,
  target: string,
  options: AtomicCopyOptions = {},
): Promise<void> {
  const replaceExisting = options.replaceExisting ?? false;
  if (!replaceExisting && (await pathExists(target))) throw targetExistsError(target);

  const staging = `${target}.staging-${process.pid.toString()}-${randomUUID()}`;
  try {
    await copyFile(source, staging);
    if (!replaceExisting && (await pathExists(target))) throw targetExistsError(target);
    await rename(staging, target);
  } catch (error) {
    await rm(staging, { force: true });
    throw error;
  }
}
