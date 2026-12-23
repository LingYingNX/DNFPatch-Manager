import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Worker } from "node:worker_threads";

const DEFAULT_WORKER_THRESHOLD_BYTES = 32 * 1024 * 1024;
const MAX_HASH_WORKERS = 4;
const HASH_WORKER_CODE = `
const { parentPort, workerData } = require("node:worker_threads");
const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const hash = createHash("sha256");
const stream = createReadStream(workerData.path, { highWaterMark: 1024 * 1024 });
stream.on("data", (chunk) => hash.update(chunk));
stream.on("error", (error) => parentPort.postMessage({ ok: false, error: error.message }));
stream.on("end", () => parentPort.postMessage({ ok: true, digest: hash.digest("hex") }));
`;

let activeWorkers = 0;
const workerWaiters: (() => void)[] = [];

async function withWorkerSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeWorkers >= MAX_HASH_WORKERS) {
    await new Promise<void>((resolve) => workerWaiters.push(resolve));
  }
  activeWorkers += 1;
  try {
    return await work();
  } finally {
    activeWorkers -= 1;
    workerWaiters.shift()?.();
  }
}

function hashInWorker(path: string): Promise<string> {
  return withWorkerSlot(
    () =>
      new Promise<string>((resolve, reject) => {
        const worker = new Worker(HASH_WORKER_CODE, { eval: true, workerData: { path } });
        let settled = false;
        const finish = (error: Error | null, digest?: string): void => {
          if (settled) return;
          settled = true;
          void worker.terminate();
          if (error === null) resolve(digest ?? "");
          else reject(error);
        };
        worker.once("message", (message: { ok: boolean; digest?: string; error?: string }) => {
          finish(
            message.ok ? null : new Error(message.error ?? "hash worker failed"),
            message.digest,
          );
        });
        worker.once("error", (error) => finish(error));
        worker.once("exit", (code) => {
          if (code !== 0) finish(new Error(`hash worker exited with ${String(code)}`));
        });
      }),
  );
}

async function hashLocally(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export type HashFileOptions = {
  /** 测试或特殊场景可覆盖；小于等于 0 表示始终在主进程哈希。 */
  readonly workerThresholdBytes?: number;
};

export async function hashFile(path: string, options: HashFileOptions = {}): Promise<string> {
  const threshold = options.workerThresholdBytes ?? DEFAULT_WORKER_THRESHOLD_BYTES;
  if (threshold > 0) {
    try {
      const metadata = await stat(path);
      if (metadata.size >= threshold) {
        try {
          return await hashInWorker(path);
        } catch {
          // worker 在受限运行时不可用时回退主线程，结果不变。
        }
      }
    } catch {
      // stat 失败时交给本地哈希抛出原始错误。
    }
  }
  return hashLocally(path);
}
