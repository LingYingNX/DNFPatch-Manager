import { useCallback, useEffect, useState } from "react";
import type { DnfApi } from "../../shared/ipc-contracts";
import type { Notice } from "./model";

export type DirectorySetting = {
  readonly busy: boolean;
  readonly save: (value: string) => Promise<boolean>;
  readonly select: () => Promise<string | null>;
  readonly value: string | null;
};

export type DirectorySettings = {
  readonly clearNotice: () => void;
  readonly gameDirectory: DirectorySetting;
  readonly notice: Notice | null;
  readonly patchLibraryDirectory: DirectorySetting;
  readonly wallpaperEngineDirectory: DirectorySetting;
};

type DirectoryMessages = {
  readonly empty: string;
  readonly load: string;
  readonly save: string;
  readonly select: string;
};

type DirectoryLoad = (
  client: DnfApi,
) => Promise<
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly error: { readonly message: string } }
>;
type DirectorySave = (
  client: DnfApi,
  value: string,
) => Promise<
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly error: { readonly message: string } }
>;
type DirectorySelect = (
  client: DnfApi,
) => Promise<
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly error: { readonly message: string } }
>;

const GAME_MESSAGES: DirectoryMessages = {
  empty: "请输入游戏目录",
  load: "读取游戏目录设置失败。",
  save: "保存游戏目录失败",
  select: "选择游戏目录失败。",
};
const PATCH_MESSAGES: DirectoryMessages = {
  empty: "请输入补丁资源库目录",
  load: "读取补丁资源库目录失败。",
  save: "保存补丁资源库目录失败",
  select: "选择补丁资源库目录失败。",
};
const WALLPAPER_ENGINE_MESSAGES: DirectoryMessages = {
  empty: "请输入 Wallpaper Engine 目录",
  load: "读取 Wallpaper Engine 目录失败。",
  save: "保存 Wallpaper Engine 目录失败",
  select: "选择 Wallpaper Engine 目录失败。",
};

const loadGameDirectory: DirectoryLoad = async (client) => {
  const result = await client.getGameDirectory();
  return result.ok ? { ok: true, value: result.value.gameDirectory } : result;
};
const saveGameDirectory: DirectorySave = async (client, value) => {
  const result = await client.setGameDirectory({ gameDirectory: value });
  return result.ok ? { ok: true, value: result.value.gameDirectory } : result;
};
const selectGameDirectory: DirectorySelect = async (client) => {
  const result = await client.selectGameDirectory();
  return result.ok ? { ok: true, value: result.value.gameDirectory } : result;
};
const loadPatchLibraryDirectory: DirectoryLoad = async (client) => {
  const result = await client.getPatchLibraryDirectory();
  return result.ok ? { ok: true, value: result.value.patchLibraryDirectory } : result;
};
const savePatchLibraryDirectory: DirectorySave = async (client, value) => {
  const result = await client.setPatchLibraryDirectory({ patchLibraryDirectory: value });
  return result.ok ? { ok: true, value: result.value.patchLibraryDirectory } : result;
};
const selectPatchLibraryDirectory: DirectorySelect = async (client) => {
  const result = await client.selectPatchLibraryDirectory();
  return result.ok ? { ok: true, value: result.value.patchLibraryDirectory } : result;
};
const loadWallpaperEngineDirectory: DirectoryLoad = async (client) => {
  const result = await client.getWallpaperEngineDirectory();
  return result.ok ? { ok: true, value: result.value.wallpaperEngineDirectory } : result;
};
const saveWallpaperEngineDirectory: DirectorySave = async (client, value) => {
  const result = await client.setWallpaperEngineDirectory({ wallpaperEngineDirectory: value });
  return result.ok ? { ok: true, value: result.value.wallpaperEngineDirectory } : result;
};
const selectWallpaperEngineDirectory: DirectorySelect = async (client) => {
  const result = await client.selectWallpaperEngineDirectory();
  return result.ok ? { ok: true, value: result.value.wallpaperEngineDirectory } : result;
};

function useDirectorySetting(
  client: DnfApi | undefined,
  load: DirectoryLoad,
  saveRequest: DirectorySave,
  selectRequest: DirectorySelect,
  messages: DirectoryMessages,
  allowEmpty: boolean,
) {
  const [value, setValue] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selecting, setSelecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    let active = true;
    if (client === undefined) {
      setLoading(false);
      return () => {
        active = false;
      };
    }
    void load(client)
      .then((result) => {
        if (!active) return;
        if (result.ok) {
          setValue(result.value);
          setNotice(null);
        } else setNotice({ tone: "error", message: result.error.message });
      })
      .catch(() => {
        if (active) setNotice({ tone: "error", message: messages.load });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, load, messages.load]);

  const save = async (nextValue: string): Promise<boolean> => {
    if (client === undefined) return false;
    const nextDirectory = nextValue.trim();
    if (nextDirectory.length === 0 && !allowEmpty) {
      setNotice({ tone: "error", message: messages.empty });
      return false;
    }
    setSaving(true);
    try {
      const result = await saveRequest(client, nextDirectory);
      if (!result.ok) {
        setNotice({ tone: "error", message: result.error.message });
        return false;
      }
      setNotice(null);
      setValue(result.value);
      return true;
    } catch {
      setNotice({ tone: "error", message: messages.save });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const select = async (): Promise<string | null> => {
    if (client === undefined) return null;
    setSelecting(true);
    try {
      const result = await selectRequest(client);
      if (!result.ok) {
        setNotice({ tone: "error", message: result.error.message });
        return null;
      }
      setNotice(null);
      setValue(result.value);
      return result.value;
    } catch {
      setNotice({ tone: "error", message: messages.select });
      return null;
    } finally {
      setSelecting(false);
    }
  };

  return {
    busy: loading || selecting || saving,
    clearNotice: () => setNotice(null),
    notice,
    save,
    select,
    value,
  };
}

export function useDirectorySettings(client: DnfApi | undefined): DirectorySettings {
  const game = useDirectorySetting(
    client,
    loadGameDirectory,
    saveGameDirectory,
    selectGameDirectory,
    GAME_MESSAGES,
    false,
  );
  const patchLibrary = useDirectorySetting(
    client,
    loadPatchLibraryDirectory,
    savePatchLibraryDirectory,
    selectPatchLibraryDirectory,
    PATCH_MESSAGES,
    true,
  );
  const wallpaperEngine = useDirectorySetting(
    client,
    loadWallpaperEngineDirectory,
    saveWallpaperEngineDirectory,
    selectWallpaperEngineDirectory,
    WALLPAPER_ENGINE_MESSAGES,
    true,
  );
  const clearNotice = useCallback(() => {
    game.clearNotice();
    patchLibrary.clearNotice();
    wallpaperEngine.clearNotice();
  }, [game.clearNotice, patchLibrary.clearNotice, wallpaperEngine.clearNotice]);

  return {
    clearNotice,
    gameDirectory: {
      busy: game.busy,
      save: game.save,
      select: game.select,
      value: game.value,
    },
    notice: game.notice ?? patchLibrary.notice ?? wallpaperEngine.notice,
    patchLibraryDirectory: {
      busy: patchLibrary.busy,
      save: patchLibrary.save,
      select: patchLibrary.select,
      value: patchLibrary.value,
    },
    wallpaperEngineDirectory: {
      busy: wallpaperEngine.busy,
      save: wallpaperEngine.save,
      select: wallpaperEngine.select,
      value: wallpaperEngine.value,
    },
  };
}
