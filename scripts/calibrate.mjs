#!/usr/bin/env node
// How well does the scoring find mcoc.gg's listed counters without being told?
//
//   node scripts/calibrate.mjs            # report the benchmark for the current weights
//   node scripts/calibrate.mjs --tune     # search weight multipliers on half the defenders, check on the other half
//
// For every defender mcoc.gg lists counters for, all champions are ranked as
// attackers with the listed-counter bonus switched off (direct: 0). The score
// is the AUC: the chance a listed counter ranks above a random other champion
// (1 = always, 0.5 = chance). Listed counters are partly built from the same
// "counters this ability" data the scoring uses, so treat this as a sanity
// check on the other signals, not proof of accuracy.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createEngine, WEIGHTS } from "../src/engine.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (f) => JSON.parse(readFileSync(join(root, "data", f), "utf8"));
const db = load("champions.json");
const lib = load("nodes.json");

const defenders = db.champions.filter((c) => (c.cb || []).length >= 2);
export function benchmark(weights, set = defenders) {
  const eng = createEngine(db, lib, { ...weights, direct: 0 });
  let auc = 0, top10 = 0, listed = 0;
  for (const D of set) {
    const counters = new Set(D.cb);
    const scores = db.champions.filter((c) => c.id !== D.id).map((c) => [c.id, eng.scoreAttack(c, { defender: D }).score]);
    const others = scores.filter(([id]) => !counters.has(id)).map(([, s]) => s);
    const ranked = [...scores].sort((a, b) => b[1] - a[1]);
    for (const [id, s] of scores) {
      if (!counters.has(id)) continue;
      listed++;
      let below = 0;
      for (const o of others) below += o < s ? 1 : o === s ? 0.5 : 0;
      auc += below / others.length;
      if (ranked.findIndex(([x]) => x === id) < 10) top10++;
    }
  }
  return { defenders: set.length, listed, auc: auc / listed, top10: top10 / listed };
}

const fmt = (r) => `AUC ${r.auc.toFixed(4)} · listed counters in the top 10: ${(r.top10 * 100).toFixed(1)}% (${r.defenders} defenders, ${r.listed} listed counters)`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const base = benchmark(WEIGHTS);
  console.log("current weights:", fmt(base));
  if (process.argv.includes("--tune")) {
    // Coordinate search over multipliers, scored on even-id defenders, checked on odd-id ones.
    const train = defenders.filter((d) => d.id % 2 === 0), test = defenders.filter((d) => d.id % 2 === 1);
    const KEYS = ["abilityCounter", "abilityCounterBig", "abilityCounterCap", "immuneDamage", "immuneControl", "immuneCap", "purifyShare", "wastedDamage", "react", "reactCap", "classEdge"];
    const STEPS = [0, 0.5, 0.75, 1, 1.5, 2];
    let w = { ...WEIGHTS };
    let best = benchmark(w, train).auc;
    for (let round = 0; round < 2; round++) {
      for (const k of KEYS) {
        let bestV = w[k];
        for (const m of STEPS) {
          const v = Math.round(WEIGHTS[k] * m * 100) / 100;
          if (v === w[k]) continue;
          const r = benchmark({ ...w, [k]: v }, train).auc;
          if (r > best + 0.0005) { best = r; bestV = v; }
        }
        w[k] = bestV;
      }
    }
    const changed = KEYS.filter((k) => w[k] !== WEIGHTS[k]).map((k) => `${k} ${WEIGHTS[k]} -> ${w[k]}`);
    console.log("tuned on half:", changed.join(", ") || "no change");
    console.log("held-out half, current:", fmt(benchmark(WEIGHTS, test)));
    console.log("held-out half, tuned:  ", fmt(benchmark(w, test)));
  }
}
