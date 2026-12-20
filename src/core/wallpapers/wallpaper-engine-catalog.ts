import { readdir, readFile, stat } from "node:fs/promises";
import { win32 } from "node:path";
import { pathKey } from "../../shared/path-key";
import {
  classifyWallpaperEngineType,
  isWallpaperEntryFile,
  isWallpaperPreviewFile,
  parseSteamLibraryFolders,
  parseWallpaperEngineProjectJson,
  type WallpaperEngineProject,
  type WallpaperEngineSource,
  wallpaperEngineProjectId,
} from "./wallpaper-engine";

/** Wallpaper Engine 安装位置与所有 Steam 库的创意工坊目录（应用 431960）。 */
export type WallpaperEngineRoots = {
  readonly installDirectory: string | null;
  readonly workshopDirectories: readonly string[];
};

export type WallpaperEngineSnapshot = {
  readonly installed: boolean;
  readonly projects: readonly WallpaperEngineProject[];
};

export type WallpaperEngineCatalog = {
  readonly ensureLoaded: () => Promise<WallpaperEngineSnapshot>;
  readonly scan: () => Promise<WallpaperEngineSnapshot>;
  readonly getProject: (id: string) => Promise<WallpaperEngineProject | undefined>;
};

export type WallpaperEngineCatalogOptions = {
  readonly readSteamPaths: () => Promise<readonly string[]>;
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

/** 从 Steam 根目录（注册表/常见安装位置）解析出库目录，并定位 Wallpaper Engine 与创意工坊。 */
export async function discoverWallpaperEngineRoots(
  steamPaths: readonly string[],
): Promise<WallpaperEngineRoots> {
  const libraries: string[] = [];
  const seen = new Set<string>();
  const addLibrary = (path: string): void => {
    if (path.trim() === "") return;
    const resolved = win32.resolve(path);
    const key = pathKey(resolved);
    if (seen.has(key)) return;
    seen.add(key);
    libraries.push(resolved);
  };

  for (const steamPath of steamPaths) {
    addLibrary(steamPath);
    try {
      const content = await readFile(
        win32.join(steamPath, "steamapps", "libraryfolders.vdf"),
        "utf8",
      );
      for (const library of parseSteamLibraryFolders(content)) addLibrary(library);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
    }
  }

  let installDirectory: string | null = null;
  const workshopDirectories: string[] = [];
  for (const library of libraries) {
    if (installDirectory === null) {
      const candidate = win32.join(library, "steamapps", "common", "wallpaper_engine");
      if (await pathIsDirectory(candidate)) installDirectory = candidate;
    }
    const workshop = win32.join(library, "steamapps", "workshop", "content", "431960");
    if (await pathIsDirectory(workshop)) workshopDirectories.push(workshop);
  }
  return { installDirectory, workshopDirectories };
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
): Promise<WallpaperEngineSnapshot> {
  const groups: Promise<WallpaperEngineProject[]>[] = [];
  if (roots.installDirectory !== null) {
    groups.push(
      scanSourceDirectory(
        "default",
        win32.join(roots.installDirectory, "projects", "defaultprojects"),
      ),
    );
    groups.push(
      scanSourceDirectory("my", win32.join(roots.installDirectory, "projects", "myprojects")),
    );
  }
  for (const workshopDirectory of roots.workshopDirectories) {
    groups.push(scanSourceDirectory("workshop", workshopDirectory));
  }

  const byId = new Map<string, WallpaperEngineProject>();
  for (const project of (await Promise.all(groups)).flat()) {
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
    installed: roots.installDirectory !== null || roots.workshopDirectories.length > 0,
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
      const steamPaths = await options.readSteamPaths();
      const roots = await discoverWallpaperEngineRoots(steamPaths);
      return await scanWallpaperEngineProjects(roots);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return { installed: false, projects: [] };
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
  };
}
