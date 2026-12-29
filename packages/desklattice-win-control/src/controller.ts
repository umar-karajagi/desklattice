import { randomUUID } from "node:crypto";
import {
  canonicalizeJson,
  sha256Digest,
  type ApprovalToken,
  type ExecutionPolicyEngine,
  type LinkPolicyMode,
} from "../../desklattice-policy/src/index.ts";

export interface WindowDescriptor {
  readonly hwnd: string;
  readonly pid: number;
  readonly exePath: string;
  readonly title: string;
  readonly isElevated: boolean;
  readonly isAppContainer: boolean;
  readonly integrityVerified: boolean;
  readonly refusalCode?: string;
}

export interface UiaControl {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly enabled: boolean;
  readonly isPassword?: boolean;
  readonly value?: string;
}

export interface WindowBinding {
  readonly bindingId: string;
  readonly hwnd: string;
  readonly pid: number;
  readonly exePath: string;
  readonly titlePattern: string;
  readonly boundAt: string;
  active: boolean;
}

export interface ApprovalRequest {
  readonly toolCallId: string;
  readonly bindingId: string;
  readonly toolName: string;
  readonly hwnd: string;
  readonly targetTitle: string;
  readonly controlId: string;
  readonly controlName: string;
  readonly argsDigest: string;
  readonly reason: string;
}

export type UserApprovalHandler = (request: ApprovalRequest) => Promise<ApprovalToken | null>;

export interface NativeWindowsBackend {
  readonly mode: "native-rust-napi" | "mock-window-harness";
  setKillSwitch(stopped: boolean): void;
  isKillSwitchActive(): boolean;
  listWindows(): Promise<WindowDescriptor[]>;
  getForegroundWindow(): Promise<WindowDescriptor | null>;
  activateWindow(hwnd: string, expectedPid: number, expectedExePath: string): Promise<WindowAccessResult>;
  verifyWindowIntegrity(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }>;
  observeUia(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
  ): Promise<{ hwnd: string; controls: UiaControl[]; treeHash: string; scrollTop: number }>;
  captureWindow(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
  ): Promise<{ width: number; height: number; sha256: string; format: string }>;
  clickAt(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
    x: number,
    y: number,
    controlId?: string,
  ): Promise<{ x: number; y: number }>;
  scrollWheel(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
    steps: number,
  ): Promise<{ appliedDelta: number; scrollTop?: number }>;
  typeChunk(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
    controlId: string,
    chunk: string,
    useShiftEnter?: boolean,
  ): Promise<{ charsTyped: number; value?: string }>;
}

export type WindowAccessResult = { ok: true } | { ok: false; code: string; message: string };

export const REDACTED_SECRET = "[REDACTED_SECRET]";
const TYPE_CHUNK_SIZE = 4;
const WHEEL_DELTA = 120;
const MAX_RECT_DRIFT_PX = 3;

const SECRET_FIELD_PATTERN = /password|passcode|secret|token|cvv|pin/i;
const CONSEQUENTIAL_CONTROL_PATTERN =
  /\b(submit|send|delete|remove|apply|publish|post|buy|pay|checkout|transfer|confirm|authorize|approve|grant|sign\s*in|log\s*in|purchase|reset|wipe|destroy)\b/i;

function isSensitiveControl(ctrl: UiaControl): boolean {
  return ctrl.isPassword === true || SECRET_FIELD_PATTERN.test(`${ctrl.id} ${ctrl.name}`);
}

function redactControl(ctrl: UiaControl): UiaControl {
  return isSensitiveControl(ctrl)
    ? { ...ctrl, isPassword: true, value: REDACTED_SECRET }
    : { ...ctrl };
}

/**
 * Derives consequentiality strictly from the inspected UI control & target window metadata.
 * Callers CANNOT downgrade a consequential control to non-consequential.
 */
export function isControlConsequential(ctrl: UiaControl): boolean {
  if (isSensitiveControl(ctrl)) return true;
  return CONSEQUENTIAL_CONTROL_PATTERN.test(`${ctrl.id} ${ctrl.name}`);
}

