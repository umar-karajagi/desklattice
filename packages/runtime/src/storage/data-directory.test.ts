import { describe, expect, it } from "vitest";
import { defaultApplicationDataRoot, resolvePackagedRuntime } from "./data-directory.ts";

describe("data-directory resolution (DeskLattice private build)", () => {
  it("resolves isolated DeskLattice appData paths across macOS, Windows, and Linux without touching upstream DeskLattice", () => {
    expect(defaultApplicationDataRoot(true, "darwin", {}, "/Users/alice")).toBe("/Users/alice/Library/Application Support/DeskLattice");
    expect(defaultApplicationDataRoot(false, "darwin", {}, "/Users/alice")).toBe("/Users/alice/Library/Application Support/DeskLattice-Dev");
    expect(defaultApplicationDataRoot(true, "win32", { APPDATA: "C:\\Users\\alice\\AppData\\Roaming" }, "C:\\Users\\alice"))
      .toContain("DeskLattice");
    expect(defaultApplicationDataRoot(true, "win32", { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" }, "C:\\Users\\alice"))
      .toBe("C:\\Users\\alice\\AppData\\Local\\DeskLattice\\data");
    expect(defaultApplicationDataRoot(true, "linux", { XDG_CONFIG_HOME: "/xdg" }, "/home/alice")).toBe("/xdg/DeskLattice");
    expect(defaultApplicationDataRoot(false, "linux", {}, "/home/alice")).toBe("/home/alice/.config/DeskLattice-Dev");
  });

  it("uses build-time packaged flag with explicit DESKLATTICE_PACKAGED env override", () => {
    expect(resolvePackagedRuntime(false, {})).toBe(false);
    expect(resolvePackagedRuntime(true, {})).toBe(true);
    expect(resolvePackagedRuntime(false, { DESKLATTICE_PACKAGED: "1" })).toBe(true);
    expect(resolvePackagedRuntime(true, { DESKLATTICE_PACKAGED: "0" })).toBe(false);
  });
});
