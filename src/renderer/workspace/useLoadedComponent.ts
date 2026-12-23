import { useEffect, useState } from "react";

/** 在挂载后立即加载代码块，加载完直接作为组件使用，避免 React.lazy 首次打开的额外等待。 */
export function useLoadedComponent<T>(load: () => Promise<T>): T | null {
  const [component, setComponent] = useState<T | null>(null);
  useEffect(() => {
    let active = true;
    void load().then((loaded) => {
      if (active) setComponent(() => loaded);
    });
    return () => {
      active = false;
    };
  }, [load]);
  return component;
}