function isBrowserExe(exePath: string): boolean {
  const lower = exePath.toLowerCase();
  return (
    lower.endsWith("chrome.exe") ||
    lower.endsWith("msedge.exe") ||
    lower.endsWith("firefox.exe") ||
    lower.endsWith("brave.exe") ||
    lower.endsWith("desklattice.exe") ||
    lower.endsWith("electron.exe")
  );
}

/**
 * Fail-closed scoped DeskLattice WindowControlController:
 * - Explicit HWND + PID + exePath user binding; fails closed on unknown integrity, elevation, or AppContainer
 * - All mutating actions (click, type, scroll) route through Global Stop, ExecutionPolicyEngine (link policy + circuit breaker),
 *   integrity revalidation, and foreground focus revalidation immediately before AND after execution
 * - Consequentiality is derived server-side from inspected control metadata (never trusted from caller)
 * - Click verifies post-action UI/frame state change and fails closed if unverified
 */
export class WindowControlController {
  private readonly bindings = new Map<string, WindowBinding>();

  constructor(
    private readonly backend: NativeWindowsBackend,
    private readonly policy: ExecutionPolicyEngine,
    private readonly approvalHandler?: UserApprovalHandler,
  ) {}

  getBackendMode(): NativeWindowsBackend["mode"] {
    return this.backend.mode;
  }

  async listWindows(): Promise<Array<WindowDescriptor & { controllable: boolean; refusalCode?: string }>> {
    const windows = await this.backend.listWindows();
    return windows.map(w => {
      const controllable = w.integrityVerified && !w.isElevated && !w.isAppContainer && w.exePath.length > 0;
      const refusalCode = controllable
        ? undefined
        : w.refusalCode ?? (w.isElevated || w.isAppContainer ? "UNCONTROLLABLE_ELEVATED" : "ERR_INTEGRITY_UNKNOWN");
      return { ...w, controllable, ...(refusalCode ? { refusalCode } : {}) };
    });
  }

  async bindWindow(hwnd: string): Promise<{ ok: true; binding: WindowBinding } | { ok: false; code: string; message: string }> {
    const windows = await this.backend.listWindows();
    const target = windows.find(w => w.hwnd === hwnd);
    if (!target) {
      return { ok: false as const, code: "ERR_WINDOW_NOT_FOUND", message: `Window ${hwnd} not found.` };
    }
    if (!target.integrityVerified || !target.exePath) {
      return {
        ok: false as const,
        code: target.refusalCode ?? "ERR_INTEGRITY_UNKNOWN",
        message: "Window process integrity or executable identity could not be verified (fail-closed).",
      };
    }
    if (target.isElevated || target.isAppContainer) {
      return {
        ok: false as const,
        code: "UNCONTROLLABLE_ELEVATED",
        message: "Elevated or AppContainer windows cannot be controlled (read-only/refused).",
      };
    }
    const integrity = await this.backend.verifyWindowIntegrity(target.hwnd, target.pid, target.exePath);
    if (!integrity.ok) return integrity;

    const binding: WindowBinding = {
      bindingId: randomUUID(),
      hwnd: target.hwnd,
      pid: target.pid,
      exePath: target.exePath,
      titlePattern: target.title,
      boundAt: new Date().toISOString(),
      active: true,
    };
    this.bindings.set(target.hwnd, binding);
    return { ok: true as const, binding };
  }

  revokeWindow(hwnd: string): void {
    const b = this.bindings.get(hwnd);
    if (b) b.active = false;
  }

  revokeAll(): void {
    for (const b of this.bindings.values()) b.active = false;
  }

  private assertAuthorizedHwnd(hwnd: string): { ok: true; binding: WindowBinding } | { ok: false; code: string; message: string } {
    const binding = this.bindings.get(hwnd);
    if (!binding || !binding.active) {
      return {
        ok: false as const,
        code: "ERR_WINDOW_NOT_AUTHORIZED",
        message: `Window ${hwnd} is not explicitly bound/authorized.`,
      };
    }
    return { ok: true as const, binding };
  }

