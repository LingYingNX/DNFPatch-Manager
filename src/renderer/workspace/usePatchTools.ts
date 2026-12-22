import { useCallback, useEffect, useState } from "react";
import type { DnfApi } from "../../shared/ipc-contracts";
import type { PatchToolId, PatchToolPaths } from "../../shared/patch-tools";
import type { Notice } from "./model";

export type PatchToolSetting = {
  readonly busy: boolean;
  readonly path: string | null;
  /** 传空串即清除该工具的绑定。 */
  readonly save: (value: string) => Promise<boolean>;
  readonly select: () => Promise<string | null>;
};

export type PatchTools = {
  readonly clearNotice: () => void;
  readonly notice: Notice | null;
  readonly paths: PatchToolPaths | null;
  readonly tools: Readonly<Record<PatchToolId, PatchToolSetting>>;
};

type PatchToolsResult =
  | { readonly ok: true; readonly value: { readonly patchTools: PatchToolPaths } }
  | { readonly ok: false; readonly error: { readonly message: string } };

export function usePatchTools(client: DnfApi | undefined): PatchTools {
  const [paths, setPaths] = useState<PatchToolPaths | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyTool, setBusyTool] = useState<PatchToolId | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    let active = true;
    if (client === undefined) {
      setLoading(false);
      return () => {
        active = false;
      };
    }
    void client
      .getPatchTools()
      .then((result) => {
        if (!active) return;
        if (result.ok) {
          setPaths(result.value.patchTools);
          setNotice(null);
        } else setNotice({ tone: "error", message: result.error.message });
      })
      .catch(() => {
        if (active) setNotice({ tone: "error", message: "读取补丁工具设置失败。" });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client]);

  const run = useCallback(
    async (
      toolId: PatchToolId,
      action: (toolId: PatchToolId) => Promise<PatchToolsResult>,
      failureMessage: string,
    ): Promise<PatchToolPaths | null> => {
      setBusyTool(toolId);
      try {
        const result = await action(toolId);
        if (!result.ok) {
          setNotice({ tone: "error", message: result.error.message });
          return null;
        }
        setNotice(null);
        setPaths(result.value.patchTools);
        return result.value.patchTools;
      } catch {
        setNotice({ tone: "error", message: failureMessage });
        return null;
      } finally {
        setBusyTool(null);
      }
    },
    [],
  );

  const setting = (toolId: PatchToolId): PatchToolSetting => {
    const update = (path: string): Promise<PatchToolPaths | null> =>
      client === undefined
        ? Promise.resolve(null)
        : run(toolId, (id) => client.setPatchTool({ toolId: id, path }), "保存补丁工具路径失败。");
    return {
      busy: loading || busyTool === toolId,
      path: paths === null ? null : paths[toolId],
      save: async (value) => (await update(value.trim())) !== null,
      select: async () => {
        if (client === undefined) return null;
        const next = await run(
          toolId,
          (id) => client.selectPatchTool({ toolId: id }),
          "选择补丁工具失败。",
        );
        return next === null ? null : next[toolId];
      },
    };
  };

  const clearNotice = useCallback(() => setNotice(null), []);

  return {
    clearNotice,
    notice,
    paths,
    tools: { ex: setting("ex"), es: setting("es"), heimao: setting("heimao") },
  };
}
