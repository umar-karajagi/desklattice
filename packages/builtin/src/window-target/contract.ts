import { z } from "zod";
import {
  defineCall,
  defineCreation,
  defineImplementation,
  defineTool,
} from "@asterism-app/sdk/contracts";
import { builtin } from "@asterism-app/builtin-api/contracts";

export const windowTargetCard = { width: 420, height: 320, minWidth: 320, minHeight: 220 } as const;

export const windowTargetStateSchema = z.strictObject({
  hwnd: z.string().regex(/^0x[0-9a-fA-F]+$/, "HWND must be a 0x-prefixed hex handle."),
  titlePattern: z.string().min(1).max(240),
  linkMode: z.enum(["observe_only", "read_write_local", "interactive_guarded", "auto_low_risk"]).default("observe_only"),
});
export type WindowTargetState = z.infer<typeof windowTargetStateSchema>;

export const WindowTargetResource = builtin.resource("window-target", windowTargetStateSchema);
export const WindowTargetView = builtin.data("window-target.card", windowTargetStateSchema);

export const CreateWindowTarget = defineCreation(WindowTargetResource, {
  id: builtin.name("window-target.create"),
  schema: z.strictObject({
    title: z.string().trim().min(1).max(160).optional().describe("Display title for the authorized WindowTarget card."),
    hwnd: z.string().regex(/^0x[0-9a-fA-F]+$/).describe("0x-prefixed Win32 HWND explicitly authorized by the user."),
    titlePattern: z.string().trim().min(1).max(240).describe("Expected target window title pattern for identity verification."),
    linkMode: z.enum(["observe_only", "read_write_local", "interactive_guarded", "auto_low_risk"]).default("observe_only")
      .describe("Least-privilege link policy mode for this WindowTarget resource."),
  }).describe("Bind an explicitly user-authorized, non-elevated Windows 11 target window to a canvas WindowTarget resource."),
});

export const WindowObserveTool = defineTool({
  id: builtin.name("window.observe"),
  name: "window_observe",
  description: "Observe bounded UI Automation controls on the bound target window with password redaction.",
  guidelines: [],
  argsSchema: z.strictObject({}).describe("No arguments; operates only on the owner-bound WindowTarget resource."),
});

export const WindowCaptureTool = defineTool({
  id: builtin.name("window.capture"),
  name: "window_capture",
  description: "Capture target-window-only screenshot metadata and SHA-256 frame hash.",
  guidelines: [],
  argsSchema: z.strictObject({}).describe("No arguments; operates only on the owner-bound WindowTarget resource."),
});

export const WindowClickTool = defineTool({
  id: builtin.name("window.click"),
  name: "window_click",
  description: "Click a verified UIA control on the bound target window with server-derived consequentiality and post-action verification.",
  guidelines: [],
  argsSchema: z.strictObject({
    controlId: z.string().min(1).max(256).describe("AutomationId or control ID from window_observe."),
  }).describe("Click arguments: exact observed control identity."),
});

export const WindowTypeTool = defineTool({
  id: builtin.name("window.type"),
  name: "window_type",
  description: "Type text into a verified non-password control in 4-character guarded chunks with focus and stop checks.",
  guidelines: [],
  argsSchema: z.strictObject({
    controlId: z.string().min(1).max(256).describe("Target edit control ID from window_observe."),
    text: z.string().max(4000).describe("Text to type into the non-password control."),
  }).describe("Typing arguments: exact control identity and text."),
});

export const WindowScrollTool = defineTool({
  id: builtin.name("window.scroll"),
  name: "window_scroll",
  description: "Scroll the bound target window using calibrated single-tick wheel steps.",
  guidelines: [],
  argsSchema: z.strictObject({
    steps: z.number().int().min(-10).max(10).describe("Signed wheel ticks (-10..10). Negative scrolls down."),
  }).describe("Scroll arguments for the owner-bound target."),
});

export const WindowStopTool = defineTool({
  id: builtin.name("window.stop"),
  name: "window_stop",
  description: "Immediately trigger Global Stop and native AtomicBool kill-switch for this session.",
  guidelines: [],
  argsSchema: z.strictObject({
    reason: z.string().max(240).optional(),
  }).describe("Stop arguments: optional reason."),
});

