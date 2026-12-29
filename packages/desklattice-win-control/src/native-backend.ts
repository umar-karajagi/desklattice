import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { NativeWindowsBackend, UiaControl, WindowDescriptor } from "./controller.ts";

interface RawNativeAddon {
  setKillSwitch(stopped: boolean): void;
  isKillSwitchActive(): boolean;
  listWindowsJson(): string;
  activateWindowJson(hwnd: string, expectedPid: number, expectedExe: string): string;
  getForegroundWindowJson(): string;
  verifyWindowIntegrityJson(hwnd: string, expectedPid?: number | null, expectedExe?: string | null): string;
  observeWindowUiaJson(hwnd: string, expectedPid?: number | null, expectedExe?: string | null, maxDepth?: number, maxNodes?: number): string;
  captureWindowJson(hwnd: string, expectedPid?: number | null, expectedExe?: string | null): string;
  clickWindowJson(hwnd: string, expectedPid?: number | null, expectedExe?: string | null, x?: number, y?: number, controlId?: string): string;
  scrollWindowJson(hwnd: string, expectedPid?: number | null, expectedExe?: string | null, steps?: number): string;
  typeWindowJson(hwnd: string, expectedPid?: number | null, expectedExe?: string | null, text?: string, controlId?: string): string;
}