  private currentBinding(binding: WindowBinding): boolean {
    return binding.active && this.bindings.get(binding.hwnd) === binding;
  }

  private async revalidateBeforeAction(
    binding: WindowBinding,
    requireForeground: boolean,
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    if (!this.currentBinding(binding)) return { ok: false, code: "ERR_WINDOW_NOT_AUTHORIZED", message: "Binding revoked or replaced." };
    if (this.policy.isStopped() || this.backend.isKillSwitchActive()) {
      return { ok: false as const, code: "ERR_STOPPED", message: "Global Stop is active." };
    }
    const integrity = await this.backend.verifyWindowIntegrity(binding.hwnd, binding.pid, binding.exePath);
    if (!integrity.ok) return integrity;

    if (requireForeground) {
      const fg = await this.backend.getForegroundWindow();
      if (
        !fg ||
        fg.hwnd !== binding.hwnd ||
        fg.pid !== binding.pid ||
        fg.exePath.toLowerCase() !== binding.exePath.toLowerCase()
      ) {
        return {
          ok: false as const,
          code: "ERR_FOCUS_LOST",
          message: "Foreground window does not match authorized bound target.",
        };
      }
    }
    if (!this.currentBinding(binding)) return { ok: false, code: "ERR_WINDOW_NOT_AUTHORIZED", message: "Binding revoked or replaced during verification." };
    if (this.policy.isStopped() || this.backend.isKillSwitchActive()) return { ok: false, code: "ERR_STOPPED", message: "Global Stop activated during verification." };
    return { ok: true };
  }

  /** Explicit owner activation request, never a workaround for the native foreground guard. */
  async waitForForeground(hwnd: string, bindingId: string, activateOnce = true, timeoutMs = 20_000): Promise<WindowAccessResult> {
    const auth = this.assertAuthorizedHwnd(hwnd);
    if (!auth.ok) return auth;
    const binding = auth.binding;
    if (binding.bindingId !== bindingId) return { ok: false, code: "ERR_WINDOW_NOT_AUTHORIZED", message: "Binding was replaced." };
    const deadline = Date.now() + Math.max(0, Math.min(timeoutMs, 20_000));
    let valid = await this.revalidateBeforeAction(binding, true);
    if (valid.ok || valid.code !== "ERR_FOCUS_LOST") return valid;
    if (activateOnce) {
      const ready = await this.revalidateBeforeAction(binding, false);
      if (!ready.ok) return ready;
      const activated = await this.backend.activateWindow(binding.hwnd, binding.pid, binding.exePath);
      if (!activated.ok && activated.code !== "ERR_FOCUS_ACTIVATION_REFUSED" && activated.code !== "ERR_FOCUS_LOST") return activated;
    }
    while (true) {
      valid = await this.revalidateBeforeAction(binding, true);
      if (valid.ok || valid.code !== "ERR_FOCUS_LOST") return valid;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return valid;
      await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
    }
  }

  async observe(hwnd: string): Promise<{ ok: true; mode: string; controls: UiaControl[]; treeHash: string; scrollTop: number } | { ok: false; code: string; message: string }> {
    const auth = this.assertAuthorizedHwnd(hwnd);
    if (!auth.ok) return auth;
    const valid = await this.revalidateBeforeAction(auth.binding, false);
    if (!valid.ok) return valid;
    try {
      const snap = await this.backend.observeUia(hwnd, auth.binding.pid, auth.binding.exePath);
      const stillValid = await this.revalidateBeforeAction(auth.binding, false);
      if (!stillValid.ok) return stillValid;
      return {
        ok: true as const,
        mode: this.backend.mode,
        controls: snap.controls.map(redactControl),
        treeHash: snap.treeHash,
        scrollTop: snap.scrollTop,
      };
    } catch (err) {
      return { ok: false as const, code: "ERR_UIA_OBSERVE_FAILED", message: err instanceof Error ? err.message : String(err) };
    }
  }

