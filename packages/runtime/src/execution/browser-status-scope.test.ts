import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineData, defineImplementation, defineResource, defineTool, scopedBrowserKind, isBrowserStatusOrigin } from "@asterism-app/sdk/contracts";
import { agentOverridesSchema } from "@asterism-app/builtin-api/contracts";
import { ResourceRegistry } from "../resources/registry.ts";
import { ToolRegistry } from "../tools/registry.ts";
import { implement, toolCaller } from "../tools/testing.ts";
import { AgentCapabilities } from "./capabilities.ts";
import { executeCoreBatch } from "./core.ts";
import { bindExecution } from "../plugins/sdk/execution.ts";
import { BrowserResource } from "../../../builtin/src/browser/contract.ts";

const origin = "https://jobs.example.test";
const browser = { id: "browser-fixture", kind: scopedBrowserKind, title: "PRIVATE user title", data: {} };
const unrelated = { id: "unrelated-fixture", kind: "test/terminal", title: "PRIVATE terminal", data: {} };
const raw = { url: origin + "/apply?token=PRIVATE", title: "PRIVATE title", state: "ready", lastDialog: "PRIVATE dialog", logs: ["PRIVATE network"] };
const call = vi.fn(async () => ({ kind: "succeeded" as const, data: "PRIVATE page" }));
const contract = defineImplementation({
  ...defineData("test/browser-result", z.string().describe("Result")),
  resource: defineResource(scopedBrowserKind, z.strictObject({})),
  tool: defineTool({ id: "test/browser-act", name: "browser_act", description: "Synthetic write.", guidelines: [], argsSchema: z.strictObject({}).describe("No arguments.") }),
  targetSchema: z.null().describe("Browser fixture."), effect: "write", execution: "sequential",
});
function fixture(scope?: readonly string[], allowed = true) {
  let live = { ...raw };
  const inspection = vi.fn(async () => live);
  const resources = new ResourceRegistry([{ kind: scopedBrowserKind,
    project: () => ({ contract: { id: "test/browser-view", version: 1 }, data: {} }), inspect: inspection }]);
  const tools = new ToolRegistry([implement(contract, { call })]);
  const cap = new AgentCapabilities(resources, tools, [browser, unrelated], () => true, toolCaller, true, () => allowed,
    () => [{ resourceId: browser.id, receiverId: unrelated.id }], scope);
  return { cap, inspection, update: (next: Partial<typeof raw>) => { live = { ...live, ...next }; } };
}

