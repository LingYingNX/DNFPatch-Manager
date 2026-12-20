import { readdir, readFile, stat } from "node:fs/promises";
import { win32 } from "node:path";
import {
  classifyWallpaperEngineType,
  isWallpaperEntryFile,
  isWallpaperPreviewFile,
  parseWallpaperEngineProjectJson,
  type WallpaperEngineProject,
  type WallpaperEngineSource,
  wallpaperEngineProjectId,
} from "./wallpaper-engine";

/** 用户指定的 Wallpaper Engine 目录解析出的扫描位置。 */
export type WallpaperEngineRoots = {
  /** 需要扫描的壁纸项目目录（每个子目录含 project.json）。 */
  readonly projectDirectories: readonly {
    readonly directory: string;
    readonly source: WallpaperEngineSource;
  }[];
};

export type WallpaperEngineSnapshot = {
  /** 用户是否已在设置里指定 Wallpaper Engine 目录。 */
  readonly configured: boolean;
  readonly directory: string | null;
  readonly projects: readonly WallpaperEngineProject[];
};

export type WallpaperEngineCatalog = {
  readonly ensureLoaded: () => Promise<WallpaperEngineSnapshot>;
  readonly scan: () => Promise<WallpaperEngineSnapshot>;
  readonly getProject: (id: string) => Promise<WallpaperEngineProject | undefined>;
  /** 用户改了目录后丢弃缓存，下一次读取重新扫描。 */
  readonly invalidate: () => void;
};

export type WallpaperEngineCatalogOptions = {
  /** 用户在设置里指定的目录；未指定时为 null。 */
  readonly readDirectory: () => Promise<string | null>;
};

async function pathIsDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (error instanceof Error) return false;
    throw error;
  }
}

async function pathIsFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (error instanceof Error) return false;
    throw error;
  }
}

/**
 * 把用户选择的目录展开成要扫描的项目目录。
 * 允许选择：壁纸项目文件夹、`myprojects` / `defaultprojects`、Wallpaper Engine 安装目录、
 * `steamapps` 目录、创意工坊的 `431960` 目录。都不匹配时直接扫描所选目录本身。
 * 选择安装目录时会一并扫描同一 Steam 库的创意工坊目录，避免只看到官方默认壁纸。
 */
export async function resolveWallpaperEngineRoots(
  selectedDirectory: string | null,
): Promise<WallpaperEngineRoots> {
  if (selectedDirectory === null || selectedDirectory.trim() === "") {
    return { projectDirectories: [] };
  }
  const selected = win32.resolve(selectedDirectory);

  if (await pathIsFile(win32.join(selected, "project.json"))) {
    const parent = win32.dirname(selected);
    return { projectDirectories: [{ directory: parent, source: "custom" }] };
  }

  const name = win32.basename(selected).toLocaleLowerCase();
  if (name === "myprojects") {
    return { projectDirectories: [{ directory: selected, source: "my" }] };
  }
  if (name === "defaultprojects") {
    return { projectDirectories: [{ directory: selected, source: "default" }] };
  }
  if (name === "431960") {
    return { projectDirectories: [{ directory: selected, source: "workshop" }] };
  }

  const projectDirectories: {
    directory: string;
    source: WallpaperEngineSource;
  }[] = [];
  const addIfDirectory = async (
    directory: string,
    source: WallpaperEngineSource,
  ): Promise<void> => {
    if (await pathIsDirectory(directory)) projectDirectories.push({ directory, source });
  };

  if (name === "steamapps") {
    await addIfDirectory(
      win32.join(selected, "common", "wallpaper_engine", "projects", "myprojects"),
      "my",
    );
    await addIfDirectory(
      win32.join(selected, "common", "wallpaper_engine", "projects", "defaultprojects"),
      "default",
    );
    await addIfDirectory(win32.join(selected, "workshop", "content", "431960"), "workshop");
    return projectDirectories.length > 0
      ? { projectDirectories }
      : { projectDirectories: [{ directory: selected, source: "custom" }] };
  }

  await addIfDirectory(win32.join(selected, "projects", "myprojects"), "my");
  await addIfDirectory(win32.join(selected, "projects", "defaultprojects"), "default");
  if (projectDirectories.length > 0) {
    // 安装目录：<库>/steamapps/common/wallpaper_engine → <库>/steamapps/workshop/content/431960
    await addIfDirectory(
      win32.join(selected, "..", "..", "workshop", "content", "431960"),
      "workshop",
    );
    return { projectDirectories };
  }
  await addIfDirectory(
    win32.join(selected, "steamapps", "workshop", "content", "431960"),
    "workshop",
  );
  if (projectDirectories.length > 0) return { projectDirectories };

  return { projectDirectories: [{ directory: selected, source: "custom" }] };
}

