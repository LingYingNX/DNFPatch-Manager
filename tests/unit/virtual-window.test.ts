import { describe, expect, it } from "vitest";
import { computeVirtualWindow } from "../../src/renderer/workspace/virtual-window";

const base = {
  columns: 4,
  gap: 10,
  gridTop: 100,
  itemCount: 1_000,
  rowHeight: 150,
  viewportHeight: 600,
};

describe("virtual window", () => {
  it("renders all small lists", () => {
    expect(computeVirtualWindow({ ...base, itemCount: 80, scrollTop: 0 })).toEqual({
      startIndex: 0,
      endIndex: 80,
      topPadding: 0,
      bottomPadding: 0,
      totalRows: 20,
    });
  });

  it("keeps a bounded window with overscan and padding", () => {
    const window = computeVirtualWindow({ ...base, scrollTop: 100 + 20 * 160 });
    expect(window.totalRows).toBe(250);
    expect(window.startIndex).toBe(56);
    expect(window.endIndex).toBe(120);
    expect(window.topPadding).toBe(2_240);
    expect(window.bottomPadding).toBe(35_190);
    expect(window.endIndex - window.startIndex).toBeLessThan(base.itemCount);
  });

  it("clamps to the end of the list", () => {
    const window = computeVirtualWindow({ ...base, scrollTop: 100 + 249 * 160 });
    expect(window.startIndex).toBe(972);
    expect(window.endIndex).toBe(1_000);
    expect(window.bottomPadding).toBe(0);
  });
});
