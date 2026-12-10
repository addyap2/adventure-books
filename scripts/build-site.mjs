// Builds the static site into dist/: the reader, every episode, the shared lexicon,
// and a manifest the reader uses to list episodes. No framework, no dependencies.
import { readdir, readFile, writeFile, mkdir, cp, rm } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { optimize as optimizeSvg } from "svgo";

const ROOT = new URL("..", import.meta.url).pathname;

// scan for per-section art the team has added: images/<series>/ep-NN/<id>.webp
import { existsSync } from "node:fs";
async function scanImages(series, episode) {
  const dir = join(ROOT, "images", series, `ep-${String(episode).padStart(2,"0")}`);
  if (!existsSync(dir)) return [];
  const files = await readdir(dir);
  return files.filter(f => /\.(webp|avif|png|jpe?g)$/i.test(f)).map(f => f.replace(/\.[^.]+$/, ""));
}

const CONTENT = join(ROOT, "content");
// The site is served at www.antonyaddy.com/books: the main site forwards
// /books/* here. web/ is written as if it sat at the site root; mount() moves
// every page onto /books as it's written, and the files land in dist/books.
const PREFIX = "/books";
const SITE = "https://www.antonyaddy.com";
const OUT = join(ROOT, "dist");
const DIST = join(OUT, PREFIX.slice(1));
const ROOT_PATHS = /(["'`(])\/(?=(?:fonts\/|read\.html|read\/|b\/|cover-|og-|manifest\.json|app\.webmanifest|sw\.js|icon-|icon\.svg|scenes\/|illustrations\/|images\/|dict\/|gist\/|visual-polish\.css|reference-reader\.css|book-pages\.css|book-view\.css|favicon\.svg))/g;
const mount = (text) => text
  .replace('<base href="/">', `<base href="${PREFIX}/">`)
  .replace(/https:\/\/books\.antonyaddy\.com\/(?=["'#])/g, `${SITE}${PREFIX}`)
  .replace(/https:\/\/books\.antonyaddy\.com\//g, `${SITE}${PREFIX}/`)
  .replace(/https:\/\/books\.antonyaddy\.com/g, SITE)
  .replace(ROOT_PATHS, `$1${PREFIX}/`)
  .replace(/href="\/"/g, `href="${PREFIX}"`)
  .replace("fetch('/'+ep.file)", `fetch('${PREFIX}/'+ep.file)`);
// Inline <script> blocks move into content-hashed files under /books/js, so
// the Content-Security-Policy can stay at script-src 'self' with no hashes to
// maintain. Order and blocking behaviour are unchanged: a plain
// <script src> runs at the same point in parsing as the inline block did.
const externalizeScripts = async (html) => {
  await mkdir(join(DIST, "js"), { recursive: true });
  const out = [];
  let last = 0;
  for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    const name = createHash("sha256").update(m[1]).digest("hex").slice(0, 12) + ".js";
    await writeFile(join(DIST, "js", name), m[1]);
    out.push(html.slice(last, m.index), `<script src="${PREFIX}/js/${name}"></script>`);
    last = m.index + m[0].length;
  }
  return out.join("") + html.slice(last);
};
const writeHtml = async (to, html) => writeFile(to, await externalizeScripts(mount(html)));
const mountFile = async (from, to) => writeHtml(to, await readFile(from, "utf8"));
const catalog = JSON.parse(await readFile(join(ROOT, "web", "illustrations", "catalog.json"), "utf8"));
for (const [slug, art] of Object.entries(catalog)) {
  const assets = [art.cover, art.social, ...Object.values(art.scenes || {}), ...Object.values(art.endings || {})];
  for (const asset of new Set(assets)) {
    if (!asset?.startsWith("/") || !existsSync(join(ROOT, "web", asset.slice(1))))
      throw new Error(`Missing collection artwork for ${slug}: ${asset}`);
  }
}

await rm(OUT, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });
// English Reading Adventures: the library is the root; each book has its own page; the reader app is /read.html
await mountFile(join(ROOT, "web", "library.html"), join(DIST, "index.html"));    // / — the English Reading Adventures library (cards from manifest)
await mountFile(join(ROOT, "web", "index.html"), join(DIST, "read.html"));       // the reader app
await cp(join(ROOT, "web", "favicon.svg"), join(DIST, "favicon.svg"));
// PWA: offline service worker, installable manifest, and app icons.
await cp(join(ROOT, "web", "sw.js"), join(DIST, "sw.js"));
await cp(join(ROOT, "web", "icon.svg"), join(DIST, "icon.svg"));
await cp(join(ROOT, "web", "icon-192.png"), join(DIST, "icon-192.png"));
await cp(join(ROOT, "web", "icon-512.png"), join(DIST, "icon-512.png"));
await writeFile(join(DIST, "app.webmanifest"), JSON.stringify({
  name: "English Reading Adventures",
  short_name: "Reading",
  description: "Interactive stories for English learners — read, make choices, find your own ending.",
  start_url: `${PREFIX}/read.html`,
  scope: `${PREFIX}/`,
  display: "standalone",
  orientation: "portrait",
  background_color: "#17130d",
  theme_color: "#17130d",
  icons: [
    { src: `${PREFIX}/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any maskable" },
    { src: `${PREFIX}/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any maskable" },
    { src: `${PREFIX}/icon.svg`, sizes: "any", type: "image/svg+xml" },
  ],
}, null, 2));
await cp(join(ROOT, "web", "fonts"), join(DIST, "fonts"), { recursive: true });
await cp(join(ROOT, "web", "visual-polish.css"), join(DIST, "visual-polish.css"));
await cp(join(ROOT, "web", "reference-reader.css"), join(DIST, "reference-reader.css"));
await cp(join(ROOT, "web", "book-pages.css"), join(DIST, "book-pages.css"));
await cp(join(ROOT, "web", "book-view.css"), join(DIST, "book-view.css"));
await cp(join(ROOT, "web", "cover-station.svg"), join(DIST, "cover-station.svg"));
await cp(join(ROOT, "web", "scenes"), join(DIST, "scenes"), { recursive: true });
await cp(join(ROOT, "web", "illustrations"), join(DIST, "illustrations"), { recursive: true });
// Minify the delivered scene SVGs (source art in web/ is left untouched).
{
  const dir = join(DIST, "illustrations");
  let before = 0, after = 0, n = 0;
  for (const f of (await readdir(dir)).filter(f => f.endsWith(".svg"))) {
    const src = await readFile(join(dir, f), "utf8");
    const { data } = optimizeSvg(src, { multipass: true, plugins: ["preset-default"] });
    before += src.length; after += data.length; n++;
    await writeFile(join(dir, f), data);
  }
  console.log(`Minified ${n} scene SVGs: ${(before/1024|0)}K → ${(after/1024|0)}K`);
}
// Sharing cards and legacy covers are prebuilt and committed. The collection
// cards are regenerated with npm run build:social, independently of deployment.
for (const f of await readdir(join(ROOT, "web"))) {
  if (/^(og|cover).*\.png$/.test(f)) await cp(join(ROOT, "web", f), join(DIST, f));
}
// copy the art folder if the team has added any images
try { await cp(join(ROOT, "images"), join(DIST, "images"), { recursive: true }); console.log("Copied images/"); } catch { /* no images yet — placeholders show */ }
// copy the coverage dictionaries (dict/<lang>.json), lazy-loaded per language by the reader
try { await cp(join(CONTENT, "dict"), join(DIST, "dict"), { recursive: true }); console.log("Copied dict/"); } catch { /* no coverage dict yet */ }
// copy the per-passage gists (gist/<lang>.json), the on-demand "meaning" fallback
try { await cp(join(CONTENT, "gist"), join(DIST, "gist"), { recursive: true }); console.log("Copied gist/"); } catch { /* no gists yet */ }

const files = (await readdir(CONTENT)).filter(f => f.endsWith(".json"));
const episodes = [];

for (const f of files) {
  const raw = await readFile(join(CONTENT, f), "utf8");
  const json = JSON.parse(raw);
  await writeFile(join(DIST, f), raw);
  if (!json.nodes) continue;                       // the lexicon, not an episode
  episodes.push({
    file: f,
    slug: json.slug ?? f.replace(/\.json$/, ""),
    episode: json.episode ?? 0,
    series: json.series ?? "",
    title: json.title ?? f,
    blurb: json.blurb ?? "",
    levels: json.levels ?? [],
    art: catalog[json.slug] ?? null,
    identity: json.identity ?? null,          // palette + cover, so the library card can skin itself
    paragraphs: json.nodes.length,
    endings: json.nodes.filter(n => n.ending).length,
    images: await scanImages(json.series, json.episode),
  });
}
episodes.sort((a, b) => a.episode - b.episode);

const manifest = {
  series: episodes[0]?.file ? JSON.parse(await readFile(join(CONTENT, episodes[0].file), "utf8")).series : "",
  lexicon: "lexicon.json",
  episodes,
};
await writeFile(join(DIST, "manifest.json"), mount(JSON.stringify(manifest, null, 2)));

// Prerender each book's introduction and reader entry with its own content and metadata.
// Client JavaScript then adds language selection and the interactive reading experience.
const BASE = "https://books.antonyaddy.com";
const tmpl = await readFile(join(ROOT, "web", "book.html"), "utf8");
const attr = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const htmlText = (s) => attr(s).replace(/>/g, "&gt;");
const readerTmpl = await readFile(join(ROOT, "web", "index.html"), "utf8");
// The introduction's language picker, written into the page so the hero has its
// final height on first paint. book.html's buildLangPick() rebuilds the same
// markup and wires the clicks; keep the two in step.
const LANG_NAMES = { en: "English", fr: "Français", es: "Español", pt: "Português", it: "Italiano", de: "Deutsch", ru: "Русский", ar: "العربية", zh: "中文" };
const GLOBE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="9.2"/><path d="M2.8 12h18.4M12 2.8c2.6 2.8 2.6 15.6 0 18.4M12 2.8c-2.6 2.8-2.6 15.6 0 18.4"/></svg>';
const bookLangPick = (line = {}) =>
  '<button type="button" class="langpick-toggle" aria-expanded="false" aria-controls="bookLanguageOptions"><span>Read this introduction in your language</span><span aria-hidden="true">⌄</span></button>' +
  `<div class="langpick-options" id="bookLanguageOptions"><span class="lp-lbl">${GLOBE}<span>View this introduction in</span></span>` +
  Object.entries(LANG_NAMES).filter(([code]) => line[code]).map(([code, name]) =>
    `<button type="button" dir="${code === "ar" ? "rtl" : "ltr"}" aria-pressed="${code === "en"}" data-code="${code}"${code === "en" ? ' class="on"' : ""}>${name}</button>`).join("") +
  "</div>";
// The image renderIntro() in index.html puts on the reader's opening cover; keep in step.
const readerCover = (e) => e.art?.cover || (e.series === "new-city" ? "/cover-station.svg" : `/cover-${encodeURIComponent(e.slug)}.png`);
// three.js and its bloom passes only draw the procedural night scene, which a
// book with its own cover never shows (book.html boot() returns early on .has-art).
const THREE_SCRIPTS = /<!-- postprocessing[\s\S]*?-->\s*|<script src="https:\/\/(?:cdnjs\.cloudflare\.com\/ajax\/libs\/three\.js|cdn\.jsdelivr\.net\/npm\/three@)[^"]*"><\/script>\s*/g;
await mkdir(join(DIST, "b"), { recursive: true });
await mkdir(join(DIST, "read"), { recursive: true });
for (const e of episodes) {
  const book = JSON.parse(await readFile(join(CONTENT, e.file), "utf8"));
  const desc = e.blurb || "An interactive story for English learners — you choose what happens.";
  const url = `${BASE}/b/${e.slug}`;
  const og = BASE + (e.art?.social || `/og-${e.slug}.png`);
  const coverAlt = e.art?.alt || e.identity?.cover?.alt || `${e.title} cover artwork.`;
  let html = tmpl
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${attr(e.title)} — an interactive story</title>`)
    .replace(/(<meta name="description" content=")[^"]*(">)/, `$1${attr(desc)}$2`)
    .replace(/(<link rel="canonical" href=")[^"]*(">)/, `$1${url}$2`)
    .replace(/(<meta property="og:url" content=")[^"]*(">)/, `$1${url}$2`)
    .replace(/(<meta property="og:title" content=")[^"]*(">)/, `$1${attr(e.title)} — an interactive story$2`)
    .replace(/(<meta property="og:description" content=")[^"]*(">)/, `$1${attr(desc)}$2`)
    .replace(/(<meta property="og:image" content=")[^"]*(">)/, `$1${og}$2`)
    .replace(/(<meta property="og:image:alt" content=")[^"]*(">)/, `$1${attr(coverAlt)}$2`)
    .replace(/(<meta name="twitter:title" content=")[^"]*(">)/, `$1${attr(e.title)} — an interactive story$2`)
    .replace(/(<meta name="twitter:description" content=")[^"]*(">)/, `$1${attr(desc)}$2`)
    .replace(/(<meta name="twitter:image" content=")[^"]*(">)/, `$1${og}$2`)
    .replace(/<body>/, `<body>\n<script>window.__WM_BOOK=${JSON.stringify({ slug: e.slug, file: e.file, art: e.art })}</script>`);
  // Keep the first painted page specific to this book, including with JavaScript disabled.
  // The hydration script remains after this boundary and can still enhance the page.
  const boundary = html.indexOf('<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js');
  if (boundary < 0) throw new Error("Book template script boundary missing");
  let body = html.slice(0, boundary);
  let scripts = html.slice(boundary);
  const headline = htmlText(book.identity?.hero?.line?.en || e.title);
  const sub = htmlText(book.identity?.hero?.sub || "A story where you are the hero — and every choice turns you to a new page.");
  // Same rule as loadBook() in book.html, so long headlines get their smaller size on first paint.
  const longHeadline = (book.identity?.hero?.line?.en || e.title).length > 75;
  body = body
    .replace('<h1 class="lede">', longHeadline ? '<h1 class="lede long">' : '<h1 class="lede">')
    .replace(/(<span class="sr-only">)[^<]*(<\/span>)/, `$1${headline}$2`)
    .replace(/(<span class="morph" aria-hidden="true" id="morph">)[^<]*(<\/span>)/, `$1${headline}$2`)
    .replace(/(<p class="sub">)[\s\S]*?(<\/p>)/, `$1${sub}$2`)
    .replace('<div class="langpick" id="bookLangPick" role="group" aria-label="Show this introduction in your language"></div>',
      `<div class="langpick" id="bookLangPick" role="group" aria-label="Show this introduction in your language">${bookLangPick(book.identity?.hero?.line)}</div>`)
    .replace('<span class="langcode" id="langcode" aria-hidden="true"></span>', '<span class="langcode" id="langcode" aria-hidden="true" style="display:none"></span>')
    // Clean reader URLs: vercel.json redirects /read/<slug>.html to /read/<slug>.
    .replaceAll('/read.html?book=episode-01.json&amp;', `/read/${e.slug}?`)
    .replaceAll('/read.html?book=episode-01.json', `/read/${e.slug}`)
    .replace('href="/read.html"', `href="/read/${e.slug}"`);
  const cover = e.art?.cover || `/cover-${e.slug}.png`;
  if (existsSync(join(ROOT, "web", cover.slice(1)))) {
    const focal = e.art?.focal || e.identity?.cover?.focal || "center";
    scripts = scripts.replace(THREE_SCRIPTS, "");
    body = body.replace('class="stage" id="stage"', 'class="stage has-art" id="stage"')
      .replace('id="art" data-depth="0.05" aria-hidden="true"',
        `id="art" data-depth="0.05" aria-hidden="true" style="background-image:url('${attr(cover)}');background-position:${attr(focal)}"`);
  }
  if (e.slug !== "the-address") {
    body = body
      .replace('Not a course. A city you <em>find your way</em> through.', 'Not a course. A world you <em>choose your way</em> through.')
      .replace(/(<p class="body reveal d2">)[\s\S]*?(<\/p>)/,
        `$1${htmlText(desc)} What you do next is yours to choose — and the English bends to your level while you read.$2`)
      .replace('Branching sections, twelve endings to find. Read it again and the night goes differently.',
        'Branching sections, twelve endings to find. Read it again and the story goes differently.')
      .replace('The train has gone. The city is <em>yours</em> to read.',
        'The story begins. The next choice is <em>yours</em>.');
  }
  html = body + scripts;
  await writeHtml(join(DIST, "b", `${e.slug}.html`), html);

  // The reader is the JS app for the story; its canonical (and matching og:url)
  // point at the /b/<slug> landing page, so search/social signals consolidate on
  // one indexable URL per book instead of splitting across /b and /read.
  const reader = readerTmpl
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${attr(e.title)} — English Reading Adventures</title>`)
    .replace(/(<meta name="description" content=")[^"]*(">)/, `$1${attr(desc)}$2`)
    .replace(/(<link rel="canonical" href=")[^"]*(">)/, `$1${url}$2`)
    .replace(/(<meta property="og:url" content=")[^"]*(">)/, `$1${url}$2`)
    .replace(/(<meta property="og:title" content=")[^"]*(">)/, `$1${attr(e.title)} — English Reading Adventures$2`)
    .replace(/(<meta property="og:description" content=")[^"]*(">)/, `$1${attr(desc)}$2`)
    .replace(/(<meta property="og:image" content=")[^"]*(">)/, `$1${og}$2`)
    .replace(/(<meta property="og:image:alt" content=")[^"]*(">)/, `$1${attr(coverAlt)}$2`)
    .replace(/(<meta name="twitter:title" content=")[^"]*(">)/, `$1${attr(e.title)} — English Reading Adventures$2`)
    .replace(/(<meta name="twitter:description" content=")[^"]*(">)/, `$1${attr(desc)}$2`)
    .replace(/(<meta name="twitter:image" content=")[^"]*(">)/, `$1${og}$2`)
    .replace(/<body>/, `<body>\n<script>window.__WM_READER_BOOK=${JSON.stringify(e.file)}</script>`)
    // boot() fetches manifest → lexicon → episode one after another before the cover
    // can paint; start all four downloads with the HTML instead. URLs must match the
    // fetches exactly (relative to <base href="/books/">), and as="fetch" needs crossorigin.
    .replace("</head>", [
      `<link rel="preload" href="${PREFIX}/manifest.json" as="fetch" crossorigin>`,
      `<link rel="preload" href="${PREFIX}/${manifest.lexicon}" as="fetch" crossorigin>`,
      `<link rel="preload" href="${PREFIX}/${e.file}" as="fetch" crossorigin>`,
      `<link rel="preload" href="${attr(readerCover(e))}" as="image">`,
      "</head>"].join("\n"));
  await writeHtml(join(DIST, "read", `${e.slug}.html`), reader);
}

// SEO: a sitemap of the library + every book page, and a robots.txt pointing to it.
// lastmod reflects when each page's own inputs last changed (git commit date),
// not the build time — a sitemap that stamps "today" on everything every deploy
// teaches crawlers to ignore the signal. ISO dates sort lexicographically, so
// `>` picks the most recent; git-less build envs fall back to today.
const today = new Date().toISOString().slice(0, 10);
const gitDate = (paths) => {
  let latest = "";
  for (const p of paths) {
    try {
      const d = execFileSync("git", ["log", "-1", "--format=%cs", "--", p],
        { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
      if (d && d > latest) latest = d;
    } catch { /* unreadable path or no git — skip */ }
  }
  return latest || today;
};
// a book's landing page is rendered from its episode JSON + cover/og art + the
// shared book.html template; the homepage lists every book from library.html.
const bookDate = (e) => gitDate([
  `content/${e.file}`, `web${e.art?.cover || `/cover-${e.slug}.png`}`,
  `web${e.art?.social || `/og-${e.slug}.png`}`, "web/illustrations/catalog.json", "web/book.html",
]);
const homeDate = gitDate([
  "web/library.html",
  ...episodes.map(e => `content/${e.file}`),
  ...episodes.map(e => `web${e.art?.cover || `/cover-${e.slug}.png`}`),
  "web/illustrations/catalog.json",
]);
const urls = [
  { loc: "", lastmod: homeDate },
  ...episodes.map(e => ({ loc: `/b/${e.slug}`, lastmod: bookDate(e) })),
];
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  urls.map(u => `  <url><loc>${SITE}${PREFIX}${u.loc}</loc><lastmod>${u.lastmod}</lastmod></url>`).join("\n") +
  `\n</urlset>\n`;
await writeFile(join(DIST, "sitemap.xml"), sitemap);
await writeFile(join(OUT, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}${PREFIX}/sitemap.xml\n`);
console.log("Wrote sitemap.xml + robots.txt");

console.log(`Built ${episodes.length} episode(s) into dist/`);
for (const e of episodes) {
  console.log(`  ep ${e.episode}: ${e.title} — ${e.paragraphs} paragraphs, ${e.endings} endings, ${e.levels.join("/")}`);
}
