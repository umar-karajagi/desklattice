import { createHash } from "node:crypto";
import type { NativeWindowsBackend, UiaControl, WindowDescriptor } from "./controller.ts";

/**
 * TEST-ONLY mock-window harness backend mirroring tests/mock-window-harness/mock-app.html
 * for deterministic CI/sandbox protocol tests (ACC-01..ACC-09).
 * Never used as a fallback by NativeRustWindowsBackend.
 */
export class MockWindowHarnessBackend implements NativeWindowsBackend {
  readonly mode = "mock-window-harness" as const;
  private killSwitch = false;
  private foregroundHwnd = "0x1001";
  private scrollTop = 0;
  private clickEvents: Array<{ x: number; y: number; controlId?: string }> = [];
  private formSubmitted = false;
  private confirmClicks = 0;
  private simulateNoOpClick = false;

  private readonly windows: WindowDescriptor[] = [
    {
      hwnd: "0x1001",
      pid: 4100,
      exePath: "C:\\Program Files\\DeskLattice\\desklattice.exe",
      title: "DeskLattice Mock Acceptance Harness",
      isElevated: false,
      isAppContainer: false,
      integrityVerified: true,
    },
    {
      hwnd: "0x2002",
      pid: 4200,
      exePath: "C:\\Windows\\System32\\notepad.exe",
      title: "Unbound Notepad",
      isElevated: false,
      isAppContainer: false,
      integrityVerified: true,
    },
    {
      hwnd: "0x3003",
      pid: 900,
      exePath: "C:\\Windows\\System32\\Taskmgr.exe",
      title: "Task Manager",
      isElevated: true,
      isAppContainer: false,
      integrityVerified: false,
      refusalCode: "UNCONTROLLABLE_ELEVATED",
    },
    {
      hwnd: "0x4004",
      pid: 950,
      exePath: "",
      title: "Unknown Integrity Window",
      isElevated: false,
      isAppContainer: false,
      integrityVerified: false,
      refusalCode: "ERR_INTEGRITY_UNKNOWN",
    },
  ];

  private controls: UiaControl[] = [
    { id: "btn-highlight", name: "Highlight Card", role: "button", x: 100, y: 100, width: 120, height: 40, enabled: true, value: "clicks:0" },
    { id: "scroll-pane", name: "Scroll Container", role: "pane", x: 100, y: 160, width: 300, height: 200, enabled: true },
    { id: "input-alpha", name: "Input Alpha", role: "edit", x: 100, y: 380, width: 260, height: 32, enabled: true, value: "" },
    { id: "input-beta", name: "Input Beta", role: "edit", x: 100, y: 420, width: 260, height: 32, enabled: true, value: "" },
    { id: "mock-secret", name: "Mock Secret", role: "edit", x: 100, y: 460, width: 260, height: 32, enabled: true, isPassword: true, value: "s3cr3t-value" },
    { id: "btn-mock-submit", name: "Mock Submit", role: "button", x: 100, y: 510, width: 140, height: 36, enabled: true, value: "pending" },
  ];

  setKillSwitch(stopped: boolean): void {
    this.killSwitch = stopped;
  }

  isKillSwitchActive(): boolean {
    return this.killSwitch;
  }

  setSimulateNoOpClick(noOp: boolean): void {
    this.simulateNoOpClick = noOp;
  }

  spawnDecoyFocusWindow(): void {
    this.foregroundHwnd = "0x2002";
  }

  restoreHarnessFocus(): void {
    this.foregroundHwnd = "0x1001";
  }

  getClickEvents() {
    return this.clickEvents;
  }

  wasFormSubmitted(): boolean {
    return this.formSubmitted;
  }

  async listWindows(): Promise<WindowDescriptor[]> {
    return this.windows.map(w => ({ ...w }));
  }

  async activateWindow(hwnd: string, expectedPid: number, expectedExePath: string) {
    const identity = await this.verifyWindowIntegrity(hwnd, expectedPid, expectedExePath);
    if (!identity.ok) return identity;
    if (this.killSwitch) return { ok: false as const, code: "ERR_STOPPED", message: "Global Stop is active." };
    this.foregroundHwnd = hwnd;
    return { ok: true as const };
  }

  async getForegroundWindow(): Promise<WindowDescriptor | null> {
    return this.windows.find(w => w.hwnd === this.foregroundHwnd) ?? null;
  }

  async verifyWindowIntegrity(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    const win = this.windows.find(w => w.hwnd === hwnd);
    if (!win) return { ok: false, code: "ERR_WINDOW_NOT_FOUND", message: `Window ${hwnd} not found.` };
    if (!win.integrityVerified || win.isElevated || win.isAppContainer) {
      return { ok: false, code: win.refusalCode ?? "ERR_INTEGRITY_UNKNOWN", message: "Window integrity check failed." };
    }
    if (win.pid !== expectedPid || win.exePath !== expectedExePath) {
      return { ok: false, code: "ERR_IDENTITY_MISMATCH", message: "Window PID or executable changed." };
    }
    return { ok: true };
  }

  async observeUia(hwnd: string) {
    const snapshotControls = this.controls.map(c => ({ ...c }));
    const treeHash = createHash("sha256")
      .update(JSON.stringify({ hwnd, scrollTop: this.scrollTop, controls: snapshotControls }))
      .digest("hex");
    return { hwnd, controls: snapshotControls, treeHash, scrollTop: this.scrollTop };
  }

  async captureWindow(hwnd: string) {
    const hash = createHash("sha256")
      .update(JSON.stringify({ hwnd, scrollTop: this.scrollTop, controls: this.controls, submitted: this.formSubmitted }))
      .digest("hex");
    return { width: 800, height: 640, sha256: hash, format: "mock-printwindow-hash" };
  }

  async clickAt(_hwnd: string, _pid: number, _exe: string, x: number, y: number, controlId?: string) {
    this.clickEvents.push({ x, y, controlId });
    if (!this.simulateNoOpClick) {
      if (controlId === "btn-highlight") {
        this.confirmClicks += 1;
        const idx = this.controls.findIndex(c => c.id === "btn-highlight");
        if (idx >= 0) this.controls[idx] = { ...this.controls[idx]!, value: `clicks:${this.confirmClicks}` };
      } else if (controlId === "btn-mock-submit") {
        this.formSubmitted = true;
        const idx = this.controls.findIndex(c => c.id === "btn-mock-submit");
        if (idx >= 0) this.controls[idx] = { ...this.controls[idx]!, value: "submitted" };
      }
    }
    return { x, y };
  }

  async scrollWheel(_hwnd: string, _pid: number, _exe: string, steps: number) {
    const appliedDelta = Math.max(-10, Math.min(10, Math.trunc(steps))) * 120;
    this.scrollTop = Math.max(0, this.scrollTop - appliedDelta);
    return { appliedDelta, scrollTop: this.scrollTop };
  }

  async typeChunk(_hwnd: string, _pid: number, _exe: string, controlId: string, chunk: string, useShiftEnter?: boolean) {
    const idx = this.controls.findIndex(c => c.id === controlId);
    if (idx < 0) throw new Error(`Missing control ${controlId}`);
    if (chunk.includes("\n") && !useShiftEnter) {
      this.formSubmitted = true;
    }
    const next = (this.controls[idx]!.value ?? "") + chunk;
    this.controls[idx] = { ...this.controls[idx]!, value: next };
    return { charsTyped: chunk.length, value: next };
  }
}
