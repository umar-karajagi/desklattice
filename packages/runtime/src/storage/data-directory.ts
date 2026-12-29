import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { applicationDataDirectory } from "../shared/application.ts";

/** Resolve the OS-native application data parent directory matching Electron's app.getPath("appData"). */
export function platformAppDataDirectory(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  if (platform === "darwin") return posix.join(home, "Library", "Application Support");
  if (platform === "win32") return env.APPDATA || win32.join(home, "AppData", "Roaming");
  return env.XDG_CONFIG_HOME || posix.join(home, ".config");
}

/** Resolve the default DeskLattice data root for either installed or development builds. */
export function defaultApplicationDataRoot(
  isPackaged: boolean,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  if (env.DESKLATTICE_DATA_DIR) return env.DESKLATTICE_DATA_DIR;
  if (platform === "win32" && env.LOCALAPPDATA) return win32.join(env.LOCALAPPDATA, applicationDataDirectory(isPackaged), "data");
  const paths = platform === "win32" ? win32 : posix;
  return paths.join(platformAppDataDirectory(platform, env, home), applicationDataDirectory(isPackaged));
}

/**
 * Resolve whether the current headless runtime uses the installed or development data directory.
 * Prefers the explicit DESKLATTICE_PACKAGED override (set by desktop CLI launchers) and otherwise uses
 * the build-time packaged flag baked into the headless bundle.
 */
export function resolvePackagedRuntime(buildPackaged: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DESKLATTICE_PACKAGED === "1") return true;
  if (env.DESKLATTICE_PACKAGED === "0") return false;
  return buildPackaged;
}
