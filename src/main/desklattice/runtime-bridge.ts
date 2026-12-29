import { app, dialog, ipcMain, screen, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { ExecutionPolicyEngine } from "../../../packages/desklattice-policy/src/index.ts";
import {
  NativeRustWindowsBackend,
  WindowControlController,
  type ApprovalRequest,
} from "../../../packages/desklattice-win-control/src/index.ts";
import { GlobalStopController } from "./global-stop.ts";
import { DesktopControlSession } from "./desktop-control-session.ts";
import { desktopControlChannel } from "../../shared/desklattice-desktop.ts";
import { WindowTargetAuthority } from "./window-target-authority.ts";

export interface DeskLatticeRuntimeBridge {
  readonly policy: ExecutionPolicyEngine;
  readonly nativeBackend: NativeRustWindowsBackend;
  readonly globalStop: GlobalStopController;
  readonly windowController: WindowControlController;
  readonly windowAuthority: WindowTargetAuthority;
  registerIpc(isTrustedFrame: (event: IpcMainInvokeEvent) => boolean, getMainWindow: () => BrowserWindow | null): void;
  shutdown(): void;
}

/**
 * Main-process DeskLattice runtime bridge wiring:
 * - ExecutionPolicyEngine + NativeRustWindowsBackend (strictly fail-closed when binary absent/non-Windows)
 * - GlobalStopController (linked to native AtomicBool kill switch + shutdown hook)
 * - WindowControlController with native Electron dialog approval gate for Tier 4 consequential actions
 * - Trusted-frame IPC channels for Stop, window listing/binding/revocation, 
 */
export function createDeskLatticeRuntimeBridge(getMainWindow: () => BrowserWindow | null): DeskLatticeRuntimeBridge {
  const policy = new ExecutionPolicyEngine();
  const nativeBackend = new NativeRustWindowsBackend(app.isPackaged);
  const globalStop = new GlobalStopController(policy, nativeBackend);

  const approvalHandler = async (req: ApprovalRequest) => {
    const parent = getMainWindow();
    const options: Electron.MessageBoxOptions = {
      type: "warning",
      title: "DeskLattice — Confirm Consequential Action",
      message: `Approve consequential action on "${req.targetTitle}"?`,
      detail: [
        `Action: ${req.toolName}`,
        `Control: ${req.controlName} (${req.controlId})`,
        `Target HWND: ${req.hwnd}`,
        `Canonical SHA-256 Digest: ${req.argsDigest}`,
        "",
        req.reason,
        "After approving, DeskLattice requests focus for this exact authorized window. If Windows refuses, switch to it within 20 seconds.",
      ].join("\n"),
      buttons: ["Deny (Safe Default)", "Approve Once"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const answer =
      parent && !parent.isDestroyed()
        ? await dialog.showMessageBox(parent, options)
        : await dialog.showMessageBox(options);
    if (answer.response !== 1) return null;
    const focus = await windowController.waitForForeground(req.hwnd, req.bindingId);
    if (!focus.ok || globalStop.isStopped()) return null;
    return policy.issueApprovalToken(req.toolCallId, req.argsDigest);
  };

  const windowController = new WindowControlController(nativeBackend, policy, approvalHandler);
  const windowAuthority = new WindowTargetAuthority(windowController, async (scope, target, mode) => {
    const parent = getMainWindow();
    if (!parent || parent.isDestroyed()) return false;
    const choice = await dialog.showMessageBox(parent, {
      type: "warning", title: "DeskLattice — Authorize window access",
      message: `Authorize only this target: ${target.title || "Untitled window"}?`,
      detail: `Executable: ${target.exePath}\nSession: ${scope.sessionId}\nResource: ${scope.resourceId}\nAccess: ${mode === "observe_only" ? "Read only" : "Guarded interaction"}\nNo access to other windows. Revoke or Stop at any time.`,
      buttons: ["Deny", "Authorize this resource"], defaultId: 0, cancelId: 0, noLink: true,
    });
    return choice.response === 1;
  }, () => globalStop.triggerStop("WindowTarget Stop"), () => globalStop.isStopped());

  const desktopControl = new DesktopControlSession(windowAuthority,
    () => screen.getAllDisplays().map(display => ({ id: display.id, ...display.bounds })));

  return {
    policy,
    nativeBackend,
    globalStop,
    windowController,
    windowAuthority,
    registerIpc(isTrustedFrame) {
      const assertTrusted = (event: IpcMainInvokeEvent) => {
        if (!isTrustedFrame(event)) {
          throw new Error("ERR_UNTRUSTED_FRAME: DeskLattice control IPC requires the trusted main renderer frame.");
        }
      };

      ipcMain.handle(desktopControlChannel, (event, request: unknown) => {
        assertTrusted(event);
        return desktopControl.request(request);
      });

      ipcMain.handle("desklattice:status", event => {
        assertTrusted(event);
        return {
          nativeAvailable: nativeBackend.isAvailable(),
          nativeUnavailableReason: nativeBackend.unavailableReason(),
          stopped: globalStop.isStopped(),
          circuitBreakerTripped: policy.isCircuitBreakerTripped(),
        };
      });

      ipcMain.handle("desklattice:stop", (event, reason?: unknown) => {
        assertTrusted(event);
        const msg = typeof reason === "string" && reason.trim() ? reason.trim() : "User activated Global Stop";
        const result = globalStop.triggerStop(msg);
        windowAuthority.revokeAll();
        return result;
      });

      ipcMain.handle("desklattice:reset-stop", event => {
        assertTrusted(event);
        globalStop.reset();
        return { stopped: false };
      });

      ipcMain.handle("desklattice:list-windows", async event => {
        assertTrusted(event);
        if (!nativeBackend.isAvailable()) {
          return { ok: false, code: "ERR_NATIVE_CORE_UNAVAILABLE", message: nativeBackend.unavailableReason() };
        }
        return { ok: true, windows: await windowController.listWindows() };
      });

      ipcMain.handle("desklattice:bind-window", async (event, hwnd: unknown) => {
        assertTrusted(event);
        if (typeof hwnd !== "string") {
          return { ok: false, code: "ERR_INVALID_HWND", message: "Expected string HWND." };
        }
        return { ok: false, code: "ERR_RESOURCE_BINDING_REQUIRED", message: "Use the resource-scoped owner authorization flow." };
      });

      ipcMain.handle("desklattice:revoke-window", (event, hwnd: unknown) => {
        assertTrusted(event);
        if (typeof hwnd === "string") windowController.revokeWindow(hwnd);
        return { ok: true };
      });

    },
    shutdown() {
      globalStop.triggerStop("Application shutdown");
      windowAuthority.revokeAll();
    },
  };
}
