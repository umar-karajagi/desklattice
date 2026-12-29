import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineData,defineImplementation,defineResource,defineTool,type ToolOutcome } from "@asterism-app/sdk/contracts";
import { AgentCapabilities } from "./capabilities.ts";
import { executeCoreBatch, previewCoreCall } from "./core.ts";
import { ResourceRegistry } from "../resources/registry.ts";
import { ToolRegistry } from "../tools/registry.ts";
import { implement, toolCaller } from "../tools/testing.ts";

const id="TestLinkedId_001", unknown="TestUnlinkId_001", marker="<value#e41dd589>";
const resource={id,kind:"test/browser",title:"Synthetic browser",data:{}};
const inspection=vi.fn(async()=>({state:"synthetic"}));
const write=vi.fn(async()=>({kind:"succeeded" as const,data:{ok:true}}));
const implementation=implement(defineImplementation({
  ...defineData("test/browser.write-result",z.strictObject({ok:z.boolean()}).describe("Synthetic result")),
  resource:defineResource(resource.kind,z.strictObject({})),
  tool:defineTool({id:"test/browser.write",name:"browser_act",description:"Synthetic browser write",guidelines:[],
    argsSchema:z.strictObject({}).describe("No arguments.")}),
  targetSchema:z.null().describe("Browser fixture."),effect:"write",execution:"sequential",
}),{call:write});
const resources=new ResourceRegistry([{kind:resource.kind,
  project:()=>({contract:{id:"test/browser.view",version:1},data:{}}),inspect:inspection}]);
const fixture=(linked=true,allowed=true)=>new AgentCapabilities(resources,new ToolRegistry([implementation]),linked?[resource]:[],()=>true,toolCaller,true,()=>allowed);
const input=(resource_id:string)=>({kind:"structured" as const,value:{resource_id}});
async function inspect(cap: AgentCapabilities, ids: string[]){
  const outcomes:ToolOutcome[]=[];
  await executeCoreBatch(ids.map((raw,i)=>({callId:String(i),name:"resource_inspect",input:input(raw)})),
    cap,new AbortController().signal,(_c,result)=>outcomes.push(result));
  return outcomes;
}
describe("read-only upstream value marker compatibility",()=>{
  it("inspects exact current ID and the two measured single-marker wire forms",async()=>{
    inspection.mockClear();
    const cap=fixture();
    const results=await inspect(cap,[id,marker+id,marker+"\n"+id,marker+"\r\n"+id]);
    expect(results).toHaveLength(4);
    for(const result of results) expect(result).toMatchObject({kind:"succeeded",data:{resource_id:id,state:{state:"synthetic"}}});
    expect(inspection).toHaveBeenCalledTimes(4);
    expect(previewCoreCall("resource_inspect",input(marker+id),cap)).toMatchObject({resource:{id}});
  });
  it("rejects unknown or absent links, repeated/malformed markers, and extra text without inspecting any backend",async()=>{
    inspection.mockClear();
    const cap=fixture();
    const invalid=[marker+unknown, marker+marker+id, "<value#bad>"+id, "<other#e41dd589>"+id,
      "<value#E41DD589>"+id, marker+" "+id, marker+"\n\n"+id, marker+id+" ", marker+id+"\n", marker+id+"x", marker+id.toLowerCase()];
    const results=await inspect(cap,invalid);
    expect(results).toHaveLength(invalid.length);
    for(const result of results) expect(result).toMatchObject({kind:"rejected",error:{code:"access_denied"}});
    expect(await inspect(fixture(false),[marker+id])).toMatchObject([{kind:"rejected",error:{code:"access_denied"}}]);
    expect(previewCoreCall("resource_inspect",input(marker+unknown),cap)).toEqual({});
    expect(inspection).not.toHaveBeenCalled();
  });
  it("preserves resource type restriction and cannot normalize marked write calls",async()=>{
    write.mockClear();
    const cap=fixture(true,false);
    expect(await inspect(cap,[marker+id])).toMatchObject([{kind:"succeeded",data:{resource_id:id,notice:"This execution cannot call tools on this resource."}}]);
    const outcomes:ToolOutcome[]=[];
    await executeCoreBatch([{callId:"write",name:"resource_call",input:{kind:"structured",value:{resource_id:marker+id,tool:"browser_act",args:{},target:null}}}],
      fixture(),new AbortController().signal,(_c,result)=>outcomes.push(result));
    expect(outcomes).toMatchObject([{kind:"rejected",error:{code:"access_denied"}}]);
    expect(write).not.toHaveBeenCalled();
  });
});
