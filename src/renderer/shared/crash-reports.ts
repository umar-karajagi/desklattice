/** Crash reporting is intentionally unavailable in DeskLattice. */
export function startCrashReports(): void {}
export function captureInterfaceFailure(_stage: "startup" | "render", _error: unknown): void {}
