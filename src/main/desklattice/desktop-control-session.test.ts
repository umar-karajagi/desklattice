import { describe, expect, it, vi } from "vitest";
import { ExecutionPolicyEngine } from "../../../packages/desklattice-policy/src/index.ts";
import { MockWindowHarnessBackend, WindowControlController } from "../../../packages/desklattice-win-control/src/index.ts";
import { WindowTargetAuthority } from "./window-target-authority.ts";
import { DesktopControlSession } from "./desktop-control-session.ts";

function fixture(confirm = vi.fn(async () => true), wait = async () => {}) {
  const backend = new MockWindowHarnessBackend();
  const policy = new ExecutionPolicyEngine();
  const controller = new WindowControlController(backend, policy, async request => policy.issueApprovalToken(request.toolCallId, request.argsDigest));
  const host = new WindowTargetAuthority(controller, confirm, () => { backend.setKillSwitch(true); policy.triggerStop(); return { stoppedAt: 1, abortedCount: 0 }; }, () => backend.isKillSwitchActive());
  const desktop = new DesktopControlSession(host, () => [{ id: 1, width: 1920, height: 1080, x: 0, y: 0 }], async () => { await wait(); return { ok: true }; });
  return { desktop, backend, host };
}

describe("first-class owner desktop session", () => {
  it("lists eligible windows and displays without granting access", async () => {
    const { desktop } = fixture();
    const list = await desktop.request({ action: "list" });
    expect(list).toMatchObject({ ok: true, displays: [{ width: 1920, height: 1080 }] });
    expect(list.windows?.map(w => w.hwnd)).toEqual(["0x1001", "0x2002"]);
    expect(await desktop.request({ action: "observe" })).toMatchObject({ ok: false, code: "ERR_WINDOW_NOT_AUTHORIZED" });
    expect(await desktop.request({ action: "observe", hwnd: "0x1001" })).toMatchObject({ ok: false, code: "ERR_DESKTOP_REQUEST" });
    expect(await desktop.request({ action: "bind", hwnd: "0x3003", mode: "observe_only" })).toMatchObject({ ok: false });
  });

  it("uses one exact scoped grant, denies unrelated input and revokes on target switch", async () => {
    const { desktop, host, backend } = fixture();
    expect(await desktop.request({ action: "bind", hwnd: "0x1001", mode: "observe_only" })).toMatchObject({ ok: true, bound: true });
    expect(await desktop.request({ action: "observe" })).toMatchObject({ ok: true, controls: expect.any(Array) });
    expect(await desktop.request({ action: "click", controlId: "btn-highlight" })).toMatchObject({ ok: false, code: "ERR_POLICY_DENIED" });
    expect(await host.handle({ sessionId: "unrelated", resourceId: "r", action: "observe" })).toMatchObject({ ok: false, code: "ERR_WINDOW_NOT_AUTHORIZED" });
    expect(await desktop.request({ action: "bind", hwnd: "0x2002", mode: "interactive_guarded" })).toMatchObject({ ok: true, bound: true });
    expect(await desktop.request({ action: "click", controlId: "btn-highlight" })).toMatchObject({ ok: false, code: "ERR_FOCUS_LOST" });
    expect(backend.getClickEvents()).toHaveLength(0);
    expect(await desktop.request({ action: "revoke" })).toMatchObject({ ok: true, bound: false });
    expect(await desktop.request({ action: "observe" })).toMatchObject({ ok: false, code: "ERR_WINDOW_NOT_AUTHORIZED" });
  });

  it("executes guarded mock actions only in the approved foreground target and strips observed values", async () => {
    const { desktop, backend } = fixture();
    expect(await desktop.request({ action: "bind", hwnd: "0x1001", mode: "interactive_guarded" })).toMatchObject({ ok: true });
    const observed = await desktop.request({ action: "observe" });
    expect(observed.controls?.find(c => c.id === "mock-secret")).toMatchObject({ isPassword: true });
    expect(observed.controls?.every(c => !("value" in c))).toBe(true);
    expect(await desktop.request({ action: "capture" })).toMatchObject({ ok: true, sha256: expect.any(String) });
    expect(await desktop.request({ action: "click", controlId: "btn-highlight" })).toMatchObject({ ok: true, verifiedChanged: true });
    expect(await desktop.request({ action: "type", controlId: "input-alpha", text: "owned fixture" })).toMatchObject({ ok: true, verifiedChanged: true });
    expect(await desktop.request({ action: "scroll", steps: -1 })).toMatchObject({ ok: true, verifiedChanged: true });
    expect(await desktop.request({ action: "type", controlId: "mock-secret", text: "blocked" })).toMatchObject({ ok: false, code: "ERR_PASSWORD_CONTROL_REFUSED" });
    expect(backend.wasFormSubmitted()).toBe(false);
  });

  it("leaves neither old nor new target authorized when the owner denies a switch", async () => {
    const confirm = vi.fn(async () => true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { desktop } = fixture(confirm);
    expect(await desktop.request({ action: "bind", hwnd: "0x1001", mode: "interactive_guarded" })).toMatchObject({ ok: true });
    expect(await desktop.request({ action: "bind", hwnd: "0x2002", mode: "interactive_guarded" })).toMatchObject({ ok: false, code: "ERR_OWNER_DENIED" });
    expect(await desktop.request({ action: "status" })).toMatchObject({ ok: true, bound: false });
    expect(await desktop.request({ action: "observe" })).toMatchObject({ ok: false, code: "ERR_WINDOW_NOT_AUTHORIZED" });
  });

  it("Stop cancels a queued owner action and all grants", async () => {
    let finish!: () => void;
    const { desktop, backend } = fixture(vi.fn(async () => true), () => new Promise<void>(resolve => { finish = resolve; }));
    expect(await desktop.request({ action: "bind", hwnd: "0x1001", mode: "interactive_guarded" })).toMatchObject({ ok: true });
    const action = desktop.request({ action: "click", controlId: "btn-highlight" });
    expect(await desktop.request({ action: "stop" })).toMatchObject({ ok: true, stopped: true });
    finish();
    expect(await action).toMatchObject({ ok: false, code: "ERR_REVOKED" });
    expect(await desktop.request({ action: "status" })).toMatchObject({ ok: true, bound: false, stopped: true });
    expect(backend.getClickEvents()).toHaveLength(0);
  });
});

describe("owner focus transfer shares the global native input lock", () => {
  it("blocks a second resource and revokes the pending target before any input", async () => {
    const backend = new MockWindowHarnessBackend();
    const policy = new ExecutionPolicyEngine();
    const controller = new WindowControlController(backend, policy, async req => policy.issueApprovalToken(req.toolCallId, req.argsDigest));
    const host = new WindowTargetAuthority(controller, async () => true, () => ({ stoppedAt: 0, abortedCount: 0 }), () => false);
    const desktop = new DesktopControlSession(host, () => []);
    const other = { sessionId: "other", resourceId: "other" };
    expect(await desktop.request({ action: "bind", hwnd: "0x1001", mode: "interactive_guarded" })).toMatchObject({ ok: true });
    expect(await host.handle({ ...other, action: "bind", hwnd: "0x2002", mode: "interactive_guarded" })).toMatchObject({ ok: true });
    backend.spawnDecoyFocusWindow();
    let complete!: () => void;
    let entered!: () => void;
    const entry = new Promise<void>(resolve => { entered = resolve; });
    vi.spyOn(backend, "activateWindow").mockImplementation(() => {
      entered();
      return new Promise(resolve => { complete = () => resolve({ ok: true }); });
    });
    const pending = desktop.request({ action: "click", controlId: "btn-highlight" });
    await entry;
    expect(await host.handle({ ...other, action: "click", controlId: "btn-highlight" })).toMatchObject({ ok: false, code: "ERR_WINDOW_BUSY" });
    expect(await desktop.request({ action: "revoke" })).toMatchObject({ ok: true });
    complete();
    expect(await pending).toMatchObject({ ok: false, code: "ERR_WINDOW_NOT_AUTHORIZED" });
    expect(backend.getClickEvents()).toHaveLength(0);
  });
});