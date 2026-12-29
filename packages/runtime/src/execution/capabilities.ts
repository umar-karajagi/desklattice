import type { Json } from "../shared/model.ts";
import { scopedBrowserKind, isBrowserStatusOrigin, type ToolInvocationInfo } from "@asterism-app/sdk/contracts";
import type { FoldedObject } from "../session/fold.ts";
import type { ResourceRegistry } from "../resources/registry.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { Invocation, PreparedResult, ToolImplementation } from "../tools/contract.ts";
import { projectTool, schemaOf } from "../tools/definition.ts";
import { interactionUnavailable } from "../tools/result.ts";
import type { ToolCaller } from "@asterism-app/sdk/runtime";

/** External tool policy; support relationships, resource links, and this policy are checked independently. */
export type ToolPolicy = (name: string) => boolean;
const denied = (): PreparedResult => ({ kind: "rejected", error: { code: "access_denied", message: "Resource access requires a link to the executing object." } });
/** Inspection views: direct-call definitions with guidance, state and links only, or call and result schemas for scripts. */
export type InspectDetail = "default" | "state" | "schema";

/** Per-request capability view: linked resources × tool support, filtered by external policy. Resource and tool catalogs are independent. */
export class AgentCapabilities {
  private readonly linked = new Map<string, { resource: FoldedObject; tools: readonly ToolImplementation[] }>();
  private readonly caller?: ToolCaller;
  private readonly browserStatusOrigins?: ReadonlySet<string>;
  constructor(private readonly resources: ResourceRegistry, tools: ToolRegistry,
    linked: readonly FoldedObject[], policy: ToolPolicy, caller?: ToolCaller, private readonly interactive = true,
    private readonly resourcePolicy: (kind: string) => boolean = () => true,
    private readonly readLinks: () => readonly { receiverId: string; resourceId: string }[] = () => [],
    browserStatusOrigins?: readonly string[]) {
    this.caller = caller && Object.freeze({ ...caller, ref: Object.freeze({ ...caller.ref }) });
    if (browserStatusOrigins !== undefined) {
      if (browserStatusOrigins.length > 20 || browserStatusOrigins.some(origin => !isBrowserStatusOrigin(origin)))
        throw new Error("Invalid Browser status-only origin scope.");
      this.browserStatusOrigins = new Set(browserStatusOrigins);
    }
    for (const source of linked) {
      if (this.browserStatusOrigins && (source.kind !== scopedBrowserKind || !resourcePolicy(source.kind))) continue;
      const resource = structuredClone(source);
      this.linked.set(resource.id, { resource, tools: this.browserStatusOrigins ? [] : tools.match(resource).filter(implementation => policy(implementation.tool.name))
        .map(implementation => this.caller && (interactive || !implementation.tool.requiresInteraction)
          ? implementation.capture?.(resource, this.caller) ?? implementation : implementation) });
    }
  }

  private title(resource: FoldedObject): string {
    return this.browserStatusOrigins ? "Browser status only" : resource.title;
  }

