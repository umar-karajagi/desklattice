import { expect, it } from "vitest";
import { languageModelProviderPresets } from "../../../../packages/builtin/src/providers/presets.ts";
import { modelProviderPresetDraft } from "@asterism-app/runtime/shared/provider-presets";
import { modelProviderFields } from "./model-provider-fields";

it("Google Gemini Direct uses existing required masked secret entry with official key link; no alternate endpoint or OAuth editor", () => {
  const preset=languageModelProviderPresets.find(p=>p.id==="google-gemini-direct")!;
  const fields=modelProviderFields(modelProviderPresetDraft(preset),[],preset.keyUrl);
  expect(fields.find(f=>f.key==="apiKey")).toMatchObject({kind:"secret",required:true,helpUrl:preset.keyUrl});
  expect(fields.map(f=>f.key)).not.toContain("baseUrl");
  expect(fields.map(f=>f.key)).not.toContain("auth");
  expect(fields.map(f=>f.key)).not.toContain("oauthProvider");
});
