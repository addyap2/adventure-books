// Serves dist/ for the browser tests, with Vercel's clean URLs: /books/b/x serves
// dist/books/b/x.html and /books serves dist/books/index.html. Query strings are
// kept (`npx serve` drops them on its clean-URL redirect, losing ?book=).
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

export const DIST = new URL("../dist", import.meta.url).pathname;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };

async function resolveFile(pathname) {
  const base = join(DIST, normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, ""));
  for (const candidate of [base, base + ".html", join(base, "index.html")]) {
    try { if ((await stat(candidate)).isFile()) return candidate; } catch {}
  }
  return null;
}

/** Starts the server on a free port; resolves to { origin, close }. */
export async function serveDist() {
  const server = createServer(async (req, res) => {
    const file = await resolveFile(new URL(req.url, "http://x").pathname);
    if (!file) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(await readFile(file));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  server.unref(); // a failed assertion must still end the process
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
