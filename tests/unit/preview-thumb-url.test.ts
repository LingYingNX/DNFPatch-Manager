import { describe, expect, it } from "vitest";
import { previewThumbUrl } from "../../src/shared/preview-thumb-url";

describe("previewThumbUrl", () => {
  it("adds the thumbnail flag to library and managed preview URLs", () => {
    expect(previewThumbUrl("dnf-library://library/Armor%5CA.png?v=12")).toBe(
      "dnf-library://library/Armor%5CA.png?v=12&thumb=1",
    );
    expect(previewThumbUrl("dnf-asset://preview/asset.png")).toBe(
      "dnf-asset://preview/asset.png?thumb=1",
    );
  });

  it("keeps empty, already-thumbnailed, and unrelated URLs unchanged", () => {
    expect(previewThumbUrl(null)).toBeNull();
    expect(previewThumbUrl("dnf-library://library/A.png?thumb=1")).toBe(
      "dnf-library://library/A.png?thumb=1",
    );
    expect(previewThumbUrl("https://example.test/a.png")).toBe("https://example.test/a.png");
  });
});
