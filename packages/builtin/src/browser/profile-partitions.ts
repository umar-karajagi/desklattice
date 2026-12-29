import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** Stable, bounded partition names scoped to one resource in one session. No shared fallback. */
export function browserProfilePartition(sessionId: string, resourceId: string): string {
  if (!sessionId || !resourceId) throw new Error("Missing browser resource identity");
  return "card-" + createHash("sha256").update(JSON.stringify([sessionId, resourceId])).digest("hex").slice(0, 56);
}

/** Persist only non-secret partition names so storage reporting/clearing survives app restart. */
export class BrowserProfileRegistry {
  constructor(private readonly db: DatabaseSync) {
    db.exec("CREATE TABLE IF NOT EXISTS desklattice_browser_profiles (partition TEXT PRIMARY KEY NOT NULL)");
  }
  register(sessionId: string, resourceId: string): string {
    const partition = browserProfilePartition(sessionId, resourceId);
    this.db.prepare("INSERT OR IGNORE INTO desklattice_browser_profiles (partition) VALUES (?)").run(partition);
    return partition;
  }
  list(): string[] {
    return this.db.prepare("SELECT partition FROM desklattice_browser_profiles ORDER BY partition").all().map(row => {
      if (typeof row.partition !== "string" || !/^card-[a-f0-9]{56}$/.test(row.partition)) throw new Error("Invalid browser profile registry entry");
      return row.partition;
    });
  }
}
