import { randomUUID } from "node:crypto";
import { canonicalizeJson, sha256Digest } from "./canonicalize.ts";

export type CapabilityTier =
  | 0 // Observe (read-only metadata/UIA)
  | 1 // Read (local files, DOM snapshot, screenshot)
  | 2 // Local write / low-risk navigation
  | 3 // Desktop act (click/type/scroll on bound window)
  | 4; // Consequential external action (submit, send, delete, merge main, publish)

export type LinkPolicyMode =
  | "observe_only"
  | "read_write_local"
  | "interactive_guarded"
  | "auto_low_risk";

export interface ApprovalToken {
  readonly requestId: string;
  readonly toolCallId: string;
  readonly argsDigest: string;
  readonly approvedAt: number;
  readonly expiresAt: number;
}

export interface PolicyEvaluationRequest {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly resourceId: string;
  readonly frozenArgs: Record<string, unknown>;
  readonly frozenTarget?: Record<string, unknown> | null;
  readonly argsDigest: string;
  readonly tier: CapabilityTier;
  readonly linkMode?: LinkPolicyMode;
  readonly approvalToken?: ApprovalToken | null;
}

export interface PolicyDecision {
  readonly allowed: boolean;
  readonly requiresApproval: boolean;
  readonly reason: string;
  readonly argsDigest: string;
}

export interface AuditRecord {
  readonly id: string;
  readonly timestamp: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly resourceId: string;
  readonly tier: CapabilityTier;
  readonly argsDigest: string;
  readonly decision: "allowed" | "denied" | "requires_approval";
  readonly reason: string;
}

const CONSEQUENTIAL_ACTION_RE = /\b(submit|apply|send|delete|remove|publish|upload|pay|checkout|confirm|push|merge)\b/i;

/**
 * Non-bypassable Execution Policy & Approval Engine sitting above DeskLattice's visibility boundary.
 * Evaluates ONLY canonicalized, deep-frozen arguments bound to a SHA-256 argsDigest.
 */
export class ExecutionPolicyEngine {
  private consecutiveFailures = 0;
  private circuitOpen = false;
  private stopped = false;
  private readonly auditLog: AuditRecord[] = [];
  private readonly issuedApprovals = new Map<string, ApprovalToken>();
  private readonly maxConsecutiveFailures: number;

  constructor(options: { maxConsecutiveFailures?: number } = {}) {
    this.maxConsecutiveFailures = options.maxConsecutiveFailures ?? 3;
  }

  triggerStop(): void {
    this.stopped = true;
    this.issuedApprovals.clear();
  }

  resetStop(): void {
    this.stopped = false;
  }

  isStopped(): boolean {
    return this.stopped;
  }

  recordAutomationFailure(): { circuitOpen: boolean; consecutiveFailures: number } {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
      this.circuitOpen = true;
    }
    return { circuitOpen: this.circuitOpen, consecutiveFailures: this.consecutiveFailures };
  }

  recordAutomationSuccess(): void {
    this.consecutiveFailures = 0;
  }

  isCircuitBreakerTripped(): boolean {
    return this.circuitOpen;
  }

  resetCircuitBreaker(): void {
    this.consecutiveFailures = 0;
    this.circuitOpen = false;
  }

  isCircuitOpen(): boolean {
    return this.circuitOpen;
  }

  /**
   * Detects consequential intent hidden inside normalized args (e.g. `{ action: "submit" }`).
   */
  static isConsequentialPayload(toolName: string, frozenArgs: Record<string, unknown>): boolean {
    if (CONSEQUENTIAL_ACTION_RE.test(toolName)) return true;
    const serialized = canonicalizeJson(frozenArgs);
    return (
      /"(?:action|verb|intent|command|button|label)"\s*:\s*"[^"]*(?:submit|apply|send|delete|publish|upload|pay|confirm|merge)/i.test(serialized) ||
      /"(?:submit|publish|autoPublish|delete)"\s*:\s*true/i.test(serialized)
    );
  }

  issueApprovalToken(toolCallId: string, argsDigest: string, ttlMs = 120_000): ApprovalToken {
    const now = Date.now();
    for (const [id, token] of this.issuedApprovals) if (token.expiresAt < now) this.issuedApprovals.delete(id);
    const token = Object.freeze({
      requestId: randomUUID(),
      toolCallId,
      argsDigest,
      approvedAt: now,
      expiresAt: now + ttlMs,
    });
    this.issuedApprovals.set(token.requestId, token);
    return token;
  }

  evaluate(req: PolicyEvaluationRequest): PolicyDecision {
    // Re-verify digest against frozenArgs so post-canonicalization tampering is impossible
    const recomputed = sha256Digest(canonicalizeJson(req.frozenArgs));
    const envelope = sha256Digest(canonicalizeJson({resource_id:req.resourceId,tool:req.toolName,target:req.frozenTarget ?? null,args:req.frozenArgs}));
    if (this.stopped) {
      return this.record(req, "denied", false, "Global Stop kill-switch is active.");
    }
    if (req.tier >= 3 && this.circuitOpen) {
      return this.record(req, "denied", false, "Automation circuit breaker is open (3 consecutive failures). Reset explicitly.");
    }

    if (req.argsDigest.length !== 64 || (req.argsDigest !== recomputed && req.argsDigest !== envelope)) return this.record(req, "denied", false, "SHA-256 argsDigest mismatch.");
    const linkMode = req.linkMode ?? "observe_only";
    if (linkMode === "observe_only" && req.tier >= 2) {
      return this.record(req, "denied", false, `Link policy is observe_only; tier ${req.tier} action is blocked.`);
    }

    const effectiveTier: CapabilityTier =
      req.tier === 4 || ExecutionPolicyEngine.isConsequentialPayload(req.toolName, req.frozenArgs)
        ? 4
        : req.tier;

    if (effectiveTier >= 4 || (effectiveTier === 3 && linkMode === "interactive_guarded")) {
      const token = req.approvalToken;
      if (!token) {
        return this.record(req, "requires_approval", true, `Tier ${effectiveTier} action requires explicit human approval.`);
      }
      const issued = this.issuedApprovals.get(token.requestId);
      if (!issued || issued !== token) return this.record(req, "denied", true, "Approval was not issued by this authority or was already used.");
      this.issuedApprovals.delete(token.requestId);
      if (Date.now() > token.expiresAt) {
        return this.record(req, "denied", true, "Approval token has expired.");
      }
      if (token.toolCallId !== req.toolCallId) {
        return this.record(req, "denied", true, "Approval token toolCallId mismatch.");
      }
      if (token.argsDigest !== req.argsDigest) {
        return this.record(req, "denied", true, "Approval token argsDigest mismatch (arguments were modified after approval).");
      }
      return this.record(req, "allowed", false, "Approved with verified SHA-256 argsDigest.");
    }

    return this.record(req, "allowed", false, `Allowed under tier ${effectiveTier} (${linkMode}).`);
  }

  getAuditLog(): readonly AuditRecord[] {
    return this.auditLog;
  }

  private record(
    req: PolicyEvaluationRequest,
    decision: AuditRecord["decision"],
    requiresApproval: boolean,
    reason: string,
  ): PolicyDecision {
    this.auditLog.push({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      toolCallId: req.toolCallId,
      toolName: req.toolName,
      resourceId: req.resourceId,
      tier: req.tier,
      argsDigest: req.argsDigest,
      decision,
      reason,
    });
    return {
      allowed: decision === "allowed",
      requiresApproval,
      reason,
      argsDigest: req.argsDigest,
    };
  }
}
