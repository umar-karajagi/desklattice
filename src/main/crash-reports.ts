import { ipcMain } from "electron";
import { crashReportsChangeSchema, crashReportsGetChannel, crashReportsSetChannel, type CrashReportsState } from "@asterism-app/runtime/shared/crash-reports.ts";

/** DeskLattice does not transmit crash reports or retain crash-report preferences. */
export function defaultsToBasicCrashReports(): boolean { return false; }
export class CrashReports {
  start(_defaultEnabled = false): void {}
  arguments(): string[] { return []; }
  capture(_error: unknown, _stage: "startup" | "preload"): void {}
  async flush(): Promise<void> {}
  private state(): CrashReportsState {
    return { enabled:false, restartRequired:false, minidumps:false, minidumpsRestartRequired:false };
  }
  serve(trusted: (event: Electron.IpcMainInvokeEvent) => boolean): () => void {
    const authorize = (event: Electron.IpcMainInvokeEvent) => { if (!trusted(event)) throw new Error("Untrusted application frame."); };
    ipcMain.handle(crashReportsGetChannel, event => { authorize(event); return this.state(); });
    ipcMain.handle(crashReportsSetChannel, (event, raw:unknown) => {
      authorize(event); crashReportsChangeSchema.parse(raw); return this.state();
    });
    return () => { ipcMain.removeHandler(crashReportsGetChannel); ipcMain.removeHandler(crashReportsSetChannel); };
  }
}
