import {
  defineModule,
  implementCall,
  implementCreation,
  implementResource,
  implementTool,
  type ResourceRef,
} from "@asterism-app/sdk/runtime";
import { defineAgentCreation } from "@asterism-app/builtin-api/runtime";
import type { WindowControlController } from "../../../desklattice-win-control/src/controller.ts";
import type { Json } from "@asterism-app/sdk/contracts";
import {
  CreateWindowTarget,
  WindowCaptureImpl,
  WindowClickImpl,
  WindowObserveImpl,
  WindowScrollImpl,
  WindowStopImpl,
  WindowTargetResource,
  WindowTargetOwnerCall,
  WindowTargetPicker,
  WindowTargetView,
  WindowTypeImpl,
  windowTargetCard,
} from "./contract.ts";

export const windowTargetCreation = defineAgentCreation({
  id: CreateWindowTarget.id,
  creation: CreateWindowTarget,
  description:
    "Create an unbound WindowTarget canvas resource; the owner must authorize its exact window before any tool can read or interact.",
  guidelines: [
    "Only bind explicitly user-authorized, non-elevated target windows (start with local mock windows).",
    "Consequential controls require explicit user approval; elevated/AppContainer and unknown-integrity windows are refused.",
    "Use window_stop immediately to halt all active input and trigger the native AtomicBool kill switch.",
  ],
});

