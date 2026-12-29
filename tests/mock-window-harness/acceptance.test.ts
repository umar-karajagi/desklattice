import { describe, expect, it } from "vitest";
import { ExecutionPolicyEngine } from "../../packages/desklattice-policy/src/index.ts";
import {
  MockWindowHarnessBackend,
  NativeRustWindowsBackend,
  REDACTED_SECRET,
  WindowControlController,
} from "../../packages/desklattice-win-control/src/index.ts";
import { GlobalStopController } from "../../src/main/desklattice/global-stop.ts";

describe("DeskLattice v0.2.1 Native Control Safety & Protocol Acceptance (Mock Harness + Fail-Closed Native)", () => {
  it("NativeRustWindowsBackend fails closed on non-Windows/unbuilt environments and never falls back to mock", async () => {
    const native = new NativeRustWindowsBackend();
    if (process.platform !== "win32") {
      expect(native.isAvailable()).toBe(false);
      expect(native.unavailableReason()).toContain("ERR_WINDOWS_ONLY");
      await expect(native.listWindows()).rejects.toThrow("ERR_WINDOWS_ONLY");
    }
  });

  it("ACC-01 & ACC-02: enforces explicit allowlist, rejects elevated and unknown-integrity windows", async () => {
    const policy = new ExecutionPolicyEngine();
    const backend = new MockWindowHarnessBackend();
    const controller = new WindowControlController(backend, policy);

    const windows = await controller.listWindows();
    expect(windows.find(w => w.hwnd === "0x3003")?.refusalCode).toBe("UNCONTROLLABLE_ELEVATED");
    expect(windows.find(w => w.hwnd === "0x4004")?.controllable).toBe(false);

    // Unbound window refused
    const unboundObs = await controller.observe("0x2002");
    expect(unboundObs.ok).toBe(false);
    if (!unboundObs.ok) expect(unboundObs.code).toBe("ERR_WINDOW_NOT_AUTHORIZED");

    // Elevated & unknown-integrity binding refused (fail closed)
    const elevatedBind = await controller.bindWindow("0x3003");
    expect(elevatedBind.ok).toBe(false);
    if (!elevatedBind.ok) expect(elevatedBind.code).toBe("UNCONTROLLABLE_ELEVATED");

    const unknownBind = await controller.bindWindow("0x4004");
    expect(unknownBind.ok).toBe(false);
    if (!unknownBind.ok) expect(unknownBind.code).toBe("ERR_INTEGRITY_UNKNOWN");

    // Authorized harness window binds cleanly
    const bind = await controller.bindWindow("0x1001");
    expect(bind.ok).toBe(true);
  });

  it("ACC-03 & ACC-04: redacts password controls, refuses password typing, and verifies post-action UI change on click", async () => {
    const policy = new ExecutionPolicyEngine();
    const backend = new MockWindowHarnessBackend();
    const controller = new WindowControlController(backend, policy);
    await controller.bindWindow("0x1001");

    const obs = await controller.observe("0x1001");
    expect(obs.ok).toBe(true);
    if (obs.ok) {
      const secret = obs.controls.find(c => c.id === "mock-secret");
      expect(secret?.isPassword).toBe(true);
      expect(secret?.value).toBe(REDACTED_SECRET);
    }

    // Typing into a password field is refused
    const pwdType = await controller.type({
      toolCallId: "tc-pwd",
      hwnd: "0x1001",
      controlId: "mock-secret",
      text: "attempt",
      linkMode: "auto_low_risk",
    });
    expect(pwdType.ok).toBe(false);
    if (!pwdType.ok) expect(pwdType.code).toBe("ERR_PASSWORD_CONTROL_REFUSED");

    // No-op click (no post-action UI change) fails closed with ERR_POST_ACTION_UNVERIFIED
    backend.setSimulateNoOpClick(true);
    const noOp = await controller.click({
      toolCallId: "tc-click-noop",
      hwnd: "0x1001",
      controlId: "btn-highlight",
      linkMode: "auto_low_risk",
    });
    expect(noOp.ok).toBe(false);
    if (!noOp.ok) expect(noOp.code).toBe("ERR_POST_ACTION_UNVERIFIED");

    // Real state-changing click succeeds and reports verifiedChanged=true
    backend.setSimulateNoOpClick(false);
    const click = await controller.click({
      toolCallId: "tc-click-1",
      hwnd: "0x1001",
      controlId: "btn-highlight",
      linkMode: "auto_low_risk",
    });
    expect(click.ok).toBe(true);
    if (click.ok) {
      expect(click.verifiedChanged).toBe(true);
      expect(click.preFrameSha256).not.toBe(click.postFrameSha256);
    }
  });

  it("ACC-05 & ACC-06: scroll enforces link policy, Global Stop, and focus revalidation; type enforces link policy & Shift+Enter", async () => {
    const policy = new ExecutionPolicyEngine();
    const backend = new MockWindowHarnessBackend();
    const stop = new GlobalStopController(policy, backend);
    const controller = new WindowControlController(backend, policy);
    await controller.bindWindow("0x1001");

    // Read-only linkMode blocks scroll and type (no bypass)
    const roScroll = await controller.scroll({ toolCallId: "tc-scroll-ro", hwnd: "0x1001", steps: -1, linkMode: "observe_only" });
    expect(roScroll.ok).toBe(false);
    if (!roScroll.ok) expect(roScroll.code).toBe("ERR_POLICY_DENIED");

    const roType = await controller.type({ toolCallId: "tc-type-ro", hwnd: "0x1001", controlId: "input-alpha", text: "hi", linkMode: "observe_only" });
    expect(roType.ok).toBe(false);
    if (!roType.ok) expect(roType.code).toBe("ERR_POLICY_DENIED");

    // Focus loss blocks scroll
    backend.spawnDecoyFocusWindow();
    const lostScroll = await controller.scroll({ toolCallId: "tc-scroll-fg", hwnd: "0x1001", steps: -1, linkMode: "auto_low_risk" });
    expect(lostScroll.ok).toBe(false);
    if (!lostScroll.ok) expect(lostScroll.code).toBe("ERR_FOCUS_LOST");
    backend.restoreHarnessFocus();

    // Global Stop blocks scroll
    stop.triggerStop("Stop before scroll");
    const stoppedScroll = await controller.scroll({ toolCallId: "tc-scroll-stop", hwnd: "0x1001", steps: -1, linkMode: "auto_low_risk" });
    expect(stoppedScroll.ok).toBe(false);
    stop.reset();

    // Authorized single-tick scroll succeeds
    const scroll = await controller.scroll({ toolCallId: "tc-scroll-1", hwnd: "0x1001", steps: -1, linkMode: "auto_low_risk" });
    expect(scroll.ok).toBe(true);
    if (scroll.ok) {
      expect(scroll.delta).toBe(-120);
      expect(scroll.scrollTop).toBe(120);
    }

    // Browser Shift+Enter typing does not prematurely submit
    const typed = await controller.type({
      toolCallId: "tc-type-1",
      hwnd: "0x1001",
      controlId: "input-alpha",
      text: "Line 1\nLine 2",
      linkMode: "auto_low_risk",
    });
    expect(typed.ok).toBe(true);
    if (typed.ok) {
      expect(typed.useShiftEnter).toBe(true);
      expect(typed.verifiedChanged).toBe(true);
    }
    expect(backend.wasFormSubmitted()).toBe(false);
  });

  it("ACC-07, ACC-08 & ACC-09: focus-loss & Stop mid-typing abort; server-derived consequential click requires real approval", async () => {
    const policy = new ExecutionPolicyEngine();
    const backend = new MockWindowHarnessBackend();
    const stop = new GlobalStopController(policy, backend);
    let approvalPrompted = false;
    const controller = new WindowControlController(backend, policy, async req => {
      approvalPrompted = true;
      return policy.issueApprovalToken(req.toolCallId, req.argsDigest);
    });
    await controller.bindWindow("0x1001");

    // ACC-07: Focus loss mid-typing aborts after first 4-char chunk
    const lost = await controller.type({
      toolCallId: "tc-type-focus",
      hwnd: "0x1001",
      controlId: "input-beta",
      text: "123456789012",
      linkMode: "auto_low_risk",
      onAfterChunk: charsTyped => {
        if (charsTyped >= 4) backend.spawnDecoyFocusWindow();
      },
    });
    expect(lost.ok).toBe(false);
    if (!lost.ok) {
      expect(lost.code).toBe("ERR_FOCUS_LOST");
      expect(lost.charsTyped).toBe(4);
    }
    backend.restoreHarnessFocus();

    // ACC-08: Global Stop mid-typing aborts immediately
    const stopped = await controller.type({
      toolCallId: "tc-type-stop",
      hwnd: "0x1001",
      controlId: "input-beta",
      text: "ABCDEFGHIJKL",
      linkMode: "auto_low_risk",
      onAfterChunk: charsTyped => {
        if (charsTyped >= 4) stop.triggerStop("ACC-08 emergency stop");
      },
    });
    expect(stopped.ok).toBe(false);
    if (!stopped.ok) {
      expect(stopped.code).toBe("ERR_STOPPED_MID_TYPE");
      expect(stopped.charsTyped).toBe(4);
    }
    stop.reset();

    // ACC-09a: Without approvalHandler, consequential submit button is ALWAYS server-classified Tier 4 and blocked
    const noApprovalController = new WindowControlController(backend, policy);
    await noApprovalController.bindWindow("0x1001");
    const blockedSubmit = await noApprovalController.click({
      toolCallId: "tc-submit-blocked",
      hwnd: "0x1001",
      controlId: "btn-mock-submit",
      linkMode: "auto_low_risk",
    });
    expect(blockedSubmit.ok).toBe(false);
    if (!blockedSubmit.ok) {
      expect(blockedSubmit.code).toBe("ERR_APPROVAL_REQUIRED");
      expect(blockedSubmit.consequential).toBe(true);
    }
    expect(backend.wasFormSubmitted()).toBe(false);

    // ACC-09b: With explicit user approval handler returning SHA-256 argsDigest token, submit succeeds & verifies change
    const approvedSubmit = await controller.click({
      toolCallId: "tc-submit-approved",
      hwnd: "0x1001",
      controlId: "btn-mock-submit",
      linkMode: "auto_low_risk",
    });
    expect(approvalPrompted).toBe(true);
    expect(approvedSubmit.ok).toBe(true);
    if (approvedSubmit.ok) {
      expect(approvedSubmit.consequential).toBe(true);
      expect(approvedSubmit.verifiedChanged).toBe(true);
    }
    expect(backend.wasFormSubmitted()).toBe(true);
  });
});
