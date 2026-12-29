import { beforeAll, describe, expect, it, vi } from "vitest";
import { desktopControlChannel, type DesktopControlBridge } from "../shared/desklattice-desktop.ts";
import type { DesktopBridge } from "@asterism-app/runtime/shared/contracts.ts";
import { connectionRequestChannel } from "@asterism-app/runtime/shared/connection.ts";

const electron = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(), on: vi.fn(), removeListener: vi.fn(), send: vi.fn(), postMessage: vi.fn(),
  setSharedTextureReceiver: vi.fn(), invoke: vi.fn(),
}));
vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: { on: electron.on, removeListener: electron.removeListener, send: electron.send, invoke: electron.invoke },
  sharedTexture: { setSharedTextureReceiver: electron.setSharedTextureReceiver },
  webUtils: {},
}));
let bridge: DesktopBridge;
let ownerDesktop: DesktopControlBridge;
beforeAll(async () => {
  vi.stubGlobal("window", { postMessage: electron.postMessage });
  await import("./index.ts");
  bridge = electron.exposeInMainWorld.mock.calls[0]![1] as DesktopBridge;
  ownerDesktop = electron.exposeInMainWorld.mock.calls.find(([key]) => key === "desklatticeDesktop")?.[1] as DesktopControlBridge;
});

// Direct connection handoff contract: repeated page requests cannot recreate main-process connections and end in-flight calls/subscriptions.
describe("Task process direct connection handoff", () => {
  it("sends only one connection request for repeated requests from the same page", () => {
    bridge.connectRuntime();
    bridge.connectRuntime();
    expect(electron.send).toHaveBeenCalledExactlyOnceWith(connectionRequestChannel);
  });
});

describe("owner desktop preload bridge", () => {
  it("exposes one strict local request channel, rejects arbitrary scope and strips control values", async () => {
    const api = ownerDesktop;
    expect(api).toBeDefined();
    electron.invoke.mockResolvedValueOnce({ ok: true, controls: [{ id: "owned-control", name: "Fixture", role: "edit", enabled: true, value: "private" }] });
    expect(await api.request({ action: "observe" })).toEqual({ ok: true, controls: [{ id: "owned-control", name: "Fixture", role: "edit", enabled: true }] });
    expect(electron.invoke).toHaveBeenCalledWith(desktopControlChannel, { action: "observe" });
    const calls = electron.invoke.mock.calls.length;
    await expect(api.request({ action: "observe", hwnd: "0x1001" } as never)).rejects.toThrow();
    expect(electron.invoke.mock.calls).toHaveLength(calls);
  });
});