function tryLoadNativeAddon(packaged = false): { addon: RawNativeAddon | null; error: string | null } {
  if (process.platform !== "win32") {
    return {
      addon: null,
      error: `ERR_WINDOWS_ONLY: Native Windows control core is unavailable on platform '${process.platform}'.`,
    };
  }
  const req = createRequire(import.meta.url);
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const packagedPath = resourcesPath ? resolve(resourcesPath, "native/desklattice-win-core/desklattice-win-core.win32-x64-msvc.node") : undefined;
  const candidates = (packaged ? [packagedPath] : [
    packagedPath,
    resolve(process.cwd(), "native/desklattice-win-core/desklattice-win-core.win32-x64-msvc.node"),
  ]).filter((p): p is string => typeof p === "string" && p.length > 0);

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const loaded = req(candidate) as RawNativeAddon;
      if (["setKillSwitch","isKillSwitchActive","listWindowsJson","activateWindowJson","getForegroundWindowJson","verifyWindowIntegrityJson","observeWindowUiaJson","captureWindowJson","clickWindowJson","scrollWindowJson","typeWindowJson"].every(name => typeof (loaded as unknown as Record<string,unknown>)?.[name] === "function")) {
        return { addon: loaded, error: null };
      }
    } catch (err) {
      return {
        addon: null,
        error: `ERR_NATIVE_CORE_LOAD_FAILED: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return {
    addon: null,
    error: "ERR_NATIVE_CORE_NOT_BUILT: Compiled desklattice-win-core .node binary not found. Build native/desklattice-win-core on Windows 11 x64.",
  };
}

/**
 * Production Windows 11 N-API backend backed by native/desklattice-win-core.
 * Strictly fails closed when running on non-Windows or when the compiled .node addon is missing.
 */
export class NativeRustWindowsBackend implements NativeWindowsBackend {
  readonly mode = "native-rust-napi" as const;
  private readonly addon: RawNativeAddon | null;
  private readonly loadError: string | null;

  constructor(packaged = false) {
    const res = tryLoadNativeAddon(packaged);
    this.addon = res.addon;
    this.loadError = res.error;
  }

  isAvailable(): boolean {
    return this.addon !== null;
  }

  unavailableReason(): string | null {
    return this.loadError;
  }

  private requireAddon(): RawNativeAddon {
    if (!this.addon) {
      throw new Error(this.loadError ?? "ERR_NATIVE_CORE_UNAVAILABLE");
    }
    return this.addon;
  }

  setKillSwitch(stopped: boolean): void {
    this.addon?.setKillSwitch(stopped);
  }

  isKillSwitchActive(): boolean {
    return this.addon ? this.addon.isKillSwitchActive() : true;
  }

  async listWindows(): Promise<WindowDescriptor[]> {
    const addon = this.requireAddon();
    const raw = JSON.parse(addon.listWindowsJson()) as Array<{
      hwnd: string;
      pid: number;
      exe_path: string;
      title: string;
      is_elevated: boolean;
      is_app_container: boolean;
      controllable: boolean;
      refusal_code?: string | null;
    }>;
    return raw.map(w => ({
      hwnd: w.hwnd,
      pid: w.pid,
      exePath: w.exe_path,
      title: w.title,
      isElevated: w.is_elevated,
      isAppContainer: w.is_app_container,
      integrityVerified: w.controllable && !w.is_elevated && !w.is_app_container,
      refusalCode: w.refusal_code ?? undefined,
    }));
  }

  async activateWindow(hwnd: string, expectedPid: number, expectedExePath: string) {
    try {
      const response = JSON.parse(this.requireAddon().activateWindowJson(hwnd, expectedPid, expectedExePath)) as { ok: boolean; error?: string };
      return response.ok ? { ok: true as const } : { ok: false as const, code: response.error?.split(":")[0] ?? "ERR_FOCUS_ACTIVATION_REFUSED", message: response.error ?? "Windows refused foreground activation." };
    } catch { return { ok: false as const, code: "ERR_WINDOW_UNAVAILABLE", message: "Native foreground activation unavailable." }; }
  }

  async getForegroundWindow(): Promise<WindowDescriptor | null> {
    const addon = this.requireAddon();
    const parsed = JSON.parse(addon.getForegroundWindowJson()) as {
      hwnd: string;
      pid: number;
      exe_path: string;
      title: string;
      is_elevated: boolean;
      is_app_container: boolean;
      controllable: boolean;
      refusal_code?: string | null;
    } | null;
    if (!parsed) return null;
    return {
      hwnd: parsed.hwnd,
      pid: parsed.pid,
      exePath: parsed.exe_path,
      title: parsed.title,
      isElevated: parsed.is_elevated,
      isAppContainer: parsed.is_app_container,
      integrityVerified: parsed.controllable && !parsed.is_elevated && !parsed.is_app_container,
      refusalCode: parsed.refusal_code ?? undefined,
    };
  }

  async verifyWindowIntegrity(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    const addon = this.requireAddon();
    const parsed = JSON.parse(
      addon.verifyWindowIntegrityJson(hwnd, expectedPid, expectedExePath),
    ) as { ok: boolean; error?: string };
    if (!parsed.ok) {
      return {
        ok: false,
        code: parsed.error?.split(":")[0] || "ERR_INTEGRITY_REFUSED",
        message: parsed.error || "Window integrity check failed.",
      };
    }
    return { ok: true };
  }

  async observeUia(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
  ): Promise<{ hwnd: string; controls: UiaControl[]; treeHash: string; scrollTop: number }> {
    const addon = this.requireAddon();
    const parsed = JSON.parse(
      addon.observeWindowUiaJson(hwnd, expectedPid, expectedExePath, 8, 250),
    ) as {
      ok: boolean;
      hwnd: string;
      controls: Array<{
        id: string;
        name: string;
        role: string;
        x: number;
        y: number;
        width: number;
        height: number;
        enabled: boolean;
        is_password: boolean;
        value?: string | null;
      }>;
      tree_hash?: string | null;
      error?: string | null;
    };
    if (!parsed.ok) {
      throw new Error(parsed.error || "ERR_UIA_OBSERVE_FAILED");
    }
    return {
      hwnd: parsed.hwnd,
      controls: parsed.controls.map(c => ({
        id: c.id,
        name: c.name,
        role: c.role,
        x: c.x,
        y: c.y,
        width: c.width,
        height: c.height,
        enabled: c.enabled,
        isPassword: c.is_password,
        value: c.value ?? undefined,
      })),
      treeHash: parsed.tree_hash || "",
      scrollTop: 0,
    };
  }

  async captureWindow(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
  ): Promise<{ width: number; height: number; sha256: string; format: string }> {
    const addon = this.requireAddon();
    const parsed = JSON.parse(
      addon.captureWindowJson(hwnd, expectedPid, expectedExePath),
    ) as {
      ok: boolean;
      width: number;
      height: number;
      sha256?: string | null;
      format: string;
      error?: string | null;
    };
    if (!parsed.ok || !parsed.sha256) {
      throw new Error(parsed.error || "ERR_CAPTURE_FAILED");
    }
    return {
      width: parsed.width,
      height: parsed.height,
      sha256: parsed.sha256,
      format: parsed.format,
    };
  }

  async clickAt(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
    x: number,
    y: number,
    controlId?: string,
  ): Promise<{ x: number; y: number }> {
    const addon = this.requireAddon();
    const parsed = JSON.parse(
      addon.clickWindowJson(hwnd, expectedPid, expectedExePath, x, y, controlId ?? ""),
    ) as { ok: boolean; x?: number; y?: number; error?: string | null };
    if (!parsed.ok) {
      throw new Error(parsed.error || "ERR_CLICK_FAILED");
    }
    return { x: parsed.x ?? x, y: parsed.y ?? y };
  }

  async scrollWheel(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
    steps: number,
  ): Promise<{ appliedDelta: number; scrollTop?: number }> {
    const addon = this.requireAddon();
    const parsed = JSON.parse(
      addon.scrollWindowJson(hwnd, expectedPid, expectedExePath, steps),
    ) as { ok: boolean; scroll_delta?: number; error?: string | null };
    if (!parsed.ok) {
      throw new Error(parsed.error || "ERR_SCROLL_FAILED");
    }
    return { appliedDelta: parsed.scroll_delta ?? 0 };
  }

  async typeChunk(
    hwnd: string,
    expectedPid: number,
    expectedExePath: string,
    controlId: string,
    chunk: string,
  ): Promise<{ charsTyped: number; value?: string }> {
    const addon = this.requireAddon();
    const parsed = JSON.parse(
      addon.typeWindowJson(hwnd, expectedPid, expectedExePath, chunk, controlId),
    ) as { ok: boolean; chars_typed?: number; error?: string | null };
    if (!parsed.ok) {
      throw new Error(parsed.error || "ERR_TYPE_FAILED");
    }
    return { charsTyped: parsed.chars_typed ?? chunk.length };
  }
}
