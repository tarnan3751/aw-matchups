#!/usr/bin/env node
// Some of mcoc.gg's effect icons are traced artwork, up to 1 MB of SVG paths.
// This renders any icon over 20 KB to a 64x64 PNG with a headless browser (needs
// Playwright: `npm i -g playwright` or an install that already has it), and
// deletes the heavy SVG. build-data then points those effects at the PNG.
//
//   node scripts/shrink-icons.mjs
import { readdirSync, statSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "assets", "icons");
const heavy = readdirSync(dir).filter((f) => f.endsWith(".svg") && statSync(join(dir, f)).size > 20000);
if (!heavy.length) { console.log("No heavy icons."); process.exit(0); }
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch { console.error("Playwright isn't installed; can't render icons."); process.exit(1); }
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 64, height: 64 }, deviceScaleFactor: 1 });
let saved = 0;
for (const f of heavy) {
  const svg = readFileSync(join(dir, f), "utf8");
  await page.setContent(`<html><body style="margin:0;background:transparent"><img id="i" style="width:64px;height:64px;display:block" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"></body></html>`);
  await page.waitForFunction(() => document.getElementById("i").complete);
  const png = await page.locator("#i").screenshot({ omitBackground: true });
  const before = statSync(join(dir, f)).size;
  writeFileSync(join(dir, f.replace(/\.svg$/, ".png")), png);
  unlinkSync(join(dir, f));
  saved += before - png.length;
}
await browser.close();
console.log(`Rendered ${heavy.length} heavy icons to PNG, saving ${(saved / 1048576).toFixed(1)} MB.`);
