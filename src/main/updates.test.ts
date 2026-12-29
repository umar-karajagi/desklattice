import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApplicationUpdates } from "./updates.ts";

const { updater, netFetch } = vi.hoisted(() => ({
  updater: {
    on: vi.fn(), once: vi.fn(), removeListener: vi.fn(),
    setFeedURL: vi.fn(), checkForUpdates: vi.fn(), downloadUpdate: vi.fn(), quitAndInstall: vi.fn(),
  },
  netFetch: vi.fn(),
}));
vi.mock("electron-updater", () => ({ default: { autoUpdater: updater } }));
vi.mock("electron-store", () => ({
  default: class { get() { return false; } set() {} },
}));
vi.mock("electron", () => ({
  app: { getPath: () => "unused", getVersion: () => "0.2.1", isPackaged: true },
  ipcMain: {},
  net: { fetch: netFetch },
}));

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

it("keeps auto-updates hard-disabled and never contacts GitHub or electron-updater in private DeskLattice builds", async () => {
  const updates = new ApplicationUpdates();
  expect(updates.get().status).toBe("idle");
  await updates.check();
  expect(updates.get().status).toBe("idle");
  expect(updater.checkForUpdates).not.toHaveBeenCalled();
  expect(updater.downloadUpdate).not.toHaveBeenCalled();
  expect(netFetch).not.toHaveBeenCalled();

  const quit = vi.fn(async () => true);
  await updates.restart(quit);
  expect(quit).not.toHaveBeenCalled();
  updates.install(vi.fn());
  expect(updater.quitAndInstall).not.toHaveBeenCalled();
});
