#!/usr/bin/env node
/**
 * Isolated localhost-only acceptance harness server for Windows 11 local verification.
 * Binds strictly to 127.0.0.1 and serves tests/mock-window-harness/mock-app.html.
 * Never connects to external services or personal accounts.
 */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, "mock-app.html"), "utf-8");
const port = Number(process.env.DeskLattice_HARNESS_PORT || 18421);

const server = createServer((req, res) => {
  if (req.url === "/" || req.url === "/mock-app.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(html);
    return;
  }
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("Not found");
});

server.listen(port, "127.0.0.1", () => {
  console.log(`DeskLattice isolated mock harness listening on http://127.0.0.1:${port}/mock-app.html`);
});
