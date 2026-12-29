import { afterEach, expect, it, vi } from "vitest";
import { ModelOAuth } from "./oauth.ts";
import { languageModelProviderPresets } from "../../../builtin/src/providers/presets.ts";

afterEach(() => vi.unstubAllGlobals());
it.each(["chatgpt", "huggingface"] as const)("rejects %s subscription launch and imported grants without network", async provider => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  const oauth = new ModelOAuth("unused-disabled-test-root", new AbortController().signal);
  await expect(oauth.start("synthetic", provider, null, undefined)).rejects.toThrow("disabled in DeskLattice");
  await expect(oauth.access("synthetic", provider, { accessToken: "dummy", expiresAt: Date.now()+60000 }, vi.fn())).rejects.toThrow("disabled in DeskLattice");
  expect(fetch).not.toHaveBeenCalled();
});
it("lists API-key options only for previously inherited native OAuth providers", () => {
  expect(languageModelProviderPresets.some(p => p.id === "chatgpt")).toBe(false);
  expect(languageModelProviderPresets.find(p => p.id === "huggingface")?.connection).toMatchObject({ auth: "api_key" });
  expect(languageModelProviderPresets.find(p => p.id === "huggingface")?.connection.oauthProvider).toBeUndefined();
});
