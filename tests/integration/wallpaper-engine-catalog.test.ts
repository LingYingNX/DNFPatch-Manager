import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createWallpaperEngineCatalog,
  resolveWallpaperEngineRoots,
  scanWallpaperEngineProjects,
} from "../../src/core/wallpapers/wallpaper-engine-catalog";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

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

type Fixture = {
  readonly root: string;
  readonly install: string;
  readonly workshop: string;
  readonly secondWorkshop: string;
  readonly looseProjects: string;
};

async function createFixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "dnf-wallpaper-engine-"));
  temporaryDirectories.push(root);
  const install = join(root, "Steam", "steamapps", "common", "wallpaper_engine");
  const workshop = join(root, "Steam", "steamapps", "workshop", "content", "431960");
  const secondWorkshop = join(root, "SteamLibrary", "steamapps", "workshop", "content", "431960");
  const looseProjects = join(root, "自定义壁纸");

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
  await writeProject(
    join(looseProjects, "3001"),
    { title: "散装视频", type: "video", file: "clip.mp4", preview: "preview.jpg" },
    ["clip.mp4", "preview.jpg"],
  );

  return { root, install, workshop, secondWorkshop, looseProjects };
}

describe("wallpaper engine roots", () => {
  it("returns nothing when the user has not chosen a directory", async () => {
    expect(await resolveWallpaperEngineRoots(null)).toEqual({ projectDirectories: [] });
    expect(await resolveWallpaperEngineRoots("   ")).toEqual({ projectDirectories: [] });
  });

  it("expands a Wallpaper Engine install directory into my/default projects plus sibling workshop", async () => {
    const fixture = await createFixture();
    expect(await resolveWallpaperEngineRoots(fixture.install)).toEqual({
      projectDirectories: [
        { directory: join(fixture.install, "projects", "myprojects"), source: "my" },
        { directory: join(fixture.install, "projects", "defaultprojects"), source: "default" },
        { directory: fixture.workshop, source: "workshop" },
      ],
    });
  });

  it("accepts a steamapps folder and expands common/workshop locations", async () => {
    const fixture = await createFixture();
    const steamapps = join(fixture.root, "Steam", "steamapps");
    expect(await resolveWallpaperEngineRoots(steamapps)).toEqual({
      projectDirectories: [
        { directory: join(fixture.install, "projects", "myprojects"), source: "my" },
        { directory: join(fixture.install, "projects", "defaultprojects"), source: "default" },
        { directory: fixture.workshop, source: "workshop" },
      ],
    });
  });

  it("accepts workshop, myprojects, defaultprojects and loose project folders", async () => {
    const fixture = await createFixture();
    expect(await resolveWallpaperEngineRoots(fixture.workshop)).toEqual({
      projectDirectories: [{ directory: fixture.workshop, source: "workshop" }],
    });
    expect(
      await resolveWallpaperEngineRoots(join(fixture.install, "projects", "myprojects")),
    ).toEqual({
      projectDirectories: [
        { directory: join(fixture.install, "projects", "myprojects"), source: "my" },
      ],
    });
    expect(await resolveWallpaperEngineRoots(fixture.looseProjects)).toEqual({
      projectDirectories: [{ directory: fixture.looseProjects, source: "custom" }],
    });
    expect(await resolveWallpaperEngineRoots(join(fixture.looseProjects, "3001"))).toEqual({
      projectDirectories: [{ directory: fixture.looseProjects, source: "custom" }],
    });
  });
});

describe("wallpaper engine catalog", () => {
  it("scans the chosen workshop folder, skips presets, and only embeds existing video/web entries", async () => {
    const fixture = await createFixture();
    const roots = await resolveWallpaperEngineRoots(fixture.workshop);
    const snapshot = await scanWallpaperEngineProjects(roots, fixture.workshop);

    expect(snapshot.configured).toBe(true);
    expect(snapshot.directory).toBe(fixture.workshop);
    const byId = new Map(snapshot.projects.map((project) => [project.id, project]));
    expect([...byId.keys()].sort()).toEqual([
      "workshop:1001",
      "workshop:1002",
      "workshop:1003",
      "workshop:1005",
    ]);
    expect(byId.get("workshop:1001")).toMatchObject({
      title: "星空视频",
      type: "video",
      embeddable: true,
      entryRelativePath: "clip.mp4",
      previewRelativePath: "preview.jpg",
    });
    expect(byId.get("workshop:1002")).toMatchObject({
      type: "scene",
      embeddable: false,
      previewRelativePath: "preview.gif",
    });
    expect(byId.get("workshop:1003")).toMatchObject({ embeddable: false, entryRelativePath: null });
  });

  it("scans my/default projects when the user picks the Wallpaper Engine install folder", async () => {
    const fixture = await createFixture();
    const roots = await resolveWallpaperEngineRoots(fixture.install);
    const snapshot = await scanWallpaperEngineProjects(roots, fixture.install);

    const byId = new Map(snapshot.projects.map((project) => [project.id, project]));
    // 选安装目录会连带扫描同库创意工坊，默认壁纸与订阅壁纸一起出现。
    expect([...byId.keys()].sort()).toEqual([
      "default:arsenal",
      "my:mine",
      "workshop:1001",
      "workshop:1002",
      "workshop:1003",
      "workshop:1005",
    ]);
    expect(byId.get("default:arsenal")).toMatchObject({ type: "scene", embeddable: false });
    expect(byId.get("my:mine")).toMatchObject({
      type: "web",
      embeddable: true,
      entryRelativePath: "index.html",
    });
  });

  it("caches the catalog and rescans after the directory changes", async () => {
    const fixture = await createFixture();
    let directory: string | null = fixture.workshop;
    const catalog = createWallpaperEngineCatalog({ readDirectory: async () => directory });

    const initial = await catalog.ensureLoaded();
    expect(initial.projects.some((project) => project.id === "custom:3001")).toBe(false);

    directory = fixture.looseProjects;
    expect(await catalog.getProject("custom:3001")).toBeUndefined();
    catalog.invalidate();
    const refreshed = await catalog.scan();
    expect(refreshed.directory).toBe(fixture.looseProjects);
    expect(refreshed.projects.map((project) => project.id)).toEqual(["custom:3001"]);

    directory = null;
    catalog.invalidate();
    expect(await catalog.scan()).toEqual({ configured: false, directory: null, projects: [] });
  });

  it("reuses the disk cache across instances and refreshes it on scan", async () => {
    const fixture = await createFixture();
    const cacheFile = join(fixture.root, "wallpaper-engine-cache.json");
    const directory = fixture.workshop;
    const first = createWallpaperEngineCatalog({
      cacheFile,
      readDirectory: async () => directory,
    });
    expect(
      (await first.ensureLoaded()).projects.some((project) => project.id === "workshop:1001"),
    ).toBe(true);

    await writeProject(
      join(fixture.workshop, "1006"),
      { title: "新增视频", type: "video", file: "clip.mp4", preview: "preview.jpg" },
      ["clip.mp4", "preview.jpg"],
    );
    const second = createWallpaperEngineCatalog({
      cacheFile,
      readDirectory: async () => directory,
    });
    expect(
      (await second.ensureLoaded()).projects.some((project) => project.id === "workshop:1006"),
    ).toBe(false);
    expect((await second.scan()).projects.some((project) => project.id === "workshop:1006")).toBe(
      true,
    );

    const third = createWallpaperEngineCatalog({
      cacheFile,
      readDirectory: async () => directory,
    });
    expect(
      (await third.ensureLoaded()).projects.some((project) => project.id === "workshop:1006"),
    ).toBe(true);
  });
});
