import type { WorkspaceItemReference } from "./model";

export const LIBRARY_ITEMS_DRAG_TYPE = "application/x-dnf-library-items";

/**
 * 补丁卡片拖出使用系统原生拖拽（webContents.startDrag），拖拽期间悬停回窗口触发的
 * DOM drop 事件携带的是 Files 而不是自定义 MIME，因此用会话状态记住本次拖动的项目。
 * startDrag 返回后 drop 事件可能才到渲染进程，清理要稍作延迟。
 */
const NATIVE_DRAG_RELEASE_DELAY_MS = 400;
let nativeDragItems: readonly WorkspaceItemReference[] | null = null;
let nativeDragReleaseTimer: ReturnType<typeof setTimeout> | null = null;

export function beginNativeWorkspaceDrag(items: readonly WorkspaceItemReference[]): void {
  if (nativeDragReleaseTimer !== null) {
    clearTimeout(nativeDragReleaseTimer);
    nativeDragReleaseTimer = null;
  }
  nativeDragItems = items;
}

export function endNativeWorkspaceDrag(): void {
  if (nativeDragReleaseTimer !== null) {
    clearTimeout(nativeDragReleaseTimer);
    nativeDragReleaseTimer = null;
  }
  nativeDragItems = null;
}

export function scheduleEndNativeWorkspaceDrag(): void {
  if (nativeDragItems === null) return;
  if (nativeDragReleaseTimer !== null) clearTimeout(nativeDragReleaseTimer);
  nativeDragReleaseTimer = setTimeout(() => {
    nativeDragReleaseTimer = null;
    nativeDragItems = null;
  }, NATIVE_DRAG_RELEASE_DELAY_MS);
}

export function isNativeWorkspaceDragActive(): boolean {
  return nativeDragItems !== null;
}

function isWorkspaceItemReference(value: unknown): value is WorkspaceItemReference {
  if (typeof value !== "object" || value === null) return false;
  const reference = value as {
    readonly kind?: unknown;
    readonly relativePath?: unknown;
    readonly groupId?: unknown;
  };
  if (reference.kind === "patch") {
    return typeof reference.relativePath === "string" && reference.relativePath.length > 0;
  }
  return reference.kind === "group" && typeof reference.groupId === "string";
}

export function encodeWorkspaceItemDrag(items: readonly WorkspaceItemReference[]): string {
  return JSON.stringify(items);
}

export function isWorkspaceItemsDrag(dataTransfer: DataTransfer): boolean {
  return (
    Array.from(dataTransfer.types).includes(LIBRARY_ITEMS_DRAG_TYPE) || nativeDragItems !== null
  );
}

export function decodeWorkspaceItemDrag(value: string): readonly WorkspaceItemReference[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || !parsed.every(isWorkspaceItemReference)) return [];
    return parsed;
  } catch {
    return [];
  }
}

/** 读取当前拖拽携带的工作区项目：优先自定义 MIME，其次原生拖拽会话。 */
export function readWorkspaceItemDrag(
  dataTransfer: DataTransfer,
): readonly WorkspaceItemReference[] {
  const decoded = decodeWorkspaceItemDrag(dataTransfer.getData(LIBRARY_ITEMS_DRAG_TYPE));
  return decoded.length > 0 ? decoded : (nativeDragItems ?? []);
}

/** 原生文件拖拽只允许 copy / link，内部拖拽仍按 move 处理。 */
export function workspaceItemDropEffect(dataTransfer: DataTransfer): "copy" | "move" {
  return Array.from(dataTransfer.types).includes(LIBRARY_ITEMS_DRAG_TYPE) ? "move" : "copy";
}