  async capture(hwnd: string): Promise<{ ok: true; mode: string; width: number; height: number; sha256: string; format: string } | { ok: false; code: string; message: string }> {
    const auth = this.assertAuthorizedHwnd(hwnd);
    if (!auth.ok) return auth;
    const valid = await this.revalidateBeforeAction(auth.binding, false);
    if (!valid.ok) return valid;
    try {
      const img = await this.backend.captureWindow(hwnd, auth.binding.pid, auth.binding.exePath);
      const stillValid = await this.revalidateBeforeAction(auth.binding, false);
      if (!stillValid.ok) return stillValid;
      return { ok: true as const, mode: this.backend.mode, ...img };
    } catch (err) {
      return { ok: false as const, code: "ERR_CAPTURE_FAILED", message: err instanceof Error ? err.message : String(err) };
    }
  }

  async click(params: {
    toolCallId: string;
    hwnd: string;
    controlId: string;
    linkMode?: LinkPolicyMode;
    approvalToken?: ApprovalToken | null;
  }) {
    const auth = this.assertAuthorizedHwnd(params.hwnd);
    if (!auth.ok) return auth;

    const preValid = await this.revalidateBeforeAction(auth.binding, true);
    if (!preValid.ok) return preValid;

    let pre: { hwnd: string; controls: UiaControl[]; treeHash: string; scrollTop: number };
    let preCap: { width: number; height: number; sha256: string; format: string };
    try {
      pre = await this.backend.observeUia(params.hwnd, auth.binding.pid, auth.binding.exePath);
      preCap = await this.backend.captureWindow(params.hwnd, auth.binding.pid, auth.binding.exePath);
    } catch (err) {
      this.policy.recordAutomationFailure();
      return { ok: false as const, code: "ERR_PRE_OBSERVE_FAILED", message: err instanceof Error ? err.message : String(err) };
    }

    const matches = pre.controls.filter(c => c.id === params.controlId);
    const ctrl = matches.length === 1 ? matches[0] : undefined;
    if (!ctrl) {
      this.policy.recordAutomationFailure();
      return { ok: false as const, code: "ERR_TARGET_NOT_FOUND", message: `Control ${params.controlId} not found.` };
    }
    if (!ctrl.enabled) {
      this.policy.recordAutomationFailure();
      return { ok: false as const, code: "ERR_TARGET_DISABLED", message: `Control ${params.controlId} is disabled.` };
    }
    if (isSensitiveControl(ctrl)) {
      return { ok: false as const, code: "ERR_PASSWORD_CONTROL_REFUSED", message: "Clicking secret/password controls is refused." };
    }

    // Server-derived consequentiality: never trusted from caller input
    const consequential = isControlConsequential(ctrl);
    const frozenArgs = Object.freeze({
      hwnd: params.hwnd,
      controlId: params.controlId,
      controlName: ctrl.name,
      ...(consequential ? { action: "consequential_click" } : { action: "click" }),
    });
    const argsDigest = sha256Digest(canonicalizeJson(frozenArgs));
    const toolName = consequential ? "window_click_consequential" : "window_click";

    let token = params.approvalToken ?? null;
    if ((consequential || params.linkMode === "interactive_guarded") && !token && this.approvalHandler) {
      token = await this.approvalHandler({
        toolCallId: params.toolCallId, bindingId: auth.binding.bindingId,
        toolName,
        hwnd: params.hwnd,
        targetTitle: auth.binding.titlePattern,
        controlId: ctrl.id,
        controlName: ctrl.name,
        argsDigest,
        reason: `Click control '${ctrl.name}' (${ctrl.id}) requires explicit user approval.`,
      });
    }

    const decision = this.policy.evaluate({
      toolCallId: params.toolCallId,
      toolName,
      resourceId: params.hwnd,
      frozenArgs,
      argsDigest,
      tier: consequential ? 4 : 3,
      linkMode: params.linkMode ?? "observe_only",
      approvalToken: token,
    });
    if (!decision.allowed) {
      return {
        ok: false as const,
        code: decision.requiresApproval ? "ERR_APPROVAL_REQUIRED" : "ERR_POLICY_DENIED",
        message: decision.reason,
        argsDigest,
        consequential,
      };
    }

    // Immediate pre-click revalidation (focus + drift)
    const immediateValid = await this.revalidateBeforeAction(auth.binding, true);
    if (!immediateValid.ok) return immediateValid;

    const verifyPre = await this.backend.observeUia(params.hwnd, auth.binding.pid, auth.binding.exePath);
    const matching = verifyPre.controls.filter(c => c.id === params.controlId);
    const verifyCtrl = matching.length === 1 ? matching[0] : undefined;
    if (
      !verifyCtrl || !verifyCtrl.enabled || isSensitiveControl(verifyCtrl) ||
      verifyCtrl.role !== ctrl.role || verifyCtrl.name !== ctrl.name ||
      isControlConsequential(verifyCtrl) !== consequential ||
      verifyCtrl.width <= 0 || verifyCtrl.height <= 0 ||
      Math.abs(verifyCtrl.x - ctrl.x) > MAX_RECT_DRIFT_PX ||
      Math.abs(verifyCtrl.y - ctrl.y) > MAX_RECT_DRIFT_PX ||
      Math.abs(verifyCtrl.width - ctrl.width) > MAX_RECT_DRIFT_PX ||
      Math.abs(verifyCtrl.height - ctrl.height) > MAX_RECT_DRIFT_PX
    ) {
      this.policy.recordAutomationFailure();
      return { ok: false as const, code: "ERR_TARGET_DRIFT", message: `Control ${params.controlId} moved before click; aborted.` };
    }

    const finalValid = await this.revalidateBeforeAction(auth.binding, true);
    if (!finalValid.ok) return finalValid;
    const centerX = Math.round(verifyCtrl.x + verifyCtrl.width / 2);
    const centerY = Math.round(verifyCtrl.y + verifyCtrl.height / 2);
    let clickRes: { x: number; y: number };
    try {
      clickRes = await this.backend.clickAt(params.hwnd, auth.binding.pid, auth.binding.exePath, centerX, centerY, verifyCtrl.id);
    } catch (err) {
      this.policy.recordAutomationFailure();
      return { ok: false as const, code: "ERR_CLICK_FAILED", message: err instanceof Error ? err.message : String(err) };
    }

    // Post-action revalidation: a changed frame is evidence only, not proof of a particular outcome.
    const postValid = await this.revalidateBeforeAction(auth.binding, true);
    if (!postValid.ok) return postValid;
    const post = await this.backend.observeUia(params.hwnd, auth.binding.pid, auth.binding.exePath);
    const postCap = await this.backend.captureWindow(params.hwnd, auth.binding.pid, auth.binding.exePath);
    const verifiedChanged =
      post.treeHash !== pre.treeHash ||
      postCap.sha256 !== preCap.sha256 ||
      post.scrollTop !== pre.scrollTop;

    if (!verifiedChanged) {
      this.policy.recordAutomationFailure();
      return {
        ok: false as const,
        code: "ERR_POST_ACTION_UNVERIFIED",
        message: `Click on '${verifyCtrl.id}' produced no verifiable UI or frame state change.`,
        argsDigest,
        consequential,
        x: clickRes.x,
        y: clickRes.y,
        verifiedChanged: false,
      };
    }

    this.policy.recordAutomationSuccess();
    return {
      ok: true as const,
      mode: this.backend.mode,
      argsDigest,
      consequential,
      x: clickRes.x,
      y: clickRes.y,
      preFrameSha256: preCap.sha256,
      postFrameSha256: postCap.sha256,
      verifiedChanged: true,
      retries: 0,
    };
  }

