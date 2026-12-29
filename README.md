# DeskLattice

DeskLattice is an independent, AI-assisted source fork of [Asterism](https://github.com/d3ara1n/asterism) v2.2.0, pinned to commit `20170708384bbe2cc426e2051a8af0da2c13849d`. It keeps the upstream MIT license and copyright (Chien Zhang). It is not an official Asterism or OpenSky release, and no affiliation is claimed.

## What this candidate adds

- A Windows-only, owner-supervised Desktop panel and window-target resources. The owner selects an exact eligible window; observation is separate from guarded input. Native UI Automation, target-scoped capture verification, click/type/scroll and a visible Stop latch are implemented in Rust plus TypeScript. Password fields, elevated/unknown-integrity windows and unverified focus/hit targets are denied.
- Opt-in Browser status-only agent roles with exact allowed origins; no DOM, cookies, storage, logs, arbitrary navigation or input is exposed in that mode. Independent per-card browser profiles and bounded profile clearing separate browser storage.
- Narrow linked-resource inspection marker compatibility, canonical JSON argument validation, Windows path/junction handling, and local runtime fixes.
- Explicit Google Gemini API-key preset (optional, not subscription login; no credentials bundled, no default provider, pay-as-you-go usage can cost money).
- Inherited ChatGPT and Hugging Face OAuth subscription sign-in is excluded; this fork has no independently authorized OAuth client registration. Supply your own supported API key only; no subscription entitlement is promised.
- Separate DeskLattice app identity, data directory and original icon. Crash/feedback telemetry and updater disabled, no public release automation.

This public candidate deliberately omits personal project modules, portal automation, application submission, recruiter email, private profiles, credentials/cookies, private provider/ACP setup, and local job runner paths. Generic upstream timers, agents, canvas, terminal and other upstream functionality are retained; **they are not an operating-system sandbox.** The owner must understand that generic shell/MCP tools run with their own user privileges. No portal submission or mass-application connector is present.

## Build (Windows x64 source)

Prerequisites: compatible Node (see package.json), npm, Rust x86_64-pc-windows-msvc, Visual Studio Build Tools with C++/SDK. Run `scripts\build-desklattice-windows.cmd` from the x64 Visual Studio Developer Command Prompt. It compiles/tests the native addon, installs dependencies, typechecks and tests, then builds the unsigned installer locally. No publishing. Use a new test profile; never import another application's data.

The existing private fork passed focused unit tests and live synthetic native Windows fixture checks before this independently sanitized rebrand. This candidate requires fresh build and smoke verification; see `RELEASE-REVIEW.md` for actual evidence and nonclaims. No prebuilt binaries are distributed.

## Provenance

Upstream [Asterism MIT license](https://github.com/d3ara1n/asterism/blob/20170708384bbe2cc426e2051a8af0da2c13849d/LICENSE) and [OpenSky MIT](https://github.com/saadkamal/opensky/blob/65e19fb570ce337893e7d5ca12ae90f163041f40/LICENSE) (referenced for Windows-control design) are retained in LICENSE/THIRD_PARTY_NOTICES.md. New source is AI-assisted; claims about test results are separately qualified. Upstream package namespaces and SDK conventions are kept internally for compatibility; they are not DeskLattice publication targets. Upstream developer information and repository links are attribution only.

See LICENSE, THIRD_PARTY_NOTICES.md and RELEASE-REVIEW.md for dependency/asset considerations. The fork's own source is MIT; dependencies have their own licenses.
