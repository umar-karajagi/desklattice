import { beforeEach, expect, it, vi } from "vitest";
import { serveUserFeedback } from "./user-feedback.ts";

const { handle, removeHandler } = vi.hoisted(() => ({ handle: vi.fn(), removeHandler: vi.fn() }));
vi.mock("electron", () => ({ ipcMain: { handle, removeHandler } }));

beforeEach(() => vi.resetAllMocks());

it("rejects untrusted frames and disables feedback telemetry in DeskLattice builds", async () => {
  const frame = {};
  const dispose = serveUserFeedback(event => event === frame);
  const submit = handle.mock.calls[0]![1];
  await expect(submit({}, "Suggestion")).rejects.toThrow("Untrusted application frame.");
  await expect(submit(frame, "Suggestion")).rejects.toThrow("disabled in DeskLattice builds");
  dispose();
  expect(removeHandler).toHaveBeenCalledOnce();
});
