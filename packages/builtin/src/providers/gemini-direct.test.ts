import { describe, expect, it, vi } from "vitest";
import { languageModelProviderPresets } from "./presets.ts";
import { defineProviderPresets, modelProviderPresetDraft } from "../../../runtime/src/shared/provider-presets.ts";
import { canEditModelProviderField, createModelInput, type ModelProvider } from "../../../runtime/src/shared/configuration.ts";
import { discoverModels } from "../../../runtime/src/configuration/discovery.ts";
import { AiSdkAdapter } from "../../../runtime/src/model/ai-sdk.ts";
import type { ModelInput } from "../../../runtime/src/model/contract.ts";

const endpoint = "https://generativelanguage.googleapis.com/v1beta/openai/";
const key = "synthetic-gemini-test-key";
const preset = languageModelProviderPresets.find(p => p.id === "google-gemini-direct")!;
const draft = modelProviderPresetDraft(preset);
const provider: ModelProvider = { ...draft, enabled: true, apiKey: "" };

describe("Google Gemini Direct provider (official API key)", () => {
  it("registers a usage-billed, fixed official endpoint and auth mode without adding a stored key or changing API-key presets", () => {
    expect(defineProviderPresets(languageModelProviderPresets).filter(p => p.id === preset.id)).toHaveLength(1);
    expect(preset).toMatchObject({name:"Google Gemini Direct",billing:"usage",keyUrl:"https://aistudio.google.com/apikey",
      connection:{protocol:"openai-chat",baseUrl:endpoint,auth:"api_key",compatibility:[]}});
    expect(preset.connection).not.toHaveProperty("oauthProvider");
    expect(preset.connection).not.toHaveProperty("apiKey");
    expect(draft).not.toHaveProperty("apiKey");
    for(const field of ["protocol","baseUrl","auth","oauthProvider","compatibility","usage"] as const)
      expect(canEditModelProviderField(draft,field)).toBe(false);
    expect(modelProviderPresetDraft(preset,[preset.id]).id).toBe(preset.id+"-2");
    expect(languageModelProviderPresets.find(p=>p.id==="chatgpt")).toBeUndefined();
    expect(languageModelProviderPresets.find(p=>p.id==="openai")).toMatchObject({billing:"usage",connection:{auth:"api_key",baseUrl:"https://api.openai.com/v1"}});
  });

  it("discovers model IDs as returned by the official model-list route with explicit credentials and no key in URL or result", async()=>{
    const transport=vi.fn<typeof fetch>(async(url,init)=>{
      expect(new URL(String(url)).origin).toBe("https://generativelanguage.googleapis.com");
      expect(String(url)).not.toContain(key);
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer "+key);
      expect(init).toMatchObject({method:"GET",redirect:"error"});
      if(String(url)!==endpoint+"models")return new Response("",{status:404});
      return Response.json({object:"list",data:[{id:"gemini-4-neon"},{id:"models/gemini-3.1-flash-lite"},{id:"gemini-4-neon"}]});
    });
    const models=await discoverModels({provider,credential:{kind:"api_key",key},signal:new AbortController().signal},transport);
    expect(transport.mock.calls.some(([url])=>String(url)===endpoint+"models")).toBe(true);
    expect(models).toEqual([{modelId:"gemini-4-neon",name:"gemini-4-neon"},{modelId:"models/gemini-3.1-flash-lite",name:"models/gemini-3.1-flash-lite"}]);
    expect(JSON.stringify(models)).not.toContain(key);
    expect(createModelInput(provider.id,models[1]!).modelId).toBe("models/gemini-3.1-flash-lite");
    const failure=await discoverModels({provider,credential:{kind:"api_key",key},signal:new AbortController().signal},
      async()=>new Response(key,{status:401})).catch(error=>error);
    expect(failure).toMatchObject({code:"authentication"});
    expect(String(failure)).not.toContain(key);
  });

  it.each([null,"high"] as const)("sends a synthetic real adapter completion with %s reasoning and only the official bearer route",async thinking=>{
    const id="gemini-4-neon";
    const model=createModelInput(provider.id,{modelId:id,name:"Discovered model"});
    const requests:Record<string,unknown>[]=[];
    const transport=vi.fn<typeof fetch>(async(url,init)=>{
      expect(String(url)).toBe(endpoint+"chat/completions");
      expect(String(url)).not.toContain(key);
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer "+key);
      expect(init).toMatchObject({redirect:"error"});
      const body=JSON.parse(String(init?.body));
      requests.push(body);
      expect(body.model).toBe(id);
      expect(JSON.stringify(body)).not.toContain(key);
      if(thinking===null)expect(body).not.toHaveProperty("reasoning_effort");
      else expect(body.reasoning_effort).toBe("high");
      const frames=[
        {id:"fixture",object:"chat.completion.chunk",model:id,created:0,choices:[{index:0,delta:{role:"assistant",content:"SYNTHETIC_OK"},finish_reason:null}]},
        {id:"fixture",object:"chat.completion.chunk",model:id,created:0,choices:[{index:0,delta:{},finish_reason:"stop"}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}},
      ];
      return new Response(frames.map(frame=>"data: "+JSON.stringify(frame)+"\n\n").join("")+"data: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
    });
    const {apiKey:_discard,...connection}=provider;
    const current:ModelInput={settings:{provider:connection,model,thinking},system:{blocks:[{id:"fixture",text:"Synthetic only"}]},
      messages:[{kind:"input",parts:[{kind:"text",text:"Synthetic check"}]}],tools:[],maxOutputTokens:32};
    const adapter=new AiSdkAdapter(async()=>({kind:"api_key",key}),undefined,transport);
    const events=[];
    for await(const event of adapter.prepare(current).stream(new AbortController().signal))events.push(event);
    expect(requests).toHaveLength(1);
    expect(events.some(event=>event.type==="finish")).toBe(true);
    expect(JSON.stringify(events)).not.toContain(key);
  });
});