async function scanSourceDirectory(
  source: WallpaperEngineSource,
  baseDirectory: string,
): Promise<WallpaperEngineProject[]> {
  const entries = await readdir(baseDirectory, { withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error) return null;
    throw error;
  });
  if (entries === null) return [];

  const scanned = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry): Promise<WallpaperEngineProject | null> => {
        const directory = win32.join(baseDirectory, entry.name);
        let content: string;
        try {
          content = await readFile(win32.join(directory, "project.json"), "utf8");
        } catch (error) {
          if (error instanceof Error) return null;
          throw error;
        }
        const parsed = parseWallpaperEngineProjectJson(content);
        if (parsed === null) return null;
        const type = classifyWallpaperEngineType(parsed.type);

        let entryRelativePath: string | null = null;
        if (
          (type === "video" || type === "web") &&
          parsed.file !== null &&
          isWallpaperEntryFile(type, parsed.file) &&
          (await pathIsFile(win32.resolve(directory, parsed.file)))
        ) {
          entryRelativePath = parsed.file.replaceAll("\\", "/");
        }

        let previewRelativePath: string | null = null;
        if (
          parsed.preview !== null &&
          isWallpaperPreviewFile(parsed.preview) &&
          (await pathIsFile(win32.resolve(directory, parsed.preview)))
        ) {
          previewRelativePath = parsed.preview.replaceAll("\\", "/");
        }

        return {
          id: wallpaperEngineProjectId(source, entry.name),
          source,
          directory,
          title: parsed.title ?? entry.name,
          type,
          embeddable: entryRelativePath !== null,
          entryRelativePath,
          previewRelativePath,
        };
      }),
  );
  return scanned.filter((project): project is WallpaperEngineProject => project !== null);
}

export async function scanWallpaperEngineProjects(
  roots: WallpaperEngineRoots,
  directory: string | null,
): Promise<WallpaperEngineSnapshot> {
  const byId = new Map<string, WallpaperEngineProject>();
  const groups = await Promise.all(
    roots.projectDirectories.map((entry) => scanSourceDirectory(entry.source, entry.directory)),
  );
  for (const project of groups.flat()) {
    if (!byId.has(project.id)) byId.set(project.id, project);
  }
  const projects = [...byId.values()].sort((left, right) => {
    const byTitle = left.title.localeCompare(right.title, "zh-Hans-CN", {
      numeric: true,
      sensitivity: "base",
    });
    return byTitle !== 0 ? byTitle : left.id.localeCompare(right.id);
  });
  return {
    configured: directory !== null,
    directory,
    projects,
  };
}

export function createWallpaperEngineCatalog(
  options: WallpaperEngineCatalogOptions,
): WallpaperEngineCatalog {
  let cached: WallpaperEngineSnapshot | null = null;
  let inflight: Promise<WallpaperEngineSnapshot> | null = null;

  const load = async (): Promise<WallpaperEngineSnapshot> => {
    try {
      const selected = await options.readDirectory();
      const roots = await resolveWallpaperEngineRoots(selected);
      return await scanWallpaperEngineProjects(roots, selected);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { configured: false, directory: null, projects: [] };
    }
  };

  const run = (): Promise<WallpaperEngineSnapshot> => {
    if (inflight !== null) return inflight;
    const next = load()
      .then((snapshot) => {
        cached = snapshot;
        return snapshot;
      })
      .finally(() => {
        inflight = null;
      });
    inflight = next;
    return next;
  };

  const current = (): Promise<WallpaperEngineSnapshot> =>
    cached === null ? run() : Promise.resolve(cached);

  return {
    ensureLoaded: current,
    scan: run,
    getProject: async (id) => (await current()).projects.find((project) => project.id === id),
    invalidate: () => {
      cached = null;
    },
  };
}