type Failure = { ok: false; code: string; message: string };
const unavailable: Failure = { ok: false, code: "ERR_WINDOW_UNAVAILABLE", message: "Native desktop host unavailable." };
export default defineModule(plugin => {
  async function request<T>(ref: Pick<ResourceRef,"sessionId"|"id">, action: string, args: Record<string, Json> = {}, signal?: AbortSignal): Promise<T | Failure> {
    const host = plugin.webSurfaces.requestWindowTarget;
    if (!host || signal?.aborted) return unavailable;
    try { return await host({sessionId:ref.sessionId, resourceId:ref.id, action, ...args}, signal) as T | Failure; }
    catch { return unavailable; }
  }
  return {
    calls: [
      implementCall(WindowTargetOwnerCall, async (input, { object, signal }) => {
        const data = object.snapshot()?.data;
        if (!data) return { ok:false, bound:false, stopped:false, message:"WindowTarget not found." };
        const state = WindowTargetResource.stateSchema.parse(data);
        const result = await request<{ok:true;bound?:boolean;stopped?:boolean}>(object.ref, input.action, input.action === "bind" ? { hwnd:state.hwnd, mode:input.mode ?? "observe_only" } : {}, signal);
        return {ok:result.ok,bound:result.ok && (result.bound ?? false),stopped:result.ok && (result.stopped ?? input.action === "stop"),message:result.ok ? "" : result.message};
      }),
      implementCall(WindowTargetPicker, async (_input, {signal}) => {
        const result = await request<{ok:true;windows:{hwnd:string;title:string}[]}>({sessionId:"owner",id:"picker"}, "list", {}, signal);
        return {ok:result.ok,windows:result.ok ? result.windows : [],message:result.ok ? "" : result.message};
      }),
    ],
    resources: [
      implementResource(WindowTargetResource, WindowTargetView, {
        card: windowTargetCard,
        guidelines: [
          "Linked agents can only interact with this explicitly bound HWND according to its linkMode policy.",
          "All click/type/scroll actions revalidate integrity, foreground focus, Global Stop, and post-action state.",
        ],
        template: { current: [] },
        creation: implementCreation(CreateWindowTarget, {
          create(input) {
            return {
              title: input.title ?? `Window ${input.hwnd} (${input.titlePattern})`,
              data: {
                hwnd: input.hwnd,
                titlePattern: input.titlePattern,
                linkMode: "observe_only" as const,
              },
            };
          },
        }),
        project: state => state,
        async inspect(state, object) {
          const result = await request<{ok:true;bound:boolean;stopped:boolean}>(object.ref,"status");
          return {type:WindowTargetResource.kind,titlePattern:state.titlePattern,bound:result.ok && result.bound,stopped:!result.ok || result.stopped,backendMode:result.ok ? "main-process-authority" : "unavailable"};
        },
        attach(_state, object, lifetime) { lifetime.defer(async () => { await request(object.ref, "revoke"); }); },
      }),
    ],
    tools: [
      implementTool(WindowObserveImpl, {
        call: async (state, _target, _args, { object, signal }) => {
          if (signal.aborted) return { kind: "cancelled", message: "Window observe cancelled." };
          const res = await request<Awaited<ReturnType<WindowControlController["observe"]>>>(object.ref,"observe",{},signal);
          if (!res.ok) return { kind: "failed", error: { code: res.code, message: res.message } };
          return {
            kind: "succeeded",
            data: {
              mode: res.mode,
              treeHash: res.treeHash,
              scrollTop: res.scrollTop,
              controlCount: res.controls.length,
              controlsJson: JSON.stringify(res.controls),
            },
          };
        },
        toModel: data =>
          `WindowTarget observe (${data.mode}) | controls=${data.controlCount} | scrollTop=${data.scrollTop} | treeHash=${data.treeHash}\n${data.controlsJson}`,
      }),
      implementTool(WindowCaptureImpl, {
        call: async (state, _target, _args, { object, signal }) => {
          if (signal.aborted) return { kind: "cancelled", message: "Window capture cancelled." };
          const res = await request<Awaited<ReturnType<WindowControlController["capture"]>>>(object.ref,"capture",{},signal);
          if (!res.ok) return { kind: "failed", error: { code: res.code, message: res.message } };
          return {
            kind: "succeeded",
            data: {
              mode: res.mode,
              width: res.width,
              height: res.height,
              sha256: res.sha256,
              format: res.format,
            },
          };
        },
        toModel: data =>
          `WindowTarget capture (${data.mode}) | ${data.width}x${data.height} (${data.format}) | sha256=${data.sha256}`,
      }),
      implementTool(WindowClickImpl, {
        call: async (state, _target, args, { object, signal }) => {
          if (signal.aborted) return { kind: "cancelled", message: "Window click cancelled." };
          const res = await request<Awaited<ReturnType<WindowControlController["click"]>>>(object.ref,"click",{controlId:args.controlId},signal);
          if (!res.ok) return { kind: "failed", error: { code: res.code, message: res.message } };
          return {
            kind: "succeeded",
            data: {
              mode: res.mode,
              argsDigest: res.argsDigest,
              consequential: res.consequential,
              x: res.x,
              y: res.y,
              preFrameSha256: res.preFrameSha256,
              postFrameSha256: res.postFrameSha256,
              verifiedChanged: res.verifiedChanged,
            },
          };
        },
        toModel: data =>
          `WindowTarget click (${data.mode}) at (${data.x},${data.y}) | verifiedChanged=${data.verifiedChanged} | digest=${data.argsDigest}`,
      }),
      implementTool(WindowTypeImpl, {
        call: async (state, _target, args, { object, signal }) => {
          if (signal.aborted) return { kind: "cancelled", message: "Window type cancelled." };
          const res = await request<Awaited<ReturnType<WindowControlController["type"]>>>(object.ref,"type",{controlId:args.controlId,text:args.text},signal);
          if (!res.ok) return { kind: "failed", error: { code: res.code, message: res.message } };
          return {
            kind: "succeeded",
            data: {
              mode: res.mode,
              argsDigest: res.argsDigest,
              charsTyped: res.charsTyped,
              useShiftEnter: res.useShiftEnter,
              verifiedChanged: res.verifiedChanged,
            },
          };
        },
        toModel: data =>
          `WindowTarget type (${data.mode}) | charsTyped=${data.charsTyped} | shiftEnter=${data.useShiftEnter} | verifiedChanged=${data.verifiedChanged}`,
      }),
      implementTool(WindowScrollImpl, {
        call: async (state, _target, args, { object, signal }) => {
          if (signal.aborted) return { kind: "cancelled", message: "Window scroll cancelled." };
          const res = await request<Awaited<ReturnType<WindowControlController["scroll"]>>>(object.ref,"scroll",{steps:args.steps},signal);
          if (!res.ok) return { kind: "failed", error: { code: res.code, message: res.message } };
          return {
            kind: "succeeded",
            data: {
              mode: res.mode,
              argsDigest: res.argsDigest,
              delta: res.delta,
              preFrameSha256: res.preFrameSha256,
              postFrameSha256: res.postFrameSha256,
              verifiedChanged: res.verifiedChanged,
            },
          };
        },
        toModel: data =>
          `WindowTarget scroll (${data.mode}) | delta=${data.delta} | verifiedChanged=${data.verifiedChanged}`,
      }),
      implementTool(WindowStopImpl, {
        call: async (_state, _target, _args, {object}) => {
          const stopped = await request<{ok:true;stoppedAt:number;abortedCount:number}>(object.ref,"stop");
          return stopped.ok ? {kind:"succeeded",data:{stoppedAt:stopped.stoppedAt,abortedCount:stopped.abortedCount}} : {kind:"failed",error:{code:stopped.code,message:stopped.message}};
        },
        toModel: data =>
          `Global Stop activated at ${data.stoppedAt} (aborted=${data.abortedCount}).`,
      }),
    ],
  };
});
