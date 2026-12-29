import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { browserProfilePartition, BrowserProfileRegistry } from "./profile-partitions.ts";

describe("private browser profiles", () => {
  it("isolates equal card IDs across sessions and different cards in the same session", () => {
    const names = [browserProfilePartition("s1", "a"), browserProfilePartition("s1", "b"), browserProfilePartition("s2", "a")];
    expect(new Set(names).size).toBe(3);
    expect(names.every(name => /^card-[a-f0-9]{56}$/.test(name))).toBe(true);
    expect(browserProfilePartition("s1", "a")).toBe(names[0]);
  });
  it("rejects missing identity and avoids unsafe names", () => {
    expect(() => browserProfilePartition("", "x")).toThrow();
    expect(browserProfilePartition("../shared", "../x")).toMatch(/^card-[a-f0-9]{56}$/);
  });
  it("records only distinct scoped profiles durably in the plugin database", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const first = new BrowserProfileRegistry(db);
      first.register("s1", "a");
      first.register("s1", "a");
      first.register("s2", "a");
      expect(new BrowserProfileRegistry(db).list()).toHaveLength(2);
      db.exec("INSERT INTO desklattice_browser_profiles VALUES ('shared')");
      expect(() => first.list()).toThrow();
    } finally { db.close(); }
  });
});
