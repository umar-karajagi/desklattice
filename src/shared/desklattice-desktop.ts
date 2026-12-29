import { z } from "zod";

export const desktopControlRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("bind"), hwnd: z.string().regex(/^0x[0-9a-fA-F]+$/), mode: z.enum(["observe_only", "interactive_guarded"]) }),
  z.strictObject({ action: z.literal("observe") }),
  z.strictObject({ action: z.literal("capture") }),
  z.strictObject({ action: z.literal("click"), controlId: z.string().min(1).max(256) }),
  z.strictObject({ action: z.literal("type"), controlId: z.string().min(1).max(256), text: z.string().max(4000) }),
  z.strictObject({ action: z.literal("scroll"), steps: z.number().int().min(-10).max(10) }),
  z.strictObject({ action: z.literal("revoke") }),
  z.strictObject({ action: z.literal("stop") }),
]);
export type DesktopControlRequest = z.infer<typeof desktopControlRequestSchema>;
export const desktopControlResultSchema = z.object({
  ok: z.boolean(),
  code: z.string().optional(),
  message: z.string().optional(),
  stopped: z.boolean().optional(),
  bound: z.boolean().optional(),
  mode: z.string().optional(),
  windows: z.array(z.object({ hwnd: z.string(), title: z.string() })).optional(),
  displays: z.array(z.object({ id: z.number(), width: z.number(), height: z.number(), x: z.number(), y: z.number() })).optional(),
  controls: z.array(z.object({ id: z.string(), name: z.string(), role: z.string(), enabled: z.boolean(), isPassword: z.boolean().optional() })).optional(),
  sha256: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  verifiedChanged: z.boolean().optional(),
});
export type DesktopControlResult = z.infer<typeof desktopControlResultSchema>;
export interface DesktopControlBridge {
  request(input: DesktopControlRequest): Promise<DesktopControlResult>;
}
export const desktopControlChannel = "desklattice:owner-desktop-control";

/** Windows wheel positive ticks scroll up; negative ticks scroll down. */
export function desktopWheelSteps(direction: "up" | "down"): 1 | -1 {
  return direction === "up" ? 1 : -1;
}

/** Native wheel dispatch is not a measured change in scroll position. */
export function desktopWheelOutcomeMessage(verifiedChanged?: boolean): string {
  return verifiedChanged
    ? "Wheel input delivered; window frame changed. Verify the actual scroll position."
    : "Wheel input delivered; no frame change verified. Check scroll position (it may be at a boundary).";
}