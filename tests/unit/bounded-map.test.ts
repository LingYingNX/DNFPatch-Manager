import { describe, expect, it } from "vitest";
import { mapWithConcurrency } from "../../src/core/concurrency/bounded-map";

describe("mapWithConcurrency", () => {
  it("preserves input order while limiting active workers", async () => {
    let active = 0;
    let peak = 0;
    const results = await mapWithConcurrency([30, 10, 20, 5, 15], 2, async (value) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, value));
      active -= 1;
      return value * 2;
    });

    expect(results).toEqual([60, 20, 40, 10, 30]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("waits for all tasks and throws the first error in input order", async () => {
    const completed: number[] = [];
    await expect(
      mapWithConcurrency([0, 1, 2, 3], 2, async (value) => {
        await new Promise((resolve) => setTimeout(resolve, (3 - value) * 5));
        completed.push(value);
        if (value === 1) throw new Error("first by index");
        if (value === 2) throw new Error("later by index");
        return value;
      }),
    ).rejects.toThrow("first by index");
    expect(completed.sort()).toEqual([0, 1, 2, 3]);
  });
});
