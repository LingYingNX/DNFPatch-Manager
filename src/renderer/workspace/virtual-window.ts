export type VirtualWindowInput = {
  readonly itemCount: number;
  readonly columns: number;
  readonly rowHeight: number;
  readonly gap: number;
  readonly viewportHeight: number;
  readonly scrollTop: number;
  readonly gridTop: number;
  readonly overscanRows?: number;
  readonly maxRows?: number;
};

export type VirtualWindow = {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly topPadding: number;
  readonly bottomPadding: number;
  readonly totalRows: number;
};

/**
 * 计算网格/列表的可见窗口。小列表（默认不超过 24 行）全部渲染，
 * 只有大列表才用上下占位保持滚动高度，避免改变现有小库的 DOM 结构。
 */
export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const columns = Math.max(1, Math.floor(input.columns));
  const totalRows = Math.ceil(Math.max(0, input.itemCount) / columns);
  if (totalRows <= (input.maxRows ?? 24)) {
    return {
      startIndex: 0,
      endIndex: input.itemCount,
      topPadding: 0,
      bottomPadding: 0,
      totalRows,
    };
  }

  const stride = Math.max(1, input.rowHeight + input.gap);
  const viewTop = Math.max(0, input.scrollTop - input.gridTop);
  const overscan = Math.max(0, input.overscanRows ?? 6);
  const firstVisibleRow = Math.floor(viewTop / stride);
  const lastVisibleRow = Math.floor((viewTop + Math.max(0, input.viewportHeight)) / stride);
  const startRow = Math.max(0, firstVisibleRow - overscan);
  const endRow = Math.min(totalRows, lastVisibleRow + overscan + 1);

  return {
    startIndex: startRow * columns,
    endIndex: Math.min(input.itemCount, endRow * columns),
    topPadding: startRow * stride,
    bottomPadding: Math.max(0, (totalRows - endRow) * stride - input.gap),
    totalRows,
  };
}
