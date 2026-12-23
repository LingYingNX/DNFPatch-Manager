import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAppUpdate } from "../../src/renderer/workspace/useAppUpdate";
import type { DnfApi } from "../../src/shared/ipc-contracts";

afterEach(() => {
  vi.useRealTimers();
});

describe("useAppUpdate startup check", () => {
  it("waits for the first paint window before checking for updates", async () => {
    vi.useFakeTimers();
    const check = vi.fn(async () => ({
      ok: true as const,
      value: {
        currentVersion: "1.3.4",
        latestVersion: "1.3.4",
        updateAvailable: false,
        releaseNotes: [],
      },
    }));
    const client = {
      appInfo: { name: "DNF 补丁管理器", version: "1.3.4", releaseNotes: [] },
      update: {
        check,
        download: vi.fn(),
        install: vi.fn(),
        subscribe: () => () => {},
      },
    } as unknown as DnfApi;

    const { unmount } = renderHook(() => useAppUpdate(client));
    expect(check).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(2_499);
      await Promise.resolve();
    });
    expect(check).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(check).toHaveBeenCalledTimes(1);
    unmount();
  });
});
