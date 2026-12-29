import { describe, expect, it, vi } from "vitest";
import { ExecutionPolicyEngine } from "../../desklattice-policy/src/index.ts";
import { WindowControlController } from "./controller.ts";
import { MockWindowHarnessBackend } from "./mock-backend.ts";

describe("window grant safety boundaries (mock only)", () => {
  it("revocation during the approval dialog refuses an old binding", async () => {
    const backend = new MockWindowHarnessBackend();
    const policy = new ExecutionPolicyEngine();
    let controller: WindowControlController;
    controller = new WindowControlController(backend, policy, async request => {
      controller.revokeWindow(request.hwnd);
      return policy.issueApprovalToken(request.toolCallId, request.argsDigest);
    });
    await controller.bindWindow("0x1001");
    const spy = vi.spyOn(backend, "clickAt");
    const result = await controller.click({toolCallId:"revoked", hwnd:"0x1001", controlId:"btn-mock-submit", linkMode:"interactive_guarded"});
    expect(result.ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
  it("revocation while observing does not disclose stale window content", async () => {
    const backend = new MockWindowHarnessBackend();
    const controller = new WindowControlController(backend, new ExecutionPolicyEngine());
    await controller.bindWindow("0x1001");
    const observe = backend.observeUia.bind(backend);
    vi.spyOn(backend, "observeUia").mockImplementation(async (...args) => {
      const snapshot = await observe(...args);
      controller.revokeWindow("0x1001");
      return snapshot;
    });
    expect(await controller.observe("0x1001")).toMatchObject({ok:false, code:"ERR_WINDOW_NOT_AUTHORIZED"});
  });
  it("ambiguous UIA control identifiers cannot produce clicks", async () => {
    const backend = new MockWindowHarnessBackend();
    const controller = new WindowControlController(backend, new ExecutionPolicyEngine());
    await controller.bindWindow("0x1001");
    const observe = backend.observeUia.bind(backend);
    vi.spyOn(backend, "observeUia").mockImplementation(async (...args) => {
      const snapshot = await observe(...args);
      return {...snapshot, controls:[...snapshot.controls, ...snapshot.controls.filter(c => c.id === "btn-highlight")]};
    });
    const spy = vi.spyOn(backend, "clickAt");
    expect((await controller.click({toolCallId:"ambiguous", hwnd:"0x1001", controlId:"btn-highlight", linkMode:"auto_low_risk"})).ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("explicit owner foreground activation (mock only)", () => {
  it("requests only the current bound target, never stale or unbound identities", async () => {
    const backend = new MockWindowHarnessBackend();
    const controller = new WindowControlController(backend, new ExecutionPolicyEngine());
    const grant = await controller.bindWindow("0x1001");
    expect(grant.ok).toBe(true);
    if (!grant.ok) throw new Error("fixture bind failed");
    const activate = vi.spyOn(backend, "activateWindow");
    backend.spawnDecoyFocusWindow();
    expect(await controller.waitForForeground("0x2002", grant.binding.bindingId, true, 0)).toMatchObject({ok:false,code:"ERR_WINDOW_NOT_AUTHORIZED"});
    expect(await controller.waitForForeground("0x1001", "stale-grant", true, 0)).toMatchObject({ok:false,code:"ERR_WINDOW_NOT_AUTHORIZED"});
    expect(activate).not.toHaveBeenCalled();
    expect(await controller.waitForForeground("0x1001", grant.binding.bindingId, true, 0)).toMatchObject({ok:true});
    expect(activate).toHaveBeenCalledExactlyOnceWith("0x1001", grant.binding.pid, grant.binding.exePath);
    expect(backend.getClickEvents()).toHaveLength(0);
  });

  it("fails closed when Windows refuses activation and the unrelated window stays foreground", async () => {
    const backend = new MockWindowHarnessBackend();
    const controller = new WindowControlController(backend, new ExecutionPolicyEngine());
    const grant = await controller.bindWindow("0x1001");
    if (!grant.ok) throw new Error("fixture bind failed");
    backend.spawnDecoyFocusWindow();
    vi.spyOn(backend, "activateWindow").mockResolvedValue({ok:false,code:"ERR_FOCUS_ACTIVATION_REFUSED",message:"refused"});
    expect(await controller.waitForForeground("0x1001", grant.binding.bindingId, true, 0)).toMatchObject({ok:false,code:"ERR_FOCUS_LOST"});
    expect(backend.getClickEvents()).toHaveLength(0);
  });

  it("cancels when the owner revokes or Stop changes the binding during the focus request", async () => {
    const backend = new MockWindowHarnessBackend();
    const policy = new ExecutionPolicyEngine();
    const controller = new WindowControlController(backend, policy);
    const grant = await controller.bindWindow("0x1001");
    if (!grant.ok) throw new Error("fixture bind failed");
    backend.spawnDecoyFocusWindow();
    vi.spyOn(backend, "activateWindow").mockImplementationOnce(async () => {
      controller.revokeWindow("0x1001");
      return {ok:true};
    });
    expect(await controller.waitForForeground("0x1001", grant.binding.bindingId, true, 100)).toMatchObject({ok:false,code:"ERR_WINDOW_NOT_AUTHORIZED"});
    const next = await controller.bindWindow("0x1001");
    if (!next.ok) throw new Error("fixture rebind failed");
    vi.spyOn(backend, "activateWindow").mockImplementationOnce(async () => {
      backend.setKillSwitch(true);
      policy.triggerStop();
      return {ok:true};
    });
    expect(await controller.waitForForeground("0x1001", next.binding.bindingId, true, 100)).toMatchObject({ok:false,code:"ERR_STOPPED"});
    expect(backend.getClickEvents()).toHaveLength(0);
  });

  it("waits for owner fallback focus without sending input if activation is refused", async () => {
    const backend = new MockWindowHarnessBackend();
    const controller = new WindowControlController(backend, new ExecutionPolicyEngine());
    const grant = await controller.bindWindow("0x1001");
    if (!grant.ok) throw new Error("fixture bind failed");
    backend.spawnDecoyFocusWindow();
    vi.spyOn(backend, "activateWindow").mockResolvedValue({ok:false,code:"ERR_FOCUS_ACTIVATION_REFUSED",message:"refused"});
    const timer = setTimeout(() => backend.restoreHarnessFocus(), 25);
    try { expect(await controller.waitForForeground("0x1001", grant.binding.bindingId, true, 500)).toMatchObject({ok:true}); }
    finally { clearTimeout(timer); }
    expect(backend.getClickEvents()).toHaveLength(0);
  });
});