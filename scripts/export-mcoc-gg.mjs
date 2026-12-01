#!/usr/bin/env node
// Headless version of scripts/export-mcoc-gg.js, for the scheduled refresh:
// opens mcoc.gg in Playwright's Chromium, waits for its data to load, and
// writes raw/mcoc-gg-data-YYYY-MM-DD.json.
//
//   node scripts/export-mcoc-gg.mjs
//
// Needs Playwright (npm i --no-save playwright && npx playwright install chromium).
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(import.meta.url)("playwright");

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ userAgent: "aw-matchups data refresh (https://github.com/tarnan3751/aw-matchups)" });
  await page.goto("https://mcoc.gg/", { waitUntil: "domcontentloaded", timeout: 90000 });
  // mcoc.gg loads its tables one after another; wait until every one the build uses has arrived.
  const NEEDED = ["data_champions", "data_class", "data_ability", "data_immune", "data_tags", "data_synergy", "data_content", "data_ranks"];
  await page.waitForFunction((keys) => window._mcoc && keys.every((k) => Array.isArray(window._mcoc[k]) && window._mcoc[k].length > 0), NEEDED, { timeout: 180000, polling: 500 });
  await page.waitForLoadState("networkidle", { timeout: 60000 }).catch(() => {});
  // Same fields as the console script: every data_* array, plus the immunity filter's source.
  const out = await page.evaluate(() => {
    const m = window._mcoc;
    const o = { source: "https://mcoc.gg", site_version: m.v, exported_at: new Date().toISOString() };
    for (const k of Object.keys(m)) if (k.startsWith("data_") && k !== "data_filtered") o[k] = m[k];
    if (typeof m.filterImmunity === "function") o.immunity_rules_js = String(m.filterImmunity);
    return o;
  });
  const empty = Object.keys(out).filter((k) => k.startsWith("data_") && Array.isArray(out[k]) && !out[k].length);
  if (empty.length) console.warn(`Empty on mcoc.gg right now: ${empty.join(", ")}`);
  if (!out.immunity_rules_js) throw new Error("mcoc.gg's immunity filter wasn't found; the site may have changed.");
  mkdirSync(join(root, "raw"), { recursive: true });
  const file = join(root, "raw", `mcoc-gg-data-${out.exported_at.slice(0, 10)}.json`);
  writeFileSync(file, JSON.stringify(out));
  console.log(`Exported ${out.data_champions.length} champions (site version ${out.site_version}) to ${file.slice(root.length + 1)}`);
} finally {
  await browser.close();
}
