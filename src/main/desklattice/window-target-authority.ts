import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { WindowControlController, WindowDescriptor } from "../../../packages/desklattice-win-control/src/index.ts";

const identity = z.strictObject({ sessionId: z.string().min(1).max(256), resourceId: z.string().min(1).max(256) });
export type WindowResourceIdentity = z.infer<typeof identity>;
const mode = z.enum(["observe_only", "interactive_guarded"]);
const requestSchema = z.discriminatedUnion("action", [
  identity.extend({ action: z.literal("bind"), hwnd: z.string().regex(/^0x[0-9a-fA-F]+$/), mode }),
  identity.extend({ action: z.literal("observe") }),
  identity.extend({ action: z.literal("capture") }),
  identity.extend({ action: z.literal("click"), controlId: z.string().min(1).max(256) }),
  identity.extend({ action: z.literal("type"), controlId: z.string().min(1).max(256), text: z.string().max(4000) }),
  identity.extend({ action: z.literal("scroll"), steps: z.number().int().min(-10).max(10) }),
  identity.extend({ action: z.literal("revoke") }),
  identity.extend({ action: z.literal("stop") }),
  identity.extend({ action: z.literal("status") }),
  identity.extend({ action: z.literal("list") }),
]);
export type WindowTargetRequest = z.infer<typeof requestSchema>;
type Grant = WindowResourceIdentity & { hwnd: string; mode: z.infer<typeof mode>; bindingId: string };
export type OwnerWindowConfirmation = (scope: WindowResourceIdentity, target: WindowDescriptor, access: Grant["mode"]) => Promise<boolean>;
const key = (scope: WindowResourceIdentity) => JSON.stringify([scope.sessionId, scope.resourceId]);
const failure = (code: string, message: string) => ({ ok: false as const, code, message });

/** Single main-process authority. Native handle selection never authorizes an action by itself. */
export class WindowTargetAuthority {
  private readonly grants = new Map<string, Grant>();
  private readonly busy = new Set<string>();
  private generation = 0;
  private inputBusy = false;
  constructor(
    private readonly controller: WindowControlController,
    private readonly confirm: OwnerWindowConfirmation,
    private readonly stopAll: () => { stoppedAt: number; abortedCount: number },
    private readonly stopped: () => boolean,
  ) {}

  revokeAll(): void {
    this.generation++;
    this.grants.clear();
    this.controller.revokeAll();
  }

