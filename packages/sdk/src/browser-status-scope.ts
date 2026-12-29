/** Private DeskLattice opt-in status-only Browser role. No navigation or page content. */
export const scopedBrowserKind = "asterism.builtin/browser";
export function isBrowserStatusOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === value && !url.username && !url.password &&
      !url.hostname.includes("*") && !url.hostname.endsWith(".") &&
      (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"));
  } catch { return false; }
}
