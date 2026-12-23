import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/renderer/App";
import { createFakeApi, WORKSPACE_SNAPSHOT } from "./fake-api";

afterEach(cleanup);

async function openSettings(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  await screen.findByRole("dialog", { name: "设置" });
}

describe("wallpaper engine directory binding", () => {
  it("shows the persisted Wallpaper Engine directory", async () => {
    const api = {
      ...createFakeApi(WORKSPACE_SNAPSHOT),
      getWallpaperEngineDirectory: async () => ({
        ok: true as const,
        value: { wallpaperEngineDirectory: "D:\\Steam\\steamapps\\common\\wallpaper_engine" },
      }),
    };

    render(<App api={api} />);
    await openSettings();

    const input = await screen.findByRole("textbox", { name: "Wallpaper Engine 目录" });
    await waitFor(() =>
      expect(input).toHaveValue("D:\\Steam\\steamapps\\common\\wallpaper_engine"),
    );
  });

  it("saves a manually entered directory on blur", async () => {
    const setWallpaperEngineDirectory = vi.fn(
      async ({ wallpaperEngineDirectory }: { wallpaperEngineDirectory: string }) => ({
        ok: true as const,
        value: { wallpaperEngineDirectory },
      }),
    );
    const api = {
      ...createFakeApi(WORKSPACE_SNAPSHOT),
      getWallpaperEngineDirectory: async () => ({
        ok: true as const,
        value: { wallpaperEngineDirectory: null },
      }),
      setWallpaperEngineDirectory,
    };

    render(<App api={api} />);
    await openSettings();
    const input = await screen.findByRole("textbox", { name: "Wallpaper Engine 目录" });
    await waitFor(() => expect(input).not.toBeDisabled());
    fireEvent.change(input, {
      target: { value: "D:\\Steam\\steamapps\\workshop\\content\\431960" },
    });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(setWallpaperEngineDirectory).toHaveBeenCalledWith({
        wallpaperEngineDirectory: "D:\\Steam\\steamapps\\workshop\\content\\431960",
      });
    });
  });

  it("selects a directory with the browse button", async () => {
    const selectWallpaperEngineDirectory = vi.fn(async () => ({
      ok: true as const,
      value: { wallpaperEngineDirectory: "E:\\WallpaperEngine\\projects\\myprojects" },
    }));
    const api = {
      ...createFakeApi(WORKSPACE_SNAPSHOT),
      getWallpaperEngineDirectory: async () => ({
        ok: true as const,
        value: { wallpaperEngineDirectory: null },
      }),
      selectWallpaperEngineDirectory,
    };

    render(<App api={api} />);
    await openSettings();
    fireEvent.click(await screen.findByRole("button", { name: "浏览 Wallpaper Engine 目录" }));

    expect(selectWallpaperEngineDirectory).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Wallpaper Engine 目录" })).toHaveValue(
        "E:\\WallpaperEngine\\projects\\myprojects",
      ),
    );
  });

  it("prompts the user to configure the directory before listing dynamic wallpapers", async () => {
    const api = {
      ...createFakeApi(WORKSPACE_SNAPSHOT),
      listDynamicWallpapers: async () => ({
        ok: true as const,
        value: { installed: false, configured: false, items: [] },
      }),
    };

    render(<App api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "调整外观" }));
    const dialog = await screen.findByRole("dialog", { name: "调整外观" });
    fireEvent.click(within(dialog).getByRole("button", { name: "wallpaper" }));

    expect(
      await screen.findByText("请先在「设置 → 常规设置」里指定 Wallpaper Engine 目录。"),
    ).toBeInTheDocument();
  });
});
