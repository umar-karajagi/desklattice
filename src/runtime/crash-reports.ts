/** No utility crash-report transmission; local startup logging is separate. */
export function utilityCrashReports(_stage: "runtime" | "preparation") {
  return async (_error: unknown): Promise<void> => {};
}
