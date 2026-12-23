import { useEffect, useMemo, useState } from "react";
import { type WorkspaceItem, workspaceItemKey } from "./model";

export type SelectionModifiers = {
  readonly range: boolean;
  readonly toggle: boolean;
};

export function useItemSelection(items: readonly WorkspaceItem[]) {
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(new Set());
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const itemPaths = useMemo(() => items.map(workspaceItemKey), [items]);

  useEffect(() => {
    const itemPathSet = new Set(itemPaths);
    setSelectedPaths((current) => {
      const next = new Set([...current].filter((path) => itemPathSet.has(path)));
      return next.size === current.size ? current : next;
    });
    setAnchorPath((current) => (current !== null && itemPathSet.has(current) ? current : null));
  }, [itemPaths]);

  const selectItem = (path: string, modifiers: SelectionModifiers): void => {
    if (modifiers.range && anchorPath !== null) {
      const anchorIndex = itemPaths.indexOf(anchorPath);
      const targetIndex = itemPaths.indexOf(path);
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const start = Math.min(anchorIndex, targetIndex);
        const end = Math.max(anchorIndex, targetIndex);
        setSelectedPaths(new Set(itemPaths.slice(start, end + 1)));
        return;
      }
    }

    if (modifiers.toggle) {
      setSelectedPaths((current) => {
        if (current.has(path)) {
          const next = new Set(current);
          next.delete(path);
          setAnchorPath([...next].at(-1) ?? null);
          return next;
        }
        setAnchorPath(path);
        const next = new Set(current);
        next.add(path);
        return next;
      });
      return;
    }

    setSelectedPaths(new Set([path]));
    setAnchorPath(path);
  };

  const selectBox = (paths: readonly string[]): void => {
    const pathSet = new Set(paths);
    const next = itemPaths.filter((path) => pathSet.has(path));
    setSelectedPaths(new Set(next));
    setAnchorPath(next.at(-1) ?? null);
  };

  const selectedItems = useMemo(
    () => items.filter((item) => selectedPaths.has(workspaceItemKey(item))),
    [items, selectedPaths],
  );

  return {
    clearSelection: () => {
      setSelectedPaths(new Set());
      setAnchorPath(null);
    },
    selectBox,
    selectedItems,
    selectedPaths,
    selectItem,
  };
}