  async scroll(params: {
    toolCallId: string;
    hwnd: string;
    steps: number;
    linkMode?: LinkPolicyMode;
    approvalToken?: ApprovalToken | null;
  }) {
    const auth = this.assertAuthorizedHwnd(params.hwnd);
    if (!auth.ok) return auth;

    const clampedSteps = Math.max(-10, Math.min(10, Math.trunc(params.steps)));
    const frozenArgs = Object.freeze({ hwnd: params.hwnd, steps: clampedSteps });
    const argsDigest = sha256Digest(canonicalizeJson(frozenArgs));
    let token = params.approvalToken ?? null;
    if (params.linkMode === "interactive_guarded" && !token && this.approvalHandler) token = await this.approvalHandler({toolCallId:params.toolCallId,bindingId:auth.binding.bindingId,toolName:"window_scroll",hwnd:params.hwnd,targetTitle:auth.binding.titlePattern,controlId:"scroll",controlName:"Pointer-scoped scroll",argsDigest,reason:`Scroll ${clampedSteps} ticks in the bound target.`});
    const decision = this.policy.evaluate({
      toolCallId: params.toolCallId,
      toolName: "window_scroll",
      resourceId: params.hwnd,
      frozenArgs,
      argsDigest,
      tier: 3,
      linkMode: params.linkMode ?? "observe_only",
      approvalToken: token,
    });
    if (!decision.allowed) {
      return {
        ok: false as const,
        code: decision.requiresApproval ? "ERR_APPROVAL_REQUIRED" : "ERR_POLICY_DENIED",
        message: decision.reason,
        argsDigest,
      };
    }

    const preValid = await this.revalidateBeforeAction(auth.binding, true);
    if (!preValid.ok) return preValid;

    const preCap = await this.backend.captureWindow(params.hwnd, auth.binding.pid, auth.binding.exePath);
    const finalValid = await this.revalidateBeforeAction(auth.binding, true);
    if (!finalValid.ok) return finalValid;
    let res: { appliedDelta: number; scrollTop?: number };
    try {
      res = await this.backend.scrollWheel(params.hwnd, auth.binding.pid, auth.binding.exePath, clampedSteps);
    } catch (err) {
      this.policy.recordAutomationFailure();
      return { ok: false as const, code: "ERR_SCROLL_FAILED", message: err instanceof Error ? err.message : String(err) };
    }

    const postValid = await this.revalidateBeforeAction(auth.binding, true);
    if (!postValid.ok) return postValid;

    const postCap = await this.backend.captureWindow(params.hwnd, auth.binding.pid, auth.binding.exePath);
    this.policy.recordAutomationSuccess();
    return {
      ok: true as const,
      mode: this.backend.mode,
      argsDigest,
      delta: res.appliedDelta || clampedSteps * WHEEL_DELTA,
      scrollTop: res.scrollTop,
      preFrameSha256: preCap.sha256,
      postFrameSha256: postCap.sha256,
      verifiedChanged: postCap.sha256 !== preCap.sha256,
    };
  }

