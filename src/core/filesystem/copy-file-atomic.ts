import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, type FileHandle, open, rename, rm } from "node:fs/promises";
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

/**
 * 单遍完成原子复制与 SHA-256：读一次源文件，同时写 staging 并计算哈希。
 * 适合大补丁安装，避免“先整文件 hash、再整文件 copy”的第二次读取。
 */
export async function copyFileAtomicWithHash(
  source: string,
  target: string,
  options: AtomicCopyOptions = {},
): Promise<string> {
  const replaceExisting = options.replaceExisting ?? false;
  if (!replaceExisting && (await pathExists(target))) throw targetExistsError(target);

  const staging = `${target}.staging-${process.pid.toString()}-${randomUUID()}`;
  const hash = createHash("sha256");
  let handle: FileHandle | null = null;
  try {
    handle = await open(staging, "wx");
    for await (const chunk of createReadStream(source, { highWaterMark: 1024 * 1024 })) {
      hash.update(chunk);
      await handle.write(chunk);
    }
    await handle.close();
    handle = null;
    const digest = hash.digest("hex");
    if (!replaceExisting && (await pathExists(target))) throw targetExistsError(target);
    await rename(staging, target);
    return digest;
  } catch (error) {
    if (handle !== null) {
      try {
        await handle.close();
      } catch {
        // 清理阶段的关闭失败不覆盖原始错误。
      }
    }
    await rm(staging, { force: true });
    throw error;
  }
}
