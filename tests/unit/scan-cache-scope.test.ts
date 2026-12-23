import { describe, expect, it } from "vitest";
import { scanCacheScopeAffected } from "../../src/main/library/scan-cache";

describe("scanCacheScopeAffected", () => {
  it("invalidates a category cache only for changes inside that category", () => {
    const scope = { kind: "category" as const, relativePath: "分类A" };
    expect(scanCacheScopeAffected(scope, "分类A\\a.npk")).toBe(true);
    expect(scanCacheScopeAffected(scope, "分类A/子分类/b.npk")).toBe(true);
    expect(scanCacheScopeAffected(scope, "分类B\\b.npk")).toBe(false);
    expect(scanCacheScopeAffected(scope, "分类AB\\b.npk")).toBe(false);
  });

  it("invalidates root, group and unknown-path caches conservatively", () => {
    expect(scanCacheScopeAffected({ kind: "category", relativePath: "" }, "分类A\\a.npk")).toBe(
      true,
    );
    expect(scanCacheScopeAffected({ kind: "group" }, "分类A\\a.npk")).toBe(true);
    expect(scanCacheScopeAffected(undefined, "分类A\\a.npk")).toBe(true);
    expect(scanCacheScopeAffected({ kind: "category", relativePath: "分类A" }, undefined)).toBe(
      true,
    );
  });
});
