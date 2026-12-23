import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/renderer/App";
import { createFakeApi, WORKSPACE_SNAPSHOT } from "./fake-api";

afterEach(cleanup);

function stubContextMenuRect(
  layoutSize: { width: number; height: number },
  renderedSize: { width: number; height: number } = layoutSize,
): void {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("item-context-menu") ? layoutSize.width : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("item-context-menu") ? layoutSize.height : 0;
  });
  const original = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.classList.contains("item-context-menu")) {
      return {
        bottom: renderedSize.height,
        height: renderedSize.height,
        left: 0,
        right: renderedSize.width,
        toJSON: () => ({}),
        top: 0,
        width: renderedSize.width,
        x: 0,
        y: 0,
      } as DOMRect;
    }
    return original.call(this);
  });
}

async function openContextMenuAt(clientX: number, clientY: number): Promise<HTMLElement> {
  render(<App api={createFakeApi(WORKSPACE_SNAPSHOT)} />);
  await screen.findByText("coat.npk");
  fireEvent.contextMenu(screen.getByRole("button", { name: /coat\.npk/u }), {
    clientX,
    clientY,
  });
  return screen.findByRole("menu");
}

describe("item context menu placement", () => {
  it("flips upward when there is no room below the cursor", async () => {
    stubContextMenuRect({ width: 150, height: 300 });
    const menu = await openContextMenuAt(100, 760);

    expect(menu).toHaveStyle({ left: "100px", top: "460px" });
  });

  it("opens downward and at the cursor when both sides fit", async () => {
    stubContextMenuRect({ width: 150, height: 300 });
    const menu = await openContextMenuAt(100, 100);

    expect(menu).toHaveStyle({ left: "100px", top: "100px" });
  });

  it("keeps the right edge inside the window when opened near it", async () => {
    stubContextMenuRect({ width: 150, height: 300 });
    const menu = await openContextMenuAt(1000, 100);

    expect(menu).toHaveStyle({ left: "866px", top: "100px" });
  });

  it("uses layout dimensions while the entry animation is scaled", async () => {
    stubContextMenuRect({ width: 150, height: 300 }, { width: 142.5, height: 285 });
    const menu = await openContextMenuAt(1000, 760);

    expect(menu).toHaveStyle({ left: "866px", top: "460px" });
  });
});

describe("item context menu dismissal", () => {
  it("closes when the workspace scrolls", async () => {
    const menu = await openContextMenuAt(100, 100);
    expect(menu).toBeVisible();

    const workspace = document.querySelector('main[aria-label="补丁工作区"]');
    expect(workspace).not.toBeNull();
    fireEvent.scroll(workspace as HTMLElement);

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
});

function stubSubmenuPanelRect(right: number): void {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("item-context-submenu-panel") ? 160 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("item-context-submenu-panel") ? 40 : 0;
  });
  const original = HTMLElement.prototype.getBoundingClientRect;
  const rect = {
    bottom: 40,
    height: 40,
    left: right - 160,
    right,
    toJSON: () => ({}),
    top: 0,
    width: 160,
    x: right - 160,
    y: 0,
  } as DOMRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.classList.contains("item-context-submenu-panel")) return rect;
    if (this.classList.contains("item-context-submenu")) {
      return {
        bottom: 40,
        height: 40,
        left: right - 166,
        right: right - 6,
        toJSON: () => ({}),
        top: 0,
        width: 160,
        x: right - 166,
        y: 0,
      } as DOMRect;
    }
    return original.call(this);
  });
}

async function openMoveSubmenu(): Promise<HTMLElement> {
  render(<App api={createFakeApi(WORKSPACE_SNAPSHOT)} />);
  await screen.findByText("coat.npk");
  fireEvent.contextMenu(screen.getByRole("button", { name: /coat\.npk/u }), {
    clientX: 100,
    clientY: 100,
  });
  const submenu = (await screen.findByRole("menu")).querySelector(".item-context-submenu");
  expect(submenu).not.toBeNull();
  fireEvent.mouseEnter(submenu as HTMLElement);
  const panel = document.querySelector(".item-context-submenu-panel");
  expect(panel).not.toBeNull();
  return panel as HTMLElement;
}

describe("item context submenu placement", () => {
  it("flips to the left when the submenu would overflow the right edge", async () => {
    // 子面板默认 left: calc(100% + 4px) 向右展开，靠近窗口右缘时必须改为向左。
    stubSubmenuPanelRect(window.innerWidth + 40);

    expect(await openMoveSubmenu()).toHaveAttribute("data-flip", "left");
  });

  it("keeps opening to the right while there is room", async () => {
    stubSubmenuPanelRect(window.innerWidth / 2);

    expect(await openMoveSubmenu()).not.toHaveAttribute("data-flip");
  });
});
