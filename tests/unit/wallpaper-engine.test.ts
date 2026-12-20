import { win32 } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyWallpaperEngineType,
  isEmbeddableWallpaperProject,
  isWallpaperEntryFile,
  parseSteamLibraryFolders,
  parseWallpaperEngineProjectJson,
  resolveWallpaperFilePath,
  resolveWallpaperProtocolUrl,
  wallpaperContentType,
  wallpaperEngineProjectId,
  wallpaperProtocolUrl,
} from "../../src/core/wallpapers/wallpaper-engine";
import { WALLPAPER_SCHEME } from "../../src/shared/wallpaper-scheme";

describe("wallpaper engine metadata parsing", () => {
  it("reads library paths from new and legacy libraryfolders.vdf formats", () => {
    const modern = `"libraryfolders"
{
  "0"
  {
    "path" "D:\\\\Steam"
    "label" ""
  }
  "1"
  {
    "path" "E:\\\\SteamLibrary"
  }
}`;
    expect(parseSteamLibraryFolders(modern)).toEqual(["D:\\Steam", "E:\\SteamLibrary"]);

    const legacy = `"LibraryFolders"
{
  "TimeNextStatsReport" "12345"
  "ContentStatsID" "-1"
  "1" "D:\\\\SteamLibrary"
  "2" "E:\\\\Games"
}`;
    expect(parseSteamLibraryFolders(legacy)).toEqual(["D:\\SteamLibrary", "E:\\Games"]);
  });

  it("parses project.json and skips presets or invalid files", () => {
    expect(
      parseWallpaperEngineProjectJson(
        '\uFEFF{"title":"  星空  ","type":"Video","file":"clip.mp4","preview":"preview.jpg"}',
      ),
    ).toEqual({ title: "星空", type: "video", file: "clip.mp4", preview: "preview.jpg" });
    expect(
      parseWallpaperEngineProjectJson('{"title":"预设","type":"preset","file":""}'),
    ).toBeNull();
    expect(parseWallpaperEngineProjectJson('{"title":"无类型"}')).toBeNull();
    expect(parseWallpaperEngineProjectJson("{broken")).toBeNull();
    expect(
      parseWallpaperEngineProjectJson('{"type":"scene","title":"","file":"scene.json"}'),
    ).toEqual({ title: null, type: "scene", file: "scene.json", preview: null });
  });

  it("classifies types and only allows safe video/web entry files", () => {
    expect(classifyWallpaperEngineType("Video")).toBe("video");
    expect(classifyWallpaperEngineType("web")).toBe("web");
    expect(classifyWallpaperEngineType("scene")).toBe("scene");
    expect(classifyWallpaperEngineType("application")).toBe("other");

    expect(isWallpaperEntryFile("video", "clip.mp4")).toBe(true);
    expect(isWallpaperEntryFile("video", "clip.WEBM")).toBe(true);
    expect(isWallpaperEntryFile("video", "clip.mkv")).toBe(false);
    expect(isWallpaperEntryFile("video", "../clip.mp4")).toBe(false);
    expect(isWallpaperEntryFile("video", "C:\\clip.mp4")).toBe(false);
    expect(isWallpaperEntryFile("web", "index.html")).toBe(true);
    expect(isWallpaperEntryFile("web", "index.exe")).toBe(false);
    expect(isWallpaperEntryFile("scene", "scene.json")).toBe(false);
  });

  it("treats only playable video/web projects as embeddable wallpapers", () => {
    const base = {
      id: "workshop:1",
      source: "workshop" as const,
      directory: "D:\\we\\1",
      title: "示例",
      previewRelativePath: null,
    };
    expect(
      isEmbeddableWallpaperProject({
        ...base,
        type: "video",
        embeddable: true,
        entryRelativePath: "clip.mp4",
      }),
    ).toBe(true);
    expect(
      isEmbeddableWallpaperProject({
        ...base,
        type: "web",
        embeddable: true,
        entryRelativePath: "index.html",
      }),
    ).toBe(true);
    expect(
      isEmbeddableWallpaperProject({
        ...base,
        type: "scene",
        embeddable: false,
        entryRelativePath: null,
      }),
    ).toBe(false);
    expect(
      isEmbeddableWallpaperProject({
        ...base,
        type: "video",
        embeddable: false,
        entryRelativePath: null,
      }),
    ).toBe(false);
    expect(
      isEmbeddableWallpaperProject({
        ...base,
        type: "scene",
        embeddable: true,
        entryRelativePath: "scene.json",
      }),
    ).toBe(false);
  });
});

describe("wallpaper protocol URLs", () => {
  it("round-trips project ids and nested relative paths with Chinese and spaces", () => {
    const id = wallpaperEngineProjectId("workshop", "1288484265");
    const url = wallpaperProtocolUrl(id, "素材/背景 1.jpg");
    expect(url.startsWith(`${WALLPAPER_SCHEME}://project/`)).toBe(true);
    expect(resolveWallpaperProtocolUrl(url)).toEqual({
      ok: true,
      value: { projectId: "workshop:1288484265", relativePath: "素材/背景 1.jpg" },
    });
  });

  it("rejects traversal, absolute paths, query strings, hashes and foreign schemes", () => {
    const invalid = [
      "dnf-wallpaper://project/workshop%3A1/..%2Fsecret.txt",
      "dnf-wallpaper://project/workshop%3A1/%2e%2e/secret.txt",
      "dnf-wallpaper://project/workshop%3A1/C%3A%5Csecret.txt",
      "dnf-wallpaper://project/workshop%3A1/%5Csecret.txt",
      "dnf-wallpaper://project/workshop%3A1/index.html?x=1",
      "dnf-wallpaper://project/workshop%3A1/index.html#hash",
      "dnf-wallpaper://other/workshop%3A1/index.html",
      "dnf-wallpaper://project/workshop%3A1/",
      "dnf-wallpaper://project/",
      "dnf-asset://wallpaper/a.png",
    ];
    for (const url of invalid) {
      expect(resolveWallpaperProtocolUrl(url)).toEqual({
        ok: false,
        error: { code: "WALLPAPER_URL_INVALID" },
      });
    }
  });

  it("resolves files only inside the project directory", () => {
    const directory = win32.join("D:\\wallpapers", "project 1");
    expect(resolveWallpaperFilePath(directory, "js/main.js")).toBe(
      win32.join(directory, "js", "main.js"),
    );
    expect(resolveWallpaperFilePath(directory, "../other/file.js")).toBeNull();
    expect(resolveWallpaperFilePath(directory, "..\\other\\file.js")).toBeNull();
    expect(resolveWallpaperFilePath(directory, "C:\\Windows\\win.ini")).toBeNull();
  });

  it("maps common wallpaper asset extensions to content types", () => {
    expect(wallpaperContentType("clip.mp4")).toBe("video/mp4");
    expect(wallpaperContentType("clip.WEBM")).toBe("video/webm");
    expect(wallpaperContentType("index.html")).toContain("text/html");
    expect(wallpaperContentType("app.js")).toContain("javascript");
    expect(wallpaperContentType("preview.jpg")).toBe("image/jpeg");
    expect(wallpaperContentType("unknown.xyz")).toBe("application/octet-stream");
  });
});
