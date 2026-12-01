#!/usr/bin/env node
// Builds the web page two ways:
//   web/                     page + engine + data files side by side (what gets hosted)
//   dist/aw-matchups.html    one self-contained file you can open offline or AirDrop to a phone
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, cpSync, existsSync, readdirSync, statSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const p = (...x) => join(root, ...x);

// 1. web/
rmSync(p("web"), { recursive: true, force: true });
mkdirSync(p("web", "data"), { recursive: true });
copyFileSync(p("src", "page", "index.html"), p("web", "index.html"));
copyFileSync(p("src", "page", "app.js"), p("web", "app.js"));
copyFileSync(p("src", "engine.js"), p("web", "engine.js"));
for (const f of ["champions.json", "nodes.json", "roster.json", "season.json", "abilities.json"]) if (existsSync(p("data", f))) copyFileSync(p("data", f), p("web", "data", f));
// Portraits and icons (Kabam's art via mcoc.gg) go with the hosted page only;
// the single offline file falls back to class colours.
if (existsSync(p("assets"))) cpSync(p("assets"), p("web", "assets"), { recursive: true });
// Offline install: manifest, app icons, and a service worker that caches every
// file above. Its version is a hash of them, so each change installs a fresh copy.
copyFileSync(p("src", "page", "manifest.webmanifest"), p("web", "manifest.webmanifest"));
cpSync(p("src", "page", "icons"), p("web", "icons"), { recursive: true });
const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const files = walk(p("web")).map((f) => f.slice(p("web").length + 1).split("\\").join("/")).sort();
const hash = createHash("sha256");
for (const f of files) hash.update(f).update(readFileSync(p("web", f)));
const sw = readFileSync(p("src", "page", "sw.js"), "utf8")
  .replace("__VERSION__", hash.digest("hex").slice(0, 12))
  .replace("__FILES__", JSON.stringify(["./", ...files.filter((f) => f !== "index.html").map((f) => "./" + f)]));
writeFileSync(p("web", "sw.js"), sw);

// 2. dist/ single file
const html = readFileSync(p("src", "page", "index.html"), "utf8");
const engine = readFileSync(p("src", "engine.js"), "utf8").replace(/^export /gm, "");
const app = readFileSync(p("src", "page", "app.js"), "utf8").replace(/^import .*?;\s*$/m, "");
const payload = {
  db: JSON.parse(readFileSync(p("data", "champions.json"), "utf8")),
  nodes: JSON.parse(readFileSync(p("data", "nodes.json"), "utf8")),
  roster: JSON.parse(readFileSync(p("data", "roster.json"), "utf8")),
  season: existsSync(p("data", "season.json")) ? JSON.parse(readFileSync(p("data", "season.json"), "utf8")) : null,
};
const safe = (s) => s.replace(/<\/script/gi, "<\\/script");
const inline =
  `<script>window.__AW__=${safe(JSON.stringify(payload))};</script>\n` +
  `<script type="module">\n${safe(engine)}\n${safe(app)}\n</script>`;
const out = html.replace(/^<link [^>]*data-hosted>\n/gm, "").replace(/<script type="module" src="\.\/app\.js"><\/script>/, () => inline);
if (out === html) throw new Error("app.js script tag not found in index.html");
mkdirSync(p("dist"), { recursive: true });
writeFileSync(p("dist", "aw-matchups.html"), out);
console.log(`Wrote web/ and dist/aw-matchups.html (${(out.length / 1024).toFixed(0)} KB)`);
