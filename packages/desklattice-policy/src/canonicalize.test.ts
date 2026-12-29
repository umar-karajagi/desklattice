import { describe, expect, it } from "vitest";
import {
  canonicalizeResourceCall,
  ExecutionPolicyEngine,
  redactSecrets,
  SecretVault,
} from "./index.ts";

describe("DeskLattice M1 Canonicalizer & ExecutionPolicyEngine", () => {
  it("normalizes single-encoded JSON object args once and catches hidden consequential intent", () => {
    const res = canonicalizeResourceCall({
      resource_id: "browser-jobs",
      tool: "browser_act",
      args: '{"action":"submit","confirm":true}',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.normalizedFromString).toBe(true);
    expect(res.value.args).toEqual({ action: "submit", confirm: true });
    expect(Object.isFrozen(res.value.args)).toBe(true);

    const policy = new ExecutionPolicyEngine();
    const decision = policy.evaluate({
      toolCallId: "tc-1",
      toolName: res.value.tool,
      resourceId: res.value.resource_id,
      frozenArgs: res.value.args,
      argsDigest: res.argsDigest,
      tier: 2,
      linkMode: "interactive_guarded",
    });
    expect(decision.allowed).toBe(false);
    expect(decision.requiresApproval).toBe(true);

    // Approving exact digest succeeds
    const token = policy.issueApprovalToken("tc-1", res.argsDigest);
    const approved = policy.evaluate({
      toolCallId: "tc-1",
      toolName: res.value.tool,
      resourceId: res.value.resource_id,
      frozenArgs: res.value.args,
      argsDigest: res.argsDigest,
      tier: 4,
      linkMode: "interactive_guarded",
      approvalToken: token,
    });
    expect(approved.allowed).toBe(true);

    const replay = policy.evaluate({toolCallId:"tc-1",toolName:res.value.tool,resourceId:res.value.resource_id,frozenArgs:res.value.args,argsDigest:res.argsDigest,tier:4,linkMode:"interactive_guarded",approvalToken:token});
    expect(replay.allowed).toBe(false);
    expect(replay.reason).toContain("already used");

    // Mutating args after approval invalidates digest and blocks execution
    const tampered = policy.evaluate({
      toolCallId: "tc-1",
      toolName: res.value.tool,
      resourceId: res.value.resource_id,
      frozenArgs: { action: "submit", confirm: true, extra: "injected" },
      argsDigest: "f".repeat(64),
      tier: 4,
      linkMode: "interactive_guarded",
      approvalToken: token,
    });
    expect(tampered.allowed).toBe(false);
    expect(tampered.reason).toContain("mismatch");
  });

  it("rejects double-encoded strings, arrays, and prototype pollution keys", () => {
    const doubleEncoded = canonicalizeResourceCall({
      resource_id: "note-1",
      tool: "read",
      args: JSON.stringify('{"section":"intro"}'),
    });
    expect(doubleEncoded.ok).toBe(false);

    const proto = canonicalizeResourceCall({
      resource_id: "note-1",
      tool: "read",
      args: '{"__proto__":{"admin":true}}',
    });
    expect(proto.ok).toBe(false);
    if (!proto.ok) expect(proto.code).toBe("ERR_TOOL_ARG_FORBIDDEN_KEY");

    const arr = canonicalizeResourceCall({
      resource_id: "note-1",
      tool: "read",
      args: "[1,2,3]",
    });
    expect(arr.ok).toBe(false);
  });

  it("enforces 3-strike circuit breaker and global Stop", () => {
    const policy = new ExecutionPolicyEngine({ maxConsecutiveFailures: 3 });
    expect(policy.recordAutomationFailure().circuitOpen).toBe(false);
    expect(policy.recordAutomationFailure().circuitOpen).toBe(false);
    expect(policy.recordAutomationFailure().circuitOpen).toBe(true);

    const blocked = policy.evaluate({
      toolCallId: "tc-win",
      toolName: "window_click",
      resourceId: "win-1",
      frozenArgs: { controlId: "btn-1" },
      argsDigest: "a".repeat(64),
      tier: 3,
      linkMode: "interactive_guarded",
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toContain("circuit breaker");

    policy.resetCircuitBreaker();
    policy.triggerStop();
    const stopped = policy.evaluate({
      toolCallId: "tc-win-2",
      toolName: "window_observe",
      resourceId: "win-1",
      frozenArgs: {},
      argsDigest: "a".repeat(64),
      tier: 0,
      linkMode: "observe_only",
    });
    expect(stopped.allowed).toBe(false);
    expect(stopped.reason).toContain("Global Stop");
  });

  it("protects secrets via DPAPI adapter and redacts raw tokens", () => {
    const mockDpapi = {
      isEncryptionAvailable: () => true,
      encryptString: (s: string) => Buffer.from(`dpapi:${s}`, "utf8"),
      decryptString: (b: Buffer) => b.toString("utf8").replace(/^dpapi:/, ""),
    };
    const vault = new SecretVault(mockDpapi);
    vault.set("anthropic:api_key", "sk-ant-1234567890abcdef");
    expect(vault.get("anthropic:api_key")).toBe("sk-ant-1234567890abcdef");
    expect(redactSecrets("Using Bearer supersecrettoken123456 and " + "AKIA" + "1234567890ABCDEF")).toBe(
      "Using Bearer [REDACTED:BEARER] and [REDACTED:AWS_KEY]",
    );
  });
});
