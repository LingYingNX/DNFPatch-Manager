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

describe("patch tool settings", () => {
  it("shows one compact row per patch tool", async () => {
    render(<App api={createFakeApi(WORKSPACE_SNAPSHOT)} />);
    await openSettings();

    for (const label of ["EX", "ES", "黑猫"]) {
      expect(await screen.findByRole("textbox", { name: `${label} 程序路径` })).toBeVisible();
    }
    expect(screen.queryByText(/设置后可在补丁右键菜单/u)).not.toBeInTheDocument();
  });

  it("saves a manually entered exe path on blur", async () => {
    const setPatchTool = vi.fn(
      async ({ toolId, path }: { toolId: "ex" | "es" | "heimao"; path: string }) => ({
        ok: true as const,
        value: { patchTools: { ex: null, es: null, heimao: null, [toolId]: path } },
      }),
    );
    const api = { ...createFakeApi(WORKSPACE_SNAPSHOT), setPatchTool };

    render(<App api={api} />);
    await openSettings();
    const input = await screen.findByRole("textbox", { name: "EX 程序路径" });
    await waitFor(() => expect(input).not.toBeDisabled());
    fireEvent.change(input, { target: { value: "D:\\Tools\\EX.exe" } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(setPatchTool).toHaveBeenCalledWith({ toolId: "ex", path: "D:\\Tools\\EX.exe" }),
    );
  });

  it("fills the row from the browse button", async () => {
    render(<App api={createFakeApi(WORKSPACE_SNAPSHOT)} />);
    await openSettings();

    fireEvent.click(await screen.findByRole("button", { name: "浏览 黑猫 程序" }));

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "黑猫 程序路径" })).toHaveValue(
        "D:\\Tools\\heimao.exe",
      ),
    );
  });
});
