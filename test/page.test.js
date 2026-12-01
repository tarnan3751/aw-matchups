// Browser tests for the page. They need Playwright (and its Chromium); without
// it they're skipped, so `npm test` still runs everywhere.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)("playwright")); } catch { /* not installed */ }
const skip = chromium ? false : "Playwright isn't installed";

let server, base, browser;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".webp": "image/webp", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

before(async () => {
  if (skip) return;
  execFileSync(process.execPath, [join(root, "scripts", "build-page.mjs")], { stdio: "ignore" });
  const web = join(root, "web");
  server = createServer((req, res) => {
    const path = join(web, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/$/, "/index.html"));
    if (!path.startsWith(web) || !existsSync(path) || statSync(path).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" });
    res.end(readFileSync(path));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { if (browser) await browser.close(); if (server) server.close(); });

async function page(width, hash) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  const p = await ctx.newPage();
  p.errors = [];
  p.on("pageerror", (e) => p.errors.push(e.message));
  await p.goto(base + hash);
  await p.waitForSelector(".view.on");
  await p.waitForTimeout(250);
  return p;
}

test("every tab loads without errors or sideways scrolling, on a phone and a desktop", { skip }, async () => {
  for (const width of [390, 1280]) {
    const p = await page(width, "#attack");
    for (const tab of ["attack", "map", "defense", "lookup", "roster", "nodes"]) {
      await p.goto(base + "#" + tab);
      await p.waitForTimeout(250);
      const sw = await p.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(sw <= width, `${tab} at ${width}px is ${sw}px wide`);
    }
    const broken = await p.evaluate(() => [...document.images].filter((i) => i.complete && i.naturalWidth === 0).length);
    assert.equal(broken, 0, "broken images");
    assert.deepEqual(p.errors, []);
    await p.context().close();
  }
});

test("champion picker fills the defender", { skip }, async () => {
  const p = await page(1280, "#attack");
  await p.click("#clearPath");
  await p.fill("#def-0", "dark ph");
  await p.waitForSelector(".picker li[data-k]");
  await p.keyboard.press("Enter");
  await p.waitForTimeout(150);
  assert.equal(await p.inputValue("#def-0"), "Dark Phoenix");
  assert.ok(await p.locator(".team").count() > 0, "team picks appear");
  await p.context().close();
});

test("season map fills a fight from its node, and a share link carries the path", { skip }, async () => {
  const p = await page(1280, "#attack");
  await p.click("#clearPath");
  await p.selectOption("#warTier", "challenger");
  // A node with several possible defenders (node 5 in Season 71).
  const season = JSON.parse(readFileSync(join(root, "data", "season.json"), "utf8"));
  const node = String(season.maps.challenger.find((e) => e.defenders.length >= 2).node);
  await p.fill("#mn-0", node);
  await p.dispatchEvent("#mn-0", "change");
  await p.waitForTimeout(200);
  assert.ok(await p.locator('.fight[data-fight="0"] .poolpick').count() >= 2, "possible defenders shown");
  await p.locator('.fight[data-fight="0"] .poolpick').first().click();
  await p.waitForTimeout(150);
  const defender = await p.inputValue("#def-0");
  assert.ok(defender);
  const link = await p.evaluate(() => { let out = ""; navigator.clipboard.writeText = (t) => { out = t; return Promise.resolve(); }; document.getElementById("shareLink").click(); return new Promise((r) => setTimeout(() => r(out), 50)); });
  assert.match(link, /#attack\?p=/);
  const q = await page(1280, link.slice(link.indexOf("#")));
  await q.waitForTimeout(200);
  assert.equal(await q.inputValue("#def-0"), defender);
  assert.equal(await q.inputValue("#mn-0"), node);
  assert.equal(await q.inputValue("#warTier"), "challenger");
  await p.context().close(); await q.context().close();
});

test("adding champions to the roster and seeing where an effect comes from", { skip }, async () => {
  const p = await page(1280, "#roster");
  const before = await p.locator(".rcard").count();
  await p.click("#addPanel summary");
  await p.fill("#addFilter", "spider-man");
  await p.waitForTimeout(100);
  await p.locator("#addGrid button").first().click();
  await p.click("#addBtn");
  await p.waitForTimeout(150);
  assert.equal(await p.locator(".rcard").count(), before + 1);
  await p.goto(base + "#lookup");
  await p.fill("#lookupInput", "Hit-Monkey");
  await p.dispatchEvent("#lookupInput", "change");
  await p.waitForSelector(".fxb", { timeout: 5000 });
  await p.locator(".fxb").first().click();
  await p.waitForSelector(".why-src");
  assert.ok((await p.innerText(".why-src")).length > 20);
  assert.deepEqual(p.errors, []);
  await p.context().close();
});

test("installs an offline copy: after the first visit the page works with no network", { skip }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(base + "#attack");
  await p.waitForSelector(".view.on");
  await p.evaluate(() => navigator.serviceWorker.ready);
  const manifest = await p.evaluate(() => fetch(document.querySelector('link[rel="manifest"]').href).then((r) => r.json()));
  assert.equal(manifest.display, "standalone");
  await ctx.setOffline(true);
  for (const tab of ["roster", "lookup"]) {
    await p.goto(base + "#" + tab);
    await p.reload();
    await p.waitForSelector(".view.on");
    await p.waitForTimeout(400);
  }
  assert.match(await p.textContent("#meta"), /champions/);
  const portraits = await p.evaluate(() => [...document.images].filter((i) => i.src.includes("/portraits/")).map((i) => i.complete && i.naturalWidth > 0));
  assert.ok(portraits.length > 0 && portraits.every(Boolean), "portraits load from the offline copy");
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("map tab ranks the season's paths and plans one on the Attack tab", { skip }, async () => {
  const p = await page(390, "#map");
  await p.selectOption("#mapTier", "heroic");
  await p.waitForSelector(".pathcard");
  assert.equal(await p.locator(".pathcard").count(), 9);
  assert.equal(await p.locator(".bosscards .nodecard").count(), 14);
  const scores = await p.$$eval(".pathcard .pscore", (els) => els.map((e) => Number(e.textContent)));
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  const route = (await p.textContent(".pathcard .route")).split(" → ").map(Number);
  await p.click(".pathcard [data-act=planMapPath]");
  await p.waitForSelector("#v-attack.on");
  const fights = await p.evaluate(() => JSON.parse(localStorage.getItem("awm.v1")).fights.map((f) => f.mapNode));
  assert.deepEqual(fights, route);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.deepEqual(p.errors, []);
  await p.context().close();
});
