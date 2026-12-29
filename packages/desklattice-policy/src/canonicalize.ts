import { createHash } from "node:crypto";

export const MAX_SERIALIZED_ARG_BYTES = 256 * 1024;
export const MAX_JSON_NESTING_DEPTH = 16;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type CanonicalErrorCode =
  | "ERR_TOOL_ARG_SCHEMA_MISMATCH"
  | "ERR_TOOL_ARG_OBJECT_FOR_STRING"
  | "ERR_TOOL_ARG_FORBIDDEN_KEY"
  | "ERR_TOOL_ARG_TOO_LARGE"
  | "ERR_TOOL_ARG_MAX_DEPTH";

export interface CanonicalFailure {
  readonly ok: false;
  readonly code: CanonicalErrorCode;
  readonly message: string;
}

export interface CanonicalSuccess<T> {
  readonly ok: true;
  readonly value: T;
  readonly canonicalJson: string;
  readonly argsDigest: string;
  readonly normalizedFromString: boolean;
}

export type CanonicalResult<T> = CanonicalSuccess<T> | CanonicalFailure;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateJsonTree(value: unknown, depth = 0): { ok: true } | CanonicalFailure {
  if (depth > MAX_JSON_NESTING_DEPTH) {
    return { ok: false, code: "ERR_TOOL_ARG_MAX_DEPTH", message: `JSON nesting exceeds maximum depth (${MAX_JSON_NESTING_DEPTH}).` };
  }
  if (value === null || typeof value === "boolean" || typeof value === "string") return { ok: true };
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { ok: true }
      : { ok: false, code: "ERR_TOOL_ARG_SCHEMA_MISMATCH", message: "Non-finite numbers are not valid JSON." };
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const check = validateJsonTree(item, depth + 1);
      if (!check.ok) return check;
    }
    return { ok: true };
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        return { ok: false, code: "ERR_TOOL_ARG_FORBIDDEN_KEY", message: `Forbidden prototype key "${key}" rejected.` };
      }
      const check = validateJsonTree(value[key], depth + 1);
      if (!check.ok) return check;
    }
    return { ok: true };
  }
  return { ok: false, code: "ERR_TOOL_ARG_SCHEMA_MISMATCH", message: "Unsupported non-JSON value type." };
}

/** Deterministic RFC 8785 (JCS) canonical JSON serializer. */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalizeJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalizeJson(record[k])}`).join(",")}}`;
}

export function sha256Digest(canonicalJson: string): string {
  return createHash("sha256").update(canonicalJson, "utf8").digest("hex");
}

export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
  } else {
    for (const val of Object.values(value as Record<string, unknown>)) deepFreeze(val);
  }
  return Object.freeze(value);
}

function normalizeObjectField(
  raw: unknown,
  fieldName: string,
  allowNull: boolean,
  defaultValue: Record<string, unknown> | null,
): { ok: true; value: Record<string, unknown> | null; normalizedFromString: boolean } | CanonicalFailure {
  if (raw === undefined) return { ok: true, value: defaultValue, normalizedFromString: false };
  if (raw === null) {
    if (allowNull) return { ok: true, value: null, normalizedFromString: false };
    return { ok: false, code: "ERR_TOOL_ARG_SCHEMA_MISMATCH", message: `resource_call.${fieldName} must be a JSON object, not null.` };
  }

  let candidate: unknown = raw;
  let normalizedFromString = false;

  if (typeof raw === "string") {
    if (Buffer.byteLength(raw, "utf8") > MAX_SERIALIZED_ARG_BYTES) {
      return { ok: false, code: "ERR_TOOL_ARG_TOO_LARGE", message: `resource_call.${fieldName} exceeds ${MAX_SERIALIZED_ARG_BYTES} bytes.` };
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: false, code: "ERR_TOOL_ARG_SCHEMA_MISMATCH", message: `resource_call.${fieldName} cannot be an empty string.` };
    }
    try {
      // Single strict parse only — double-encoded strings (decoding to another string) are rejected below.
      candidate = JSON.parse(trimmed);
      normalizedFromString = true;
    } catch {
      return { ok: false, code: "ERR_TOOL_ARG_SCHEMA_MISMATCH", message: `resource_call.${fieldName} string is not valid JSON.` };
    }
    if (candidate === null) {
      if (allowNull) return { ok: true, value: null, normalizedFromString: true };
      return { ok: false, code: "ERR_TOOL_ARG_SCHEMA_MISMATCH", message: `resource_call.${fieldName} decoded to null.` };
    }
  }

  if (!isPlainObject(candidate)) {
    return {
      ok: false,
      code: "ERR_TOOL_ARG_SCHEMA_MISMATCH",
      message: `resource_call.${fieldName} must be a JSON object (arrays, primitives, and double-encoded JSON strings are rejected).`,
    };
  }

  const treeCheck = validateJsonTree(candidate, 0);
  if (!treeCheck.ok) return treeCheck;
  return { ok: true, value: candidate, normalizedFromString };
}

export interface NormalizedResourceCall {
  readonly resource_id: string;
  readonly tool: string;
  readonly target: Record<string, unknown> | null;
  readonly args: Record<string, unknown>;
}

const ALLOWED_TOP_KEYS = new Set(["resource_id", "tool", "target", "args"]);

/**
 * Single-pass strict normalizer for `resource_call` structured payloads.
 * Runs BEFORE visibility checks, Execution Policy evaluation, approval modal rendering,
 * and tool-specific Zod validation so no parser-differential authorization bypass is possible.
 */
export function canonicalizeResourceCall(raw: unknown): CanonicalResult<NormalizedResourceCall> {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "ERR_TOOL_ARG_SCHEMA_MISMATCH", message: "resource_call input must be a JSON object." };
  }
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return { ok: false, code: "ERR_TOOL_ARG_FORBIDDEN_KEY", message: `Forbidden prototype key "${key}" rejected.` };
    }
    if (!ALLOWED_TOP_KEYS.has(key)) {
      return { ok: false, code: "ERR_TOOL_ARG_SCHEMA_MISMATCH", message: `Unexpected top-level key "${key}" on resource_call.` };
    }
  }

  if (typeof raw.resource_id !== "string" || raw.resource_id.trim().length === 0) {
    return { ok: false, code: "ERR_TOOL_ARG_OBJECT_FOR_STRING", message: "resource_call.resource_id must be a non-empty string." };
  }
  if (typeof raw.tool !== "string" || raw.tool.trim().length === 0) {
    return { ok: false, code: "ERR_TOOL_ARG_OBJECT_FOR_STRING", message: "resource_call.tool must be a non-empty string." };
  }

  const targetRes = normalizeObjectField(raw.target, "target", true, null);
  if (!targetRes.ok) return targetRes;
  const argsRes = normalizeObjectField(raw.args, "args", false, {});
  if (!argsRes.ok) return argsRes;

  const normalized: NormalizedResourceCall = {
    resource_id: raw.resource_id.trim(),
    tool: raw.tool.trim(),
    target: targetRes.value,
    args: argsRes.value ?? {},
  };
  const canonicalJson = canonicalizeJson(normalized);
  const argsDigest = sha256Digest(canonicalJson);
  deepFreeze(normalized);

  return {
    ok: true,
    value: normalized,
    canonicalJson,
    argsDigest,
    normalizedFromString: targetRes.normalizedFromString || argsRes.normalizedFromString,
  };
}
