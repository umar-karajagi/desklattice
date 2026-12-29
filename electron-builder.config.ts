import type { Configuration } from "electron-builder";
import { applicationBrand, applicationId, applicationRepository } from "@asterism-app/runtime/shared/application.ts";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { verifyPackagedPlugins } from "./scripts/verify-package.ts";
import { finalizeAppImageUpdateMetadata } from "./scripts/appimage-update-info.ts";
import { pluginDistributionFiles } from "./scripts/plugin-distribution.ts";
import { testFileGlob } from "@asterism-app/runtime/shared/runtime-modules.ts";
import { runtimeImportsFile } from "./scripts/bundle-runtime-imports.ts";
import { builtinDirectory, releaseLayout } from "./scripts/release-layout.ts";

const layout = releaseLayout();
// Opt-in only after vendor prebuilt terminal and watcher have passed in the exact packaged Electron runtime.
const useVerifiedPrebuilds = process.platform === "win32" && process.arch === "x64" && process.env.DESKLATTICE_VERIFIED_PREBUILDS === "1";
const windowsPrebuildFiles = [
  "node_modules/node-pty/prebuilds/win32-x64/conpty.node",
  "node_modules/node-pty/prebuilds/win32-x64/conpty_console_list.node",
  "node_modules/node-pty/prebuilds/win32-x64/pty.node",
  "node_modules/node-pty/prebuilds/win32-x64/winpty.dll",
  "node_modules/node-pty/prebuilds/win32-x64/winpty-agent.exe",
  "node_modules/node-pty/prebuilds/win32-x64/conpty/conpty.dll",
  "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
  "node_modules/@parcel/watcher-win32-x64/watcher.node",
];
const digest = (path:string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const config: Configuration = {
  appId: applicationId,
  productName: applicationBrand.en,
  directories: { output: "out", buildResources: "assets/icon" },
  files: [
    "dist/**/*", "packages/headless/dist/**/*", "package.json", "LICENSE", "THIRD_PARTY_NOTICES.md", `!**/${runtimeImportsFile}`, `!${testFileGlob}`, "!**/*.map",
    ...layout.exclusions,
    { from: builtinDirectory, to: builtinDirectory, filter: pluginDistributionFiles(builtinDirectory) },
    ...layout.manualFiles.map(file => ({ ...file, filter: ["**/*", "!**/node_modules{,/**}", "!**/dist{,/**}", `!${testFileGlob}`, "!**/*.map"] })),
  ],
  ...(useVerifiedPrebuilds ? { npmRebuild: false } : {}),
  asarUnpack: [...layout.unpack, "**/desklattice-win-core*.node", ...(useVerifiedPrebuilds ? ["**/node_modules/node-pty/prebuilds/win32-x64/**", "**/node_modules/@parcel/watcher-win32-x64/**"] : [])],
  afterPack(context) {
    const resources = context.packager.getResourcesDir(context.appOutDir);
    verifyPackagedPlugins(join(resources, "app.asar"), layout.roots);
    if (context.electronPlatformName === "win32" && !existsSync(join(resources, "native/desklattice-win-core/desklattice-win-core.win32-x64-msvc.node"))) {
      throw new Error("Missing packaged MSVC native addon");
    }
    if (useVerifiedPrebuilds && context.electronPlatformName === "win32") {
      for (const file of windowsPrebuildFiles) {
        const actual = join(resources,"app.asar.unpacked",file);
        if (!existsSync(file) || !existsSync(actual) || digest(file) !== digest(actual)) throw new Error(`Missing or changed verified vendor prebuild: ${file}`);
      }
    }
    for (const path of layout.physicalInputs)
      if (!existsSync(join(resources, "app.asar.unpacked", path))) throw new Error(`Missing unpacked runtime input: ${path}`);
  },
  async artifactBuildCompleted(event) {
    await finalizeAppImageUpdateMetadata(event, applicationRepository);
  },
  extraResources: [
    { from: "assets/icon/desklattice-full.png", to: "desklattice-full.png" },
    { from: "scripts/cli", to: "cli" },
  ],
  artifactName: "DeskLattice-${os}-${arch}.${ext}",
  publish: null,
  mac: {
    target: ["dmg", "zip"],
    icon: "assets/icon/desklattice.icns",
    category: "public.app-category.productivity",
    // CI imports the fixed self-signed identity; local builds without a certificate only validate ad-hoc packaging.
    identity: process.env.CSC_NAME ?? "-",
    hardenedRuntime: false,
    gatekeeperAssess: false,
    preAutoEntitlements: false,
    notarize: false,
  },
  dmg: { sign: false },
  win: {
    target: ["nsis"], icon: "assets/icon/desklattice.ico", verifyUpdateCodeSignature: false,
    extraResources: [
      { from: "assets/icon/desklattice.ico", to: "desklattice.ico" },
      { from: "native/desklattice-win-core/desklattice-win-core.win32-x64-msvc.node", to: "native/desklattice-win-core/desklattice-win-core.win32-x64-msvc.node" },
    ],
  },
  nsis: { oneClick: false, allowToChangeInstallationDirectory: true, perMachine: false, differentialPackage: false, include: "scripts/windows/installer.nsh" },
  // Use the static FUSE3 Type 2 runtime instead of the legacy dynamic FUSE2 runtime.
  toolsets: { appimage: "1.0.3" },
  linux: { target: ["AppImage"], icon: "assets/icon/desklattice.png", category: "Utility" },
};

export default config;
