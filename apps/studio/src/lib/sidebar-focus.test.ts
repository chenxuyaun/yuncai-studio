import { describe, expect, it } from "vitest";
import {
  readSidebarFocusMode,
  resolveSidebarFocusMode,
  SIDEBAR_FOCUS_KEY,
  writeSidebarFocusMode,
} from "./sidebar-focus";

describe("sidebar minimalist focus preference", () => {
  it("defaults clean installs and unset users to minimalist chat-first mode", () => {
    expect(resolveSidebarFocusMode(null)).toBe(true);
    expect(resolveSidebarFocusMode(undefined)).toBe(true);
    expect(resolveSidebarFocusMode("")).toBe(true);
  });

  it("preserves explicit saved user preferences across restarts", () => {
    const map = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };

    expect(readSidebarFocusMode(fakeStorage)).toBe(true);

    writeSidebarFocusMode(false, fakeStorage);
    expect(map.get(SIDEBAR_FOCUS_KEY)).toBe("0");
    expect(readSidebarFocusMode(fakeStorage)).toBe(false);

    writeSidebarFocusMode(true, fakeStorage);
    expect(map.get(SIDEBAR_FOCUS_KEY)).toBe("1");
    expect(readSidebarFocusMode(fakeStorage)).toBe(true);
  });
});
