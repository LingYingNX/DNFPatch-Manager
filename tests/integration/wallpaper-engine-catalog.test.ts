import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createWallpaperEngineCatalog,
  discoverWallpaperEngineRoots,
  scanWallpaperEngineProjects,
} from "../../src/core/wallpapers/wallpaper-engine-catalog";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

function escapeVdfPath(path: string): string {
  return path.replaceAll("\\", "\\\\");
}

async function writeProject(
  directory: string,
  project: Record<string, unknown>,
  files: readonly string[] = [],
): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "project.json"), JSON.stringify(project), "utf8");
  for (const file of files) {
    const target = join(directory, file);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, "content");
  }
}

async function createSteamFixture(): Promise<{
  readonly steamRoot: string;
  readonly secondLibrary: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "dnf-wallpaper-engine-"));
  temporaryDirectories.push(root);
  const steamRoot = join(root, "Steam");
  const secondLibrary = join(root, "SteamLibrary");
  const install = join(steamRoot, "steamapps", "common", "wallpaper_engine");
  const workshop = join(steamRoot, "steamapps", "workshop", "content", "431960");
  const secondWorkshop = join(secondLibrary, "steamapps", "workshop", "content", "431960");

  await mkdir(join(steamRoot, "steamapps"), { recursive: true });
  await mkdir(secondLibrary, { recursive: true });
  await writeFile(
    join(steamRoot, "steamapps", "libraryfolders.vdf"),
    `"libraryfolders"
{
  "0"
  {
    "path" "${escapeVdfPath(steamRoot)}"
  }
  "1"
  {
    "path" "${escapeVdfPath(secondLibrary)}"
  }
}`,
    "utf8",
  );

  await writeProject(
    join(install, "projects", "defaultprojects", "arsenal"),
    { title: "Arsenal", type: "scene", file: "scene.json", preview: "preview.jpg" },
    ["preview.jpg"],
  );
  await writeProject(
    join(install, "projects", "myprojects", "mine"),
    { title: "我的网页壁纸", type: "web", file: "index.html", preview: "preview.png" },
    ["index.html", "preview.png"],
  );
  await writeProject(
    join(workshop, "1001"),
    { title: "星空视频", type: "video", file: "clip.mp4", preview: "preview.jpg" },
    ["clip.mp4", "preview.jpg"],
  );
  await writeProject(
    join(workshop, "1002"),
    { title: "场景壁纸", type: "Scene", file: "scene.json", preview: "preview.gif" },
    ["preview.gif"],
  );
  await writeProject(
    join(workshop, "1003"),
    { title: "缺文件视频", type: "video", file: "missing.mp4", preview: "preview.jpg" },
    ["preview.jpg"],
  );
  await writeProject(
    join(workshop, "1004"),
    { title: "音乐壁纸预设", type: "preset", file: "", preview: "preview.jpg" },
    ["preview.jpg"],
  );
  await writeProject(
    join(workshop, "1005"),
    { title: "霓虹网页", type: "Web", file: "index.html", preview: "preview.jpg" },
    ["index.html", "preview.jpg"],
  );
  await writeProject(
    join(secondWorkshop, "2001"),
    { title: "第二库视频", type: "video", file: "sub/clip.webm", preview: "preview.jpg" },
    ["sub/clip.webm", "preview.jpg"],
  );

  return { steamRoot, secondLibrary };
}

describe("wallpaper engine catalog", () => {
  it("discovers the install directory and workshop folders across Steam libraries", async () => {
    const { steamRoot, secondLibrary } = await createSteamFixture();
    const roots = await discoverWallpaperEngineRoots([steamRoot]);

    expect(roots.installDirectory).toBe(join(steamRoot, "steamapps", "common", "wallpaper_engine"));
    expect(roots.workshopDirectories).toEqual([
      join(steamRoot, "steamapps", "workshop", "content", "431960"),
      join(secondLibrary, "steamapps", "workshop", "content", "431960"),
    ]);

    const missing = await discoverWallpaperEngineRoots([join(steamRoot, "does-not-exist")]);
    expect(missing).toEqual({ installDirectory: null, workshopDirectories: [] });
  });

  it("scans projects, skips presets, and marks only existing video/web files as embeddable", async () => {
    const { steamRoot } = await createSteamFixture();
    const roots = await discoverWallpaperEngineRoots([steamRoot]);
    const snapshot = await scanWallpaperEngineProjects(roots);

    expect(snapshot.installed).toBe(true);
    const byId = new Map(snapshot.projects.map((project) => [project.id, project]));
    expect([...byId.keys()].sort()).toEqual([
      "default:arsenal",
      "my:mine",
      "workshop:1001",
      "workshop:1002",
      "workshop:1003",
      "workshop:1005",
      "workshop:2001",
    ]);

    expect(byId.get("workshop:1001")).toMatchObject({
      title: "星空视频",
      type: "video",
      embeddable: true,
      entryRelativePath: "clip.mp4",
      previewRelativePath: "preview.jpg",
    });
    expect(byId.get("workshop:1002")).toMatchObject({
      title: "场景壁纸",
      type: "scene",
      embeddable: false,
      entryRelativePath: null,
      previewRelativePath: "preview.gif",
    });
    expect(byId.get("workshop:1003")).toMatchObject({ embeddable: false, entryRelativePath: null });
    expect(byId.get("default:arsenal")).toMatchObject({ type: "scene", embeddable: false });
    expect(byId.get("my:mine")).toMatchObject({
      type: "web",
      embeddable: true,
      entryRelativePath: "index.html",
    });
    expect(byId.get("workshop:1005")).toMatchObject({ type: "web", embeddable: true });
    expect(byId.get("workshop:2001")).toMatchObject({
      embeddable: true,
      entryRelativePath: "sub/clip.webm",
    });
  });

  it("caches the catalog and picks up new wallpapers on an explicit rescan", async () => {
    const { steamRoot } = await createSteamFixture();
    const catalog = createWallpaperEngineCatalog({
      readSteamPaths: async () => [steamRoot],
    });

    const initial = await catalog.ensureLoaded();
    expect(initial.projects.some((project) => project.id === "workshop:3001")).toBe(false);

    const workshop = join(steamRoot, "steamapps", "workshop", "content", "431960");
    await writeProject(
      join(workshop, "3001"),
      { title: "新壁纸", type: "video", file: "new.mp4", preview: "preview.jpg" },
      ["new.mp4", "preview.jpg"],
    );

    expect(await catalog.getProject("workshop:3001")).toBeUndefined();
    const refreshed = await catalog.scan();
    expect(refreshed.projects.some((project) => project.id === "workshop:3001")).toBe(true);
    expect(await catalog.getProject("workshop:3001")).toMatchObject({
      title: "新壁纸",
      embeddable: true,
    });
  });

  it("returns an empty snapshot when Steam paths cannot be read", async () => {
    const catalog = createWallpaperEngineCatalog({
      readSteamPaths: async () => {
        throw new Error("registry unavailable");
      },
    });
    expect(await catalog.scan()).toEqual({ installed: false, projects: [] });
  });
});