export const WindowObserveImpl = defineImplementation({
  ...builtin.data("window-target.observe", z.strictObject({
    mode: z.string(),
    treeHash: z.string(),
    scrollTop: z.number(),
    controlCount: z.number(),
    controlsJson: z.string(),
  }).describe("Bounded, redacted UI Automation snapshot of the authorized window.")),
  resource: WindowTargetResource,
  tool: WindowObserveTool,
  targetSchema: z.null().describe("Targets the bound WindowTarget resource."),
  effect: "read",
  execution: "parallel",
});

export const WindowCaptureImpl = defineImplementation({
  ...builtin.data("window-target.capture", z.strictObject({
    mode: z.string(),
    width: z.number(),
    height: z.number(),
    sha256: z.string(),
    format: z.string(),
  }).describe("Target window capture metadata and digest.")),
  resource: WindowTargetResource,
  tool: WindowCaptureTool,
  targetSchema: z.null().describe("Targets the bound WindowTarget resource."),
  effect: "read",
  execution: "parallel",
});

export const WindowClickImpl = defineImplementation({
  ...builtin.data("window-target.click", z.strictObject({
    mode: z.string(),
    argsDigest: z.string(),
    consequential: z.boolean(),
    x: z.number(),
    y: z.number(),
    preFrameSha256: z.string(),
    postFrameSha256: z.string(),
    verifiedChanged: z.boolean(),
  }).describe("Click dispatch metadata and observed state change; not an external submission receipt.")),
  resource: WindowTargetResource,
  tool: WindowClickTool,
  targetSchema: z.null().describe("Targets the bound WindowTarget resource."),
  effect: "write",
  execution: "sequential",
});

export const WindowTypeImpl = defineImplementation({
  ...builtin.data("window-target.type", z.strictObject({
    mode: z.string(),
    argsDigest: z.string(),
    charsTyped: z.number(),
    useShiftEnter: z.boolean(),
    verifiedChanged: z.boolean(),
  }).describe("Verified intended edit-control typing result.")),
  resource: WindowTargetResource,
  tool: WindowTypeTool,
  targetSchema: z.null().describe("Targets the bound WindowTarget resource."),
  effect: "write",
  execution: "sequential",
});

export const WindowScrollImpl = defineImplementation({
  ...builtin.data("window-target.scroll", z.strictObject({
    mode: z.string(),
    argsDigest: z.string(),
    delta: z.number(),
    preFrameSha256: z.string(),
    postFrameSha256: z.string(),
    verifiedChanged: z.boolean(),
  }).describe("Scroll action metadata and observed frame change.")),
  resource: WindowTargetResource,
  tool: WindowScrollTool,
  targetSchema: z.null().describe("Targets the bound WindowTarget resource."),
  effect: "write",
  execution: "sequential",
});

export const WindowStopImpl = defineImplementation({
  ...builtin.data("window-target.stop", z.strictObject({
    stoppedAt: z.number(),
    abortedCount: z.number(),
  }).describe("Global Stop result.")),
  resource: WindowTargetResource,
  tool: WindowStopTool,
  targetSchema: z.null().describe("Targets the bound WindowTarget resource."),
  effect: "write",
  execution: "sequential",
});

export const WindowTargetOwnerCall = defineCall(builtin.name("window-target.owner"), {
  scope: "object", input: z.strictObject({ action: z.enum(["status", "bind", "revoke", "stop"]), mode: z.enum(["observe_only", "interactive_guarded"]).optional() }),
  output: z.strictObject({ ok: z.boolean(), bound: z.boolean().optional(), stopped: z.boolean().optional(), message: z.string().optional() }),
});
export const WindowTargetPicker = defineCall(builtin.name("window-target.picker"), {
  scope: "plugin", input: z.strictObject({}),
  output: z.strictObject({ ok:z.boolean(), windows:z.array(z.strictObject({ hwnd:z.string(),title:z.string() })), message:z.string().optional() }),
});
