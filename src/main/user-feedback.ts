import { ipcMain } from "electron";
import { userFeedbackChannel } from "@asterism-app/runtime/shared/user-feedback.ts";
/** No feedback endpoint or transmission is provided in DeskLattice. */
export function serveUserFeedback(trusted: (event: Electron.IpcMainInvokeEvent) => boolean): () => void {
  ipcMain.handle(userFeedbackChannel, async event => {
    if (!trusted(event)) throw new Error("Untrusted application frame.");
    throw new Error("User feedback telemetry is disabled in DeskLattice builds.");
  });
  return () => ipcMain.removeHandler(userFeedbackChannel);
}
