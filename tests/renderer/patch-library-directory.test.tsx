import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/renderer/App";
import { createFakeApi, WORKSPACE_SNAPSHOT } from "./fake-api";

afterEach(cleanup);

async function openSettings(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  await screen.findByRole("dialog", { name: "设置" });
}

describe("patch library directory binding", () => {
  it("shows the persisted patch library directory", async () => {
    const api = {
      ...createFakeApi(WORKSPACE_SNAPSHOT),
      getPatchLibraryDirectory: async () => ({
        ok: true as const,
        value: { patchLibraryDirectory: "E:\\补丁资源库" },
      }),
    };

    render(<App api={api} />);
    await openSettings();

    const input = await screen.findByRole("textbox", { name: "补丁资源库目录" });
    await waitFor(() => expect(input).toHaveValue("E:\\补丁资源库"));
  });

  it("saves a manually entered patch library directory on blur", async () => {
    const setPatchLibraryDirectory = vi.fn(
      async ({ patchLibraryDirectory }: { patchLibraryDirectory: string }) => ({
        ok: true as const,
        value: { patchLibraryDirectory },
      }),
    );
    const api = {
      ...createFakeApi(WORKSPACE_SNAPSHOT),
      getPatchLibraryDirectory: async () => ({
        ok: true as const,
        value: { patchLibraryDirectory: "E:\\旧补丁库" },
      }),
      setPatchLibraryDirectory,
    };

    render(<App api={api} />);
    await openSettings();
    const input = await screen.findByRole("textbox", { name: "补丁资源库目录" });
    fireEvent.change(input, { target: { value: "E:\\新补丁库" } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(setPatchLibraryDirectory).toHaveBeenCalledWith({
        patchLibraryDirectory: "E:\\新补丁库",
      });
    });
  });

  it("keeps an emptied patch library directory blank instead of restoring a path", async () => {
    const setPatchLibraryDirectory = vi.fn(async () => ({
      ok: true as const,
      value: { patchLibraryDirectory: "" },
    }));
    const api = {
      ...createFakeApi(WORKSPACE_SNAPSHOT),
      getPatchLibraryDirectory: async () => ({
        ok: true as const,
        value: { patchLibraryDirectory: "E:\\自定义补丁库" },
      }),
      setPatchLibraryDirectory,
    };

    render(<App api={api} />);
    await openSettings();
    const input = await screen.findByRole("textbox", { name: "补丁资源库目录" });
    await waitFor(() => expect(input).toHaveValue("E:\\自定义补丁库"));
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(setPatchLibraryDirectory).toHaveBeenCalledWith({
        patchLibraryDirectory: "",
      });
      expect(input).toHaveValue("");
    });
  });

  it("selects a patch library directory from the settings dialog", async () => {
    const selectPatchLibraryDirectory = vi.fn(async () => ({
      ok: true as const,
      value: { patchLibraryDirectory: "E:\\补丁资源库" },
    }));
    const api = {
      ...createFakeApi(WORKSPACE_SNAPSHOT),
      getPatchLibraryDirectory: async () => ({
        ok: true as const,
        value: { patchLibraryDirectory: "E:\\旧补丁库" },
      }),
      selectPatchLibraryDirectory,
    };

    render(<App api={api} />);
    await openSettings();
    fireEvent.click(await screen.findByRole("button", { name: "浏览补丁资源库目录" }));

    expect(selectPatchLibraryDirectory).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "补丁资源库目录" })).toHaveValue("E:\\补丁资源库"),
    );
  });
});