  async type(params: {
    toolCallId: string;
    hwnd: string;
    controlId: string;
    text: string;
    linkMode?: LinkPolicyMode;
    approvalToken?: ApprovalToken | null;
    onAfterChunk?: (charsTyped: number) => void;
  }) {
    const auth = this.assertAuthorizedHwnd(params.hwnd);
    if (!auth.ok) return auth;

    const preValid = await this.revalidateBeforeAction(auth.binding, true);
    if (!preValid.ok) return preValid;
    if (this.backend.mode === "native-rust-napi" && /[\u0000-\u001f\u007f]/.test(params.text)) return { ok:false as const, code:"ERR_CONTROL_CHAR_REFUSED", message:"Native typing accepts text only; control characters are refused before any input." };

    // Inspect target control first: refuse password/secret fields before policy or typing
    const pre = await this.backend.observeUia(params.hwnd, auth.binding.pid, auth.binding.exePath);
    const matches = pre.controls.filter(c => c.id === params.controlId);
    const ctrl = matches.length === 1 ? matches[0] : undefined;
    if (!ctrl) {
      this.policy.recordAutomationFailure();
      return { ok: false as const, code: "ERR_TARGET_NOT_FOUND", message: `Control ${params.controlId} not found.` };
    }
    if (!ctrl.enabled) {
      this.policy.recordAutomationFailure();
      return { ok: false as const, code: "ERR_TARGET_DISABLED", message: `Control ${params.controlId} is disabled.` };
    }
    if (isSensitiveControl(ctrl)) {
      return { ok: false as const, code: "ERR_PASSWORD_CONTROL_REFUSED", message: "Typing into password/secret controls is refused." };
    }
    if (this.backend.mode === "native-rust-napi" && (ctrl.role !== "edit" || typeof ctrl.value !== "string")) return {ok:false as const,code:"ERR_TYPE_CONTROL_UNVERIFIED",message:"An editable control with observable exact text is required."};

    const frozenArgs = Object.freeze({
      hwnd: params.hwnd,
      controlId: params.controlId,
      textLength: params.text.length,
      textDigest: sha256Digest(params.text),
    });
    const argsDigest = sha256Digest(canonicalizeJson(frozenArgs));
    let token = params.approvalToken ?? null;
    if (params.linkMode === "interactive_guarded" && !token && this.approvalHandler) token = await this.approvalHandler({toolCallId:params.toolCallId,bindingId:auth.binding.bindingId,toolName:"window_type",hwnd:params.hwnd,targetTitle:auth.binding.titlePattern,controlId:ctrl.id,controlName:ctrl.name,argsDigest,reason:`Type this exact text into the focused edit control:\n${params.text}`});
    const decision = this.policy.evaluate({
      toolCallId: params.toolCallId,
      toolName: "window_type",
      resourceId: params.hwnd,
      frozenArgs,
      argsDigest,
      tier: 3,
      linkMode: params.linkMode ?? "observe_only",
      approvalToken: token,
    });
    if (!decision.allowed) {
      return {
        ok: false as const,
        code: decision.requiresApproval ? "ERR_APPROVAL_REQUIRED" : "ERR_POLICY_DENIED",
        message: decision.reason,
        argsDigest,
      };
    }

    const useShiftEnter = isBrowserExe(auth.binding.exePath);
    const chars = [...params.text];
    let typed = 0;
    let lastValue = "";

    for (let i = 0; i < chars.length; i += TYPE_CHUNK_SIZE) {
      if (this.policy.isStopped() || this.backend.isKillSwitchActive()) {
        return {
          ok: false as const,
          code: "ERR_STOPPED_MID_TYPE",
          message: "Global Stop triggered mid-typing.",
          charsTyped: typed,
          value: lastValue,
        };
      }
      const chunkValid = await this.revalidateBeforeAction(auth.binding, true);
      if (!chunkValid.ok) {
        return {
          ok: false as const,
          code: chunkValid.code,
          message: chunkValid.message,
          charsTyped: typed,
          value: lastValue,
        };
      }
      const chunk = chars.slice(i, i + TYPE_CHUNK_SIZE).join("");
      const res = await this.backend.typeChunk(
        params.hwnd,
        auth.binding.pid,
        auth.binding.exePath,
        params.controlId,
        chunk,
        useShiftEnter,
      );
      if (res.charsTyped !== [...chunk].length && res.charsTyped !== chunk.length) return {ok:false as const,code:"ERR_PARTIAL_TYPE",message:"Native input count did not match requested chunk; no retry."};
      lastValue = res.value ?? lastValue + chunk;
      typed += chunk.length;
      params.onAfterChunk?.(typed);
    }

    const post = await this.backend.observeUia(params.hwnd, auth.binding.pid, auth.binding.exePath);
    const postControl = post.controls.filter(control => control.id === params.controlId);
    const priorValue = ctrl.value;
    const verifiedChanged = chars.length === 0 || (postControl.length === 1 && typeof priorValue === "string" && postControl[0].value === priorValue + params.text);
    if (!verifiedChanged) { this.policy.recordAutomationFailure(); return {ok:false as const,code:"ERR_TYPE_OUTCOME_UNVERIFIED",message:"Exact target text outcome could not be verified; no automatic retry."}; }
    this.policy.recordAutomationSuccess();
    return {
      ok: true as const,
      mode: this.backend.mode,
      argsDigest,
      charsTyped: typed,
      useShiftEnter,
      value: lastValue,
      verifiedChanged,
    };
  }
}
