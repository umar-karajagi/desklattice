/** Initial navigation permits HTTPS and local synthetic HTTP only. */
export function isAllowedBrowserUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return !url.username && !url.password && (url.protocol === "https:" ||
      (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")));
  } catch { return false; }
}
