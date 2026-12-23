import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Worker } from "node:worker_threads";

const DEFAULT_WORKER_THRESHOLD_BYTES = 32 * 1024 * 1024;
const MAX_HASH_WORKERS = 4;
const HASH_WORKER_CODE = `
const { parentPort } = require("node:worker_threads");
const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
parentPort.on("message", ({ id, path }) => {
  const hash = createHash("sha256");
  const stream = createReadStream(path, { highWaterMark: 1024 * 1024 });
  stream.on("data", (chunk) => hash.update(chunk));
  stream.on("error", (error) => parentPort.postMessage({ id, ok: false, error: error.message }));
  stream.on("end", () => parentPort.postMessage({ id, ok: true, digest: hash.digest("hex") }));
});
`;

let activeWorkers = 0;
let nextJobId = 0;
const workerWaiters: (() => void)[] = [];
const idleWorkers: Worker[] = [];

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

function takeWorker(): Worker {
  while (idleWorkers.length > 0) {
    const worker = idleWorkers.pop();
    if (worker !== undefined && worker.threadId !== -1) {
      worker.ref();
      return worker;
    }
  }
  return new Worker(HASH_WORKER_CODE, { eval: true });
}

function releaseWorker(worker: Worker): void {
  if (worker.threadId === -1) return;
  worker.unref();
  idleWorkers.push(worker);
}

function hashInWorker(path: string): Promise<string> {
  return withWorkerSlot(
    () =>
      new Promise<string>((resolve, reject) => {
        const worker = takeWorker();
        nextJobId += 1;
        const id = nextJobId;
        let settled = false;
        const cleanup = (): void => {
          worker.off("message", onMessage);
          worker.off("error", onError);
          worker.off("exit", onExit);
        };
        const finish = (error: Error | null, digest?: string): void => {
          if (settled) return;
          settled = true;
          cleanup();
          if (error === null) {
            releaseWorker(worker);
            resolve(digest ?? "");
            return;
          }
          void worker.terminate();
          reject(error);
        };
        const onMessage = (message: {
          id: number;
          ok: boolean;
          digest?: string;
          error?: string;
        }): void => {
          if (message.id !== id) return;
          finish(
            message.ok ? null : new Error(message.error ?? "hash worker failed"),
            message.digest,
          );
        };
        const onError = (error: Error): void => finish(error);
        const onExit = (code: number): void =>
          finish(new Error(`hash worker exited with ${String(code)}`));
        worker.on("message", onMessage);
        worker.once("error", onError);
        worker.once("exit", onExit);
        try {
          worker.postMessage({ id, path });
        } catch (error) {
          finish(error instanceof Error ? error : new Error("Unable to send hash job"));
        }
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
