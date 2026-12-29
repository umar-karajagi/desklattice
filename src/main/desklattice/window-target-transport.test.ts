import { describe, expect, it } from "vitest";
import { WebSurfaceClient } from "../../../packages/runtime/src/runtime/web-surfaces-client.ts";
import { ExecutionPolicyEngine } from "../../../packages/desklattice-policy/src/index.ts";
import { MockWindowHarnessBackend } from "../../../packages/desklattice-win-control/src/mock-backend.ts";
import { WindowControlController } from "../../../packages/desklattice-win-control/src/controller.ts";
import { WindowTargetAuthority } from "./window-target-authority.ts";

describe("built-in canvas to main authority messages (in-process transport fixture)", () => {
  it("routes the exact resource envelope and rejects other plugin identities", async () => {
    const controller = new WindowControlController(new MockWindowHarnessBackend(), new ExecutionPolicyEngine());
    const authority = new WindowTargetAuthority(controller, async()=>true,()=>({stoppedAt:0,abortedCount:0}),()=>false);
    let client:WebSurfaceClient;
    client=new WebSurfaceClient(raw=>{
      const msg=raw as {kind:string;id:string;pluginId:string;request:unknown};
      if(msg.kind!=="window-target.request"||msg.pluginId!=="asterism.builtin")return;
      void authority.handle(msg.request).then(value=>client.receive({kind:"window-target.response",id:msg.id,value}));
    });
    const scope={sessionId:"a",resourceId:"b"};
    try {
      await expect(client.requestWindowTarget("third-party",{...scope,action:"observe"})).rejects.toThrow("unavailable");
      expect(await client.requestWindowTarget("asterism.builtin",{...scope,action:"bind",hwnd:"0x1001",mode:"observe_only"})).toMatchObject({ok:true});
      expect(await client.requestWindowTarget("asterism.builtin",{...scope,action:"observe"})).toMatchObject({ok:true,controls:expect.any(Array)});
      expect(await client.requestWindowTarget("asterism.builtin",{...scope,sessionId:"wrong",action:"observe"})).toMatchObject({ok:false,code:"ERR_WINDOW_NOT_AUTHORIZED"});
    } finally {client.close();}
  });
  it("aborting a pending call emits a targeted stop message", async()=>{
    const messages:unknown[]=[]; const client=new WebSurfaceClient(value=>messages.push(value)); const abort=new AbortController();
    const pending=client.requestWindowTarget("asterism.builtin",{sessionId:"a",resourceId:"b",action:"observe"},abort.signal);abort.abort();
    await expect(pending).rejects.toThrow("cancelled");
    expect(messages).toHaveLength(2);expect(messages[1]).toMatchObject({kind:"window-target.cancel",id:(messages[0] as {id:string}).id});client.close();
  });
});
