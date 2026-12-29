import { describe, expect, it } from "vitest";
import { desktopControlRequestSchema, desktopWheelSteps, desktopWheelOutcomeMessage } from "./desklattice-desktop.ts";

describe("desktop wheel labels", () => {
  it("maps up to positive Windows wheel ticks and down to negative ticks", () => {
    expect(desktopControlRequestSchema.parse({ action: "scroll", steps: desktopWheelSteps("up") })).toEqual({ action: "scroll", steps: 1 });
    expect(desktopControlRequestSchema.parse({ action: "scroll", steps: desktopWheelSteps("down") })).toEqual({ action: "scroll", steps: -1 });
  });

  it("reports input delivery honestly without asserting position change", () => {
    expect(desktopWheelOutcomeMessage(true)).toContain("Verify the actual scroll position");
    expect(desktopWheelOutcomeMessage(false)).toContain("no frame change verified");
    expect(desktopWheelOutcomeMessage(undefined)).toContain("Check scroll position");
    expect(desktopWheelOutcomeMessage(false)).not.toContain("Action completed");
  });
});
