import type { ExecutionPolicyEngine } from "../../../packages/desklattice-policy/src/policy.ts";

export interface NativeKillSwitchBridge {
  setKillSwitch(stopped: boolean): void;
}

/**
 * Coordinates the global Stop kill-switch across:
 *  1. Rust native AtomicBool kill flag (<1ms)
 *  2. Main-process ExecutionPolicyEngine
 *  3. All registered AbortControllers for active agent turns and tool batches
 */
export class GlobalStopController {
  private readonly controllers = new Set<AbortController>();
  private stopped = false;

  constructor(
    private readonly policy: ExecutionPolicyEngine,
    private readonly nativeBridge?: NativeKillSwitchBridge,
  ) {}

  registerAbortController(controller: AbortController): () => void {
    this.controllers.add(controller);
    if (this.stopped && !controller.signal.aborted) {
      controller.abort(new Error("DeskLattice Global Stop is active."));
    }
    return () => this.controllers.delete(controller);
  }

  triggerStop(reason = "User activated Global Stop"): { stoppedAt: number; abortedCount: number } {
    this.stopped = true;
    this.nativeBridge?.setKillSwitch(true);
    this.policy.triggerStop();
    let abortedCount = 0;
    for (const ctrl of this.controllers) {
      if (!ctrl.signal.aborted) {
        ctrl.abort(new Error(reason));
        abortedCount += 1;
      }
    }
    return { stoppedAt: Date.now(), abortedCount };
  }

  reset(): void {
    this.stopped = false;
    this.nativeBridge?.setKillSwitch(false);
    this.policy.resetStop();
  }

  isStopped(): boolean {
    return this.stopped;
  }
}
