import { describe, expect, it, vi } from "vitest";
import { ExecutionPolicyEngine } from "../../../packages/desklattice-policy/src/index.ts";
import { MockWindowHarnessBackend } from "../../../packages/desklattice-win-control/src/mock-backend.ts";
import { WindowControlController } from "../../../packages/desklattice-win-control/src/controller.ts";
import { WindowTargetAuthority } from "./window-target-authority.ts";
const a = { sessionId:"s1", resourceId:"r1" };
const b = { sessionId:"s2", resourceId:"r1" };

describe("owner-bound WindowTarget authority (mock only)", () => {
  it("does not use raw HWND for actions, rejects unbound and cross-session requests", async () => {
    const ctrl = new WindowControlController(new MockWindowHarnessBackend(), new ExecutionPolicyEngine());
    const host = new WindowTargetAuthority(ctrl, async () => true, () => ({stoppedAt:0,abortedCount:0}), () => false);
    expect(await host.handle({...a,action:"observe",hwnd:"0x1001"})).toMatchObject({ok:false,code:"ERR_WINDOW_REQUEST"});
    expect(await host.handle({...a,action:"observe"})).toMatchObject({ok:false,code:"ERR_WINDOW_NOT_AUTHORIZED"});
    expect(await host.handle({...a,action:"bind",hwnd:"0x1001",mode:"observe_only"})).toMatchObject({ok:true,bound:true});
    expect(await host.handle({...b,action:"observe"})).toMatchObject({ok:false,code:"ERR_WINDOW_NOT_AUTHORIZED"});
    expect(await host.handle({...b,action:"bind",hwnd:"0x1001",mode:"interactive_guarded"})).toMatchObject({ok:false,code:"ERR_WINDOW_ALREADY_BOUND"});
    expect(await host.handle({...a,action:"observe"})).toMatchObject({ok:true});
    expect(await host.handle({...a,action:"click",controlId:"btn-highlight"})).toMatchObject({ok:false,code:"ERR_POLICY_DENIED"});
    await host.handle({...a,action:"revoke"});
    expect(await host.handle({...a,action:"observe"})).toMatchObject({ok:false,code:"ERR_WINDOW_NOT_AUTHORIZED"});
  });
  it("denied or stopped owner confirmation cannot grant a window", async () => {
    const ctrl = new WindowControlController(new MockWindowHarnessBackend(), new ExecutionPolicyEngine());
    const deny = vi.fn(async () => false);
    const host = new WindowTargetAuthority(ctrl, deny, () => ({stoppedAt:0,abortedCount:0}), () => false);
    expect(await host.handle({...a,action:"bind",hwnd:"0x1001",mode:"interactive_guarded"})).toMatchObject({ok:false,code:"ERR_OWNER_DENIED"});
    expect(deny).toHaveBeenCalledOnce();
    expect(await host.handle({...a,action:"status"})).toMatchObject({ok:true,bound:false});
    let second: WindowTargetAuthority;
    second = new WindowTargetAuthority(ctrl, async () => { second.revokeAll(); return true; }, () => ({stoppedAt:0,abortedCount:0}), () => false);
    expect(await second.handle({...a,action:"bind",hwnd:"0x1001",mode:"observe_only"})).toMatchObject({ok:false,code:"ERR_REVOKED"});
  });
});
