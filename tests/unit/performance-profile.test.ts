import { describe, expect, it } from "vitest";
import { shouldReduceEffects } from "../../src/renderer/workspace/performance-profile";

describe("performance profile", () => {
  it("reduces effects on low-core or low-memory machines", () => {
    expect(shouldReduceEffects(4, 8)).toBe(true);
    expect(shouldReduceEffects(8, 4)).toBe(true);
    expect(shouldReduceEffects(4, 4)).toBe(true);
  });

  it("keeps effects on machines with enough resources", () => {
    expect(shouldReduceEffects(8, 8)).toBe(false);
    expect(shouldReduceEffects(undefined, 8)).toBe(false);
    expect(shouldReduceEffects(8, undefined)).toBe(false);
  });
});