  private async inspectState(resource: FoldedObject): Promise<Json> {
    if (!this.browserStatusOrigins) return this.resources.inspect(resource);
    // The built-in Browser inspection reads existing status; never starts a page or reads its content.
    // Do not project URL path/query, title, dialog, logs, viewport, screenshot or arbitrary state.
    try {
      const raw = await this.resources.inspect(resource);
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof raw.url !== "string")
        return { mode: "status_only", status: "unavailable" };
      if (raw.state === "starting" || raw.state === "navigating")
        return { mode: "status_only", status: "transitioning" };
      const url = new URL(raw.url);
      if ((url.protocol !== "https:" && url.protocol !== "http:") ||
          url.username || url.password || !this.browserStatusOrigins.has(url.origin))
        return { mode: "status_only", status: "blocked_origin" };
      const status = raw.state === "ready" ? "view_ready" : raw.state === "inactive" ? "inactive" : raw.state === "error" ? "error" : "unavailable";
      return { mode: "status_only", status, origin: url.origin };
    } catch { return { mode: "status_only", status: "unavailable" }; }
  }

  async list(): Promise<Json> {
    return Promise.all([...this.linked.values()].map(async ({ resource }) => {
      const notice = this.resourceToolRestriction(resource.kind);
      return {
        resource_id: resource.id, type: resource.kind, title: this.title(resource),
        state: await this.inspectState(resource), ...(notice ? { notice } : {}),
      };
    }));
  }

  private catalog(id: string): readonly ToolImplementation[] {
    return (this.linked.get(id)?.tools ?? []).filter(implementation => this.interactive || !implementation.tool.requiresInteraction);
  }

  /** Project the selected inspection view; `state` returns no tool definitions. */
  describe(id: string, detail: InspectDetail = "default"): Json[] {
    return this.project(this.catalog(id), detail);
  }

  private project(available: readonly ToolImplementation[], detail: InspectDetail = "default"): Json[] {
    if (detail === "state") return [];
    return available.map((implementation): Json => {
      const projected = projectTool(implementation.tool);
      const { name, kind, description, guidelines, requiresInteraction, requiresNotice } = projected;
      const tool: Record<string, Json> = { name, kind, implementation: implementation.reference };
      if (detail === "default") { tool.description = description; tool.guidelines = guidelines; }
      if (kind === "structured") {
        tool.args = projected.args;
        tool.target = schemaOf(implementation.targetSchema!);
      }
      // Scripts receive encoded data, which is the decoding input of the result contract.
      if (detail === "schema") tool.result = schemaOf(implementation.resultSchema, "input");
      if (requiresInteraction) tool.requiresInteraction = true;
      if (requiresNotice) tool.requiresNotice = true;
      return tool;
    });
  }

  identity(id: string): ToolInvocationInfo {
    const resource = this.linked.get(id)?.resource;
    return resource ? { resource: { id: resource.id, kind: resource.kind, title: this.title(resource) } } : {};
  }

  /** Look up display identity within this request only; does not parse arguments, prepare, or execute tools. */
  preview(id: string, name: string): ToolInvocationInfo {
    const implementation = this.linked.get(id)?.tools.find(tool => tool.tool.name === name && (this.interactive || !tool.tool.requiresInteraction));
    return { ...this.identity(id), ...(implementation ? { implementation: implementation.reference } : {}) };
  }

  async inspect(id: string, detail: InspectDetail = "default"): Promise<PreparedResult> {
    const target = this.linked.get(id);
    if (!target) return denied();
    const available = this.catalog(id);
    const notice = this.resourceToolRestriction(target.resource.kind);
    const guidelines = detail === "default" && !this.browserStatusOrigins ? this.resources.guidelines(target.resource.kind) : undefined;
    const includeState = detail !== "schema";
    const value = {
      resource_id: id,
      ...(guidelines?.length ? { guidelines: [...guidelines] } : {}),
      ...(includeState ? { links: this.browserStatusOrigins ? { incoming: [], outgoing: [] } : this.visibleLinks(id), state: await this.inspectState(target.resource) } : {}),
      ...(detail === "state" ? {} : { tools: this.project(available, detail) }),
      ...(notice ? { notice } : {}),
    };
    return { kind: "succeeded", data: value };
  }

  private visibleLinks(id: string): { incoming: string[]; outgoing: string[] } {
    const selfId = this.caller?.ref.id;
    const endpoint = (otherId: string): string | null =>
      otherId === selfId ? "self" : this.linked.has(otherId) ? otherId : null;
    const incoming: string[] = [];
    const outgoing: string[] = [];
    for (const link of this.readLinks()) {
      if (link.receiverId === id) {
        const source = endpoint(link.resourceId);
        if (source !== null && !incoming.includes(source)) incoming.push(source);
      }
      if (link.resourceId === id) {
        const receiver = endpoint(link.receiverId);
        if (receiver !== null && !outgoing.includes(receiver)) outgoing.push(receiver);
      }
    }
    return { incoming, outgoing };
  }

  resourceToolRestriction(kind: string): string | null {
    if (this.browserStatusOrigins) return "Browser status-only role; all resource tool execution is disabled.";
    if (this.resourcePolicy(kind)) return null;
    return this.caller?.agent === undefined
      ? "This execution cannot call tools on this resource."
      : `Agent role "${this.caller.agent}" cannot call tools on this resource.`;
  }

  resolve(id: string, name: string, selector: Json, args: Json, interactive = this.interactive): Invocation | PreparedResult {
    return this.resolveInput(id, name, { kind: "structured", selector, args }, interactive);
  }

  resolveText(id: string, name: string, text: string, interactive = this.interactive): Invocation | PreparedResult {
    return this.resolveInput(id, name, { kind: "freeform", text }, interactive);
  }

  private resolveInput(id: string, name: string,
    input: { kind: "structured"; selector: Json; args: Json } | { kind: "freeform"; text: string }, interactive: boolean): Invocation | PreparedResult {
    const target = this.linked.get(id);
    if (!target) return denied();
    const restriction = this.resourceToolRestriction(target.resource.kind);
    if (restriction) return { ...this.identity(id), kind: "rejected", error: { code: "access_denied", message: restriction } };
    const tool = target.tools.find(implementation => implementation.tool.name === name);
    if (!tool && !this.resources.has(target.resource.kind)) return { ...this.identity(id), kind: "rejected", error: { code: "implementation_missing",
      message: `The plugin providing ${target.resource.kind} is unavailable.` } };
    if (!tool) return { ...this.identity(id), kind: "rejected", error: { code: "tool_unavailable", message: "This tool is unavailable for the resource." } };
    const canInteract = this.interactive && interactive;
    if (!canInteract && tool.tool.requiresInteraction) return { ...this.identity(id), ...interactionUnavailable() };
    const kind = tool.tool.kind ?? "structured";
    if (kind !== input.kind) return { ...this.identity(id), implementation: tool.reference, kind: "rejected",
      error: { code: "invalid_arguments", message: `This resource tool uses ${kind} input. Call it with ${kind === "freeform" ? "resource_call_text" : "resource_call"}.` } };
    if (!this.caller) throw new Error("Tool execution requires a bound caller.");
    const result = tool.prepare(target.resource, input.kind === "freeform" ? null : input.selector,
      input.kind === "freeform" ? input.text : input.args, this.caller, canInteract);
    return {
      ...result,
      ...this.identity(id),
      ...("execute" in result && tool.tool.requiresNotice ? { requiresNotice: true } : {}),
      ...("execute" in result && tool.tool.requiresInteraction ? { requiresInteraction: true } : {}),
    };
  }
}
