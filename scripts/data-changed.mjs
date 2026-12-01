#!/usr/bin/env node
// After a refresh: undo changes to data/*.json that only moved a timestamp, then
// say whether anything in data/ or assets/ really changed. Used by the scheduled
// refresh so it only commits when mcoc.gg, Kabam or the wiki changed something.
//
//   node scripts/data-changed.mjs [paths...]     # default: data assets
//
// Prints "changed" or "unchanged", and sets changed=true/false in $GITHUB_OUTPUT.
import { execFileSync } from "node:child_process";
import { readFileSync, appendFileSync } from "node:fs";

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const paths = process.argv.slice(2).length ? process.argv.slice(2) : ["data", "assets"];
const strip = (o) => {
  if (o && typeof o === "object") {
    delete o.builtAt;
    if (o.meta) { delete o.meta.builtAt; delete o.meta.exportedAt; }
  }
  return JSON.stringify(o);
};

for (const line of git("status", "--porcelain", "--", ...paths).split("\n").filter(Boolean)) {
  const file = line.slice(3);
  if (!line.startsWith(" M") || !file.endsWith(".json")) continue;
  let before;
  try { before = JSON.parse(git("show", `HEAD:${file}`)); } catch { continue; }
  const after = JSON.parse(readFileSync(file, "utf8"));
  if (strip(before) === strip(after)) { git("checkout", "--", file); console.log(`${file}: only timestamps changed, kept as it was`); }
}

const left = git("status", "--porcelain", "--", ...paths).trim();
if (left) console.log(left);
console.log(left ? "changed" : "unchanged");
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${left ? "true" : "false"}\n`);