describe("private DeskLattice Browser status-only scope", () => {
  it("validates only exact canonical origins, including explicit synthetic loopback", () => {
    expect(BrowserResource.kind).toBe(scopedBrowserKind);
    expect(isBrowserStatusOrigin(origin)).toBe(true);
    expect(isBrowserStatusOrigin("http://127.0.0.1:18421")).toBe(true);
    for (const invalid of ["https://*.example.test", origin + "/", origin + "/path", origin + "?x=1",
      "https://user@jobs.example.test", "http://jobs.example.test", "https://jobs.example.test.",
      "file:///secret", "blob:" + origin + "/test", "https://jobs.example.test#x"])
      expect(isBrowserStatusOrigin(invalid), invalid).toBe(false);
    expect(agentOverridesSchema.safeParse({ browserStatusOrigins: [origin] }).success).toBe(true);
    expect(agentOverridesSchema.safeParse({ browserStatusOrigins: [] }).success).toBe(true);
    expect(agentOverridesSchema.safeParse({ browserStatusOrigins: ["https://*.example.test"] }).success).toBe(false);
  });
  it("only exposes allowlisted origin, bounded status, generic title; no other data or resource", async () => {
    const { cap } = fixture([origin]);
    expect(await cap.list()).toMatchObject([{ resource_id: browser.id, title: "Browser status only",
      state: { mode: "status_only", origin, status: "view_ready" } }]);
    const details = await cap.inspect(browser.id);
    expect(details).toMatchObject({ kind: "succeeded", data: { resource_id: browser.id, state: { mode: "status_only", origin, status: "view_ready" }, links: { incoming: [], outgoing: [] }, tools: [] } });
    expect(JSON.stringify([await cap.list(), details, cap.identity(browser.id), cap.preview(browser.id,"browser_act")])).not.toMatch(/PRIVATE|\/apply|token|dialog|network|unrelated-fixture/);
    expect(await cap.inspect(unrelated.id)).toMatchObject({ kind: "rejected", error: { code: "access_denied" } });
    expect(cap.describe(browser.id)).toEqual([]);
  });
  it("fails closed for disallowed redirect, subdomain, origin suffix, credential URL, blob URL and pending navigation", async () => {
    const { cap, update } = fixture([origin]);
    for (const url of ["https://other.example.test/secret", "https://jobs.example.test.evil.test", "https://user:pw@jobs.example.test",
      "blob:" + origin + "/123", "ftp://jobs.example.test/secret"]) {
      update({ url, state: "ready" });
      const result = await cap.inspect(browser.id);
      expect(result).toMatchObject({ kind: "succeeded", data: { state: { mode: "status_only", status: "blocked_origin" } } });
      expect(JSON.stringify(result)).not.toMatch(/other\.example|evil\.test|user:pw|blob:|ftp:|"origin"/);
    }
    update({ url: origin + "/hidden", state: "navigating" });
    expect(await cap.inspect(browser.id)).toMatchObject({ data: { state: { mode: "status_only", status: "transitioning" } } });
    const { cap: zero } = fixture([]);
    expect(await zero.inspect(browser.id)).toMatchObject({ data: { state: { status: "blocked_origin" } } });
    const { cap: denied } = fixture([origin],false);
    expect(await denied.list()).toEqual([]);
  });
  it("rejects every Browser invocation through actual core dispatcher, including read, eval, navigate and writes", async () => {
    call.mockClear();
    const { cap } = fixture([origin]);
    const names = ["browser_act","browser_navigate","browser_eval","read","see","wait","browser_read"];
    const outcomes: unknown[] = [];
    await executeCoreBatch(names.map((name,index) => ({ callId: String(index), name:"resource_call",
      input: { kind:"structured" as const, value:{resource_id:browser.id,tool:name,target:null,args:{}}} })),
      cap,new AbortController().signal,(_c,result)=>outcomes.push(result));
    expect(outcomes).toHaveLength(names.length);
    for(const outcome of outcomes) expect(outcome).toMatchObject({kind:"rejected",error:{code:"access_denied"}});
    expect(call).not.toHaveBeenCalled();
    expect(fixture().cap.describe(browser.id)).toHaveLength(1);
  });
  it("request-level binding denies top-level create/link/delegate and passes only Browser scope", () => {
    const scoped = fixture([origin]).cap;
    const caps = vi.fn(() => scoped);
    const topLevel = vi.fn((_caller,policy:(name:string)=>boolean,links:readonly {id:string}[])=>{
      expect(links.map(x=>x.id)).toEqual([browser.id]);
      for(const tool of ["resource_create","resource_link","delegate","browser_act","terminal_input"]) expect(policy(tool)).toBe(false);
      return [];
    });
    const { execution } = bindExecution({
      owner:"test",host:{ sessions:{ workbench:()=>({objects:[{...toolCaller.ref,title:"Fixture agent"}]}),
        linked:()=>[browser,unrelated], capabilities:caps }, languageModels:{list:()=>[]} },
      objects:{own:()=>{},checkRef:()=>{}}, checkAvailable:()=>{}, topLevelTools:topLevel,
      events:{},runs:{},
    } as never);
    const declarations=execution.toolDeclarations({access:toolCaller.ref,interactive:true,target:{provider:"test",model:"test",thinking:"off"},
      browserStatusOrigins:[origin]});
    expect(declarations.map(t=>t.name)).not.toContain("resource_create");
    expect(topLevel).toHaveBeenCalledOnce();
    expect(caps.mock.calls[0] as unknown[]).toHaveLength(6);
    expect((caps.mock.calls[0] as unknown[])[5]).toEqual([origin]);
    expect(()=>execution.toolDeclarations({access:toolCaller.ref,interactive:true,target:{provider:"test",model:"test",thinking:"off"},
      browserStatusOrigins:["https://*.example.test"]})).toThrow("Invalid Browser status-only origin scope");
  });
});
