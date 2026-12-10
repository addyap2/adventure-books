// axe-core accessibility scan of the built site (run `npm run build` first).
// Serves dist/ itself, then checks the library, every book page, every reader
// landing page and the reading view, at phone and desktop width. Fails on any
// WCAG 2.0, 2.1 or 2.2 A/AA violation.
import { createServer } from "node:http";
import { readFile, readdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, normalize } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const AXE = require.resolve("axe-core/axe.min.js");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const DIST = new URL("../dist", import.meta.url).pathname;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };

// Static server with Vercel's clean URLs: /books/b/x serves dist/books/b/x.html,
// /books serves dist/books/index.html. The query string is kept, unlike `serve`.
async function resolveFile(pathname) {
  const base = join(DIST, normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, ""));
  for (const candidate of [base, base + ".html", join(base, "index.html")]) {
    try { if ((await stat(candidate)).isFile()) return candidate; } catch {}
  }
  return null;
}
const server = createServer(async (req, res) => {
  const file = await resolveFile(new URL(req.url, "http://x").pathname);
  if (!file) { res.writeHead(404).end("not found"); return; }
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const slugs = async dir => (await readdir(join(DIST, dir))).filter(f => f.endsWith(".html")).map(f => f.slice(0, -5)).sort();
const pages = [
  { name: "library", path: "/books" },
  ...(await slugs("books/b")).map(s => ({ name: `book page ${s}`, path: `/books/b/${s}` })),
  ...(await slugs("books/read")).map(s => ({ name: `reader landing ${s}`, path: `/books/read/${s}` })),
  { name: "reader home", path: "/books/read" },
  {
    name: "reading view",
    path: "/books/read?book=episode-01.json",
    open: async page => {
      await page.getByRole("button", { name: /Start reading/ }).click();
      await page.locator('.moment-card[data-node="1"]').waitFor();
    },
  },
  {
    name: "reading view, settings open",
    path: "/books/read?book=episode-01.json",
    open: async page => {
      await page.getByRole("button", { name: /Start reading/ }).click();
      await page.locator('.moment-card[data-node="1"]').waitFor();
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("button", { name: "Close settings" }).waitFor();
    },
  },
];

const browser = await chromium.launch();
let failures = 0;
for (const width of [375, 1280]) {
  // Reduced motion, and finished animations: axe must see settled colours, not a fade midway.
  const context = await browser.newContext({ viewport: { width, height: 812 }, reducedMotion: "reduce" });
  for (const { name, path, open } of pages) {
    const page = await context.newPage();
    try {
      const response = await page.goto(origin + path, { waitUntil: "networkidle" });
      if (!response?.ok()) throw new Error(`HTTP ${response?.status()}`);
      if (open) await open(page);
      await page.evaluate(() => Promise.all(document.getAnimations()
        .filter(a => a.effect?.getComputedTiming().endTime !== Infinity)
        .map(a => a.finished.catch(() => {}))));
      await page.addScriptTag({ path: AXE });
      const violations = await page.evaluate(tags => window.axe.run(document, { runOnly: { type: "tag", values: tags } }).then(r => r.violations), TAGS);
      if (violations.length) {
        failures++;
        console.log(`✗ ${name} at ${width}px (${path})`);
        for (const v of violations) {
          console.log(`  ${v.id} (${v.impact}): ${v.help}`);
          for (const n of v.nodes.slice(0, 5)) console.log(`    • ${n.target.join(" ")}  ${n.failureSummary?.split("\n").slice(1, 2).join("").trim() ?? ""}`);
        }
      } else {
        console.log(`✓ ${name} at ${width}px`);
      }
    } catch (error) {
      failures++;
      console.log(`✗ ${name} at ${width}px (${path}): ${error.message}`);
    }
    await page.close();
  }
  await context.close();
}
await browser.close();
server.close();
console.log(failures ? `\n${failures} page(s) with accessibility problems` : `\nAll ${pages.length * 2} scans passed`);
process.exit(failures ? 1 : 0);