  async handle(input: unknown, ownerDesktopForeground = false): Promise<unknown> {
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) return failure("ERR_WINDOW_REQUEST", "Invalid resource-scoped window request.");
    const request = parsed.data;
    const id = key(request);
    if (request.action === "list") {
      if (request.sessionId !== "owner" || request.resourceId !== "picker") return failure("ERR_WINDOW_REQUEST", "Invalid owner picker scope.");
      try { return { ok:true, windows:(await this.controller.listWindows()).filter(w => w.controllable).map(w => ({hwnd:w.hwnd,title:w.title})) }; }
      catch { return failure("ERR_WINDOW_UNAVAILABLE", "Window listing unavailable."); }
    }
    if (request.action === "status") return { ok: true, bound: !!this.grants.get(id) && this.grants.get(id)?.bindingId !== "pending", stopped: this.stopped() };
    if (request.action === "stop") { this.revokeAll(); return { ok: true, ...this.stopAll() }; }
    if (request.action === "revoke") {
      this.generation++;
      const existing = this.grants.get(id);
      if (existing) this.controller.revokeWindow(existing.hwnd);
      this.grants.delete(id);
      return { ok: true };
    }
    if (this.stopped()) return failure("ERR_STOPPED", "Global Stop is active.");
    const isInput = request.action === "click" || request.action === "type" || request.action === "scroll";
    if (this.busy.has(id) || (isInput && this.inputBusy)) return failure("ERR_WINDOW_BUSY", "Another desktop input is pending.");
    this.busy.add(id);
    if (isInput) this.inputBusy = true;
    const generation = this.generation;
    try {
      if (request.action === "bind") {
        const existing = this.grants.get(id);
        if (existing) return failure("ERR_REVOKE_FIRST", "Revoke the existing grant before changing access.");
        if ([...this.grants.values()].some(grant => grant.hwnd === request.hwnd)) return failure("ERR_WINDOW_ALREADY_BOUND", "The target is already bound to another resource.");
        const target = (await this.controller.listWindows()).find(window => window.hwnd === request.hwnd && window.integrityVerified && !window.isElevated && !window.isAppContainer);
        if (!target) return failure("ERR_WINDOW_NOT_VERIFIED", "No eligible target window matched.");
        if (!await this.confirm({ sessionId: request.sessionId, resourceId: request.resourceId }, target, request.mode)) return failure("ERR_OWNER_DENIED", "Owner did not approve the window binding.");
        if (this.generation !== generation || this.stopped()) return failure("ERR_REVOKED", "Grant was cancelled while approval was pending.");
        if ([...this.grants.values()].some(grant => grant.hwnd === request.hwnd)) return failure("ERR_WINDOW_ALREADY_BOUND", "Another resource owns this target.");
        // Reserve the HWND before awaiting the underlying OS identity check: another grant must not race it.
        const reservation: Grant = { sessionId: request.sessionId, resourceId: request.resourceId, hwnd: target.hwnd, mode: request.mode, bindingId: "pending" };
        this.grants.set(id, reservation);
        const bound = await this.controller.bindWindow(target.hwnd);
        if (!bound.ok) { if (this.grants.get(id) === reservation) this.grants.delete(id); return bound; }
        if (this.generation !== generation || this.stopped() || this.grants.get(id) !== reservation || bound.binding.pid !== target.pid || bound.binding.exePath !== target.exePath || bound.binding.titlePattern !== target.title) {
          this.controller.revokeWindow(target.hwnd);
          if (this.grants.get(id) === reservation) this.grants.delete(id);
          return failure("ERR_REVOKED_OR_CHANGED", "Target or grant changed while binding.");
        }
        this.grants.set(id, { ...reservation, bindingId: bound.binding.bindingId });
        return { ok: true, bound: true, mode: request.mode };
      }
      const grant = this.grants.get(id);
      if (!grant || grant.bindingId === "pending") return failure("ERR_WINDOW_NOT_AUTHORIZED", "No owner-approved binding for this resource.");
      if (request.action === "observe") return await this.controller.observe(grant.hwnd);
      if (request.action === "capture") return await this.controller.capture(grant.hwnd);
      if (grant.mode !== "interactive_guarded") return failure("ERR_POLICY_DENIED", "This owner grant is read-only.");
      // Owner desktop focus preparation shares the global input lock with every native action.
      if (ownerDesktopForeground) {
        const focus = await this.controller.waitForForeground(grant.hwnd, grant.bindingId);
        if (!focus.ok) return focus;
      }
      const base = { toolCallId: randomUUID(), hwnd: grant.hwnd, linkMode: grant.mode };
      if (request.action === "click") return await this.controller.click({ ...base, controlId: request.controlId });
      if (request.action === "type") return await this.controller.type({ ...base, controlId: request.controlId, text: request.text });
      if (request.action === "scroll") return await this.controller.scroll({ ...base, steps: request.steps });
      return failure("ERR_WINDOW_REQUEST", "Unknown action.");
    } catch {
      // Do not surface target contents, paths or native exception details through an unauthorized plugin.
      if (request.action === "bind") { const pending = this.grants.get(id); if (pending?.bindingId === "pending") this.grants.delete(id); }
      return failure("ERR_WINDOW_UNAVAILABLE", "Window action failed or the capability is unavailable.");
    } finally { this.busy.delete(id); if (isInput) this.inputBusy = false; }
  }
}
