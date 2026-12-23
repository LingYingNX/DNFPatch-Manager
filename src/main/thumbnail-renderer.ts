import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow } from "electron";
import type { ThumbnailGenerator } from "./preview-thumbnails";

const MAX_CONCURRENT_JOBS = 2;
const JOB_TIMEOUT_MS = 15_000;
const TIMED_OUT = Symbol("thumbnail-job-timed-out");
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";

let workerWindow: BrowserWindow | null = null;
let workerLoading: Promise<BrowserWindow | null> | null = null;
let lifecycle = 0;
let enabled = true;
let activeJobs = 0;
const waitingSlots: Array<() => void> = [];

async function acquireSlot(): Promise<void> {
  if (activeJobs < MAX_CONCURRENT_JOBS) {
    activeJobs += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    waitingSlots.push(() => {
      activeJobs += 1;
      resolve();
    });
  });
}

function releaseSlot(): void {
  activeJobs -= 1;
  waitingSlots.shift()?.();
}

function thumbnailScript(sourcePath: string, maxSize: number): string {
  const fileUrl = pathToFileURL(sourcePath).href;
  return `(async () => {
  const image = new Image();
  image.src = ${JSON.stringify(fileUrl)};
  try {
    await image.decode();
  } catch {
    return null;
  }
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (width <= 0 || height <= 0) return null;
  const largest = Math.max(width, height);
  if (largest <= ${maxSize}) return null;
  const scale = ${maxSize} / largest;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (context === null) return null;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
})()`;
}

async function loadWorkerWindow(): Promise<BrowserWindow | null> {
  const window = new BrowserWindow({
    width: 1,
    height: 1,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.on("render-process-gone", () => {
    if (workerWindow === window) workerWindow = null;
  });
  window.on("closed", () => {
    if (workerWindow === window) workerWindow = null;
  });
  try {
    const rendererUrl = process.env["ELECTRON_RENDERER_URL"];
    if (rendererUrl !== undefined && rendererUrl.length > 0) {
      await window.loadURL(`${rendererUrl.replace(/\/+$/u, "")}/thumbnail-worker.html`);
    } else {
      await window.loadFile(join(import.meta.dirname, "../renderer/thumbnail-worker.html"));
    }
  } catch {
    if (!window.isDestroyed()) window.destroy();
    return null;
  }
  return window;
}

function ensureWorker(): Promise<BrowserWindow | null> {
  if (!enabled) return Promise.resolve(null);
  if (workerWindow !== null && !workerWindow.isDestroyed()) return Promise.resolve(workerWindow);
  if (workerLoading !== null) return workerLoading;

  const epoch = lifecycle;
  let loading: Promise<BrowserWindow | null>;
  loading = loadWorkerWindow()
    .then((created) => {
      if (created === null) return null;
      if (epoch !== lifecycle || !enabled) {
        if (!created.isDestroyed()) created.destroy();
        return null;
      }
      workerWindow = created;
      return created;
    })
    .finally(() => {
      if (workerLoading === loading) workerLoading = null;
    });
  workerLoading = loading;
  return loading;
}

function discardWorkerWindow(): void {
  lifecycle += 1;
  workerLoading = null;
  const current = workerWindow;
  workerWindow = null;
  if (current !== null && !current.isDestroyed()) current.destroy();
}

async function runThumbnailJob(sourcePath: string, maxSize: number): Promise<Buffer | null> {
  const window = await ensureWorker();
  if (window === null || window.isDestroyed()) return null;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), JOB_TIMEOUT_MS);
  });
  try {
    const outcome: unknown = await Promise.race([
      window.webContents.executeJavaScript(thumbnailScript(sourcePath, maxSize)),
      timeout,
    ]);
    if (outcome === TIMED_OUT) {
      discardWorkerWindow();
      return null;
    }
    if (typeof outcome !== "string" || !outcome.startsWith(PNG_DATA_URL_PREFIX)) return null;
    return Buffer.from(outcome.slice(PNG_DATA_URL_PREFIX.length), "base64");
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const generatePreviewThumbnail: ThumbnailGenerator = async ({ sourcePath, maxSize }) => {
  await acquireSlot();
  try {
    if (!enabled) return null;
    return await runThumbnailJob(sourcePath, maxSize);
  } finally {
    releaseSlot();
  }
};

export function isPreviewThumbnailWorkerWindow(window: BrowserWindow): boolean {
  return window === workerWindow;
}

export function resumePreviewThumbnailRenderer(): void {
  enabled = true;
}

export function disposePreviewThumbnailRenderer(): void {
  enabled = false;
  discardWorkerWindow();
}
