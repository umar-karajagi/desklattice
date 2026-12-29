import { randomUUID } from "node:crypto";
import { desktopControlRequestSchema, desktopControlResultSchema, type DesktopControlResult } from "../../shared/desklattice-desktop.ts";
import type { WindowTargetAuthority, WindowResourceIdentity } from "./window-target-authority.ts";

type DisplayBounds = { id: number; width: number; height: number; x: number; y: number };
const fail = (code: string, message: string): DesktopControlResult => ({ ok: false, code, message });

/** Trusted owner UI only. No renderer-supplied resource/session identity and no arbitrary HWND input. */
export class DesktopControlSession {
  private readonly scope = { sessionId: "desktop-owner", resourceId: randomUUID() };
  private pending = false;
  private generation = 0;
  constructor(
    private readonly authority: WindowTargetAuthority,
    private readonly displays: () => DisplayBounds[],
    private readonly waitForFocus?: (scope: WindowResourceIdentity) => Promise<DesktopControlResult>,
  ) {}

  async request(raw: unknown): Promise<DesktopControlResult> {
    const parsed = desktopControlRequestSchema.safeParse(raw);
    if (!parsed.success) return fail("ERR_DESKTOP_REQUEST", "Invalid desktop control request.");
    const request = parsed.data;
    try {
      if (request.action === "list") {
        const result = desktopControlResultSchema.parse(await this.authority.handle({ sessionId: "owner", resourceId: "picker", action: "list" }));
        return { ...result, displays: this.displays() };
      }
      if (request.action === "stop" || request.action === "revoke") {
        this.generation++;
        const result = desktopControlResultSchema.parse(await this.authority.handle({ ...this.scope, action: request.action }));
        return { ...result, bound: false, ...(request.action === "stop" ? { stopped: true } : {}) };
      }
      if (request.action === "status") return desktopControlResultSchema.parse(await this.authority.handle({ ...this.scope, action: "status" }));
      if (this.pending) return fail("ERR_WINDOW_BUSY", "A desktop action is already pending.");
      this.pending = true;
      const generation = this.generation;
      try {
        if (request.action === "bind") {
          // Never carry an old target's grant into a new target. A denied switch leaves neither authorized.
          await this.authority.handle({ ...this.scope, action: "revoke" });
          if (generation !== this.generation) return fail("ERR_REVOKED", "Desktop target selection was cancelled.");
        }
        if (this.waitForFocus && (request.action === "click" || request.action === "type" || request.action === "scroll")) {
          // The owner must return focus to the selected target: the existing native foreground/hit checks remain authoritative.
          const focused = await this.waitForFocus(this.scope);
          if (generation !== this.generation) return fail("ERR_REVOKED", "Desktop action was cancelled.");
          if (!focused.ok) return focused;
        }
        return desktopControlResultSchema.parse(await this.authority.handle({ ...this.scope, ...request }, !this.waitForFocus));
      } finally { this.pending = false; }
    } catch {
      return fail("ERR_DESKTOP_UNAVAILABLE", "Desktop control is unavailable.");
    }
  }
}
