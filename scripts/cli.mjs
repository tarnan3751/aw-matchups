#!/usr/bin/env node
// Terminal front end for the engine.
//
//   npm run cli -- attack "Dark Phoenix" [--node regen] [--grant Unstoppable] [--all] [--tactic AW19] [--def-tactic AW18]
//   npm run cli -- path "Hyperion@power-gain" "Dark Phoenix" "Medusa@evade+boss" [--team 3] [--path-node stun-on-attacker]
//     +boss / +mini on a fight makes it count double / one and a half times; --path-node applies a node to every fight;
//     teammates' synergies count unless --no-synergies
//   npm run cli -- defense [--count 5] [--tactic AW27]
//   npm run cli -- lookup "Hit-Monkey"
//   npm run cli -- map heroic [--team 3]           every path of the season map ranked for the roster, then the islands and boss
//   npm run cli -- nodes
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createEngine, seasonNodes, seasonBans } from "../src/engine.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (f) => JSON.parse(readFileSync(join(root, "data", f), "utf8"));
const season = (() => { try { return load("season.json"); } catch { return null; } })();
const lib = load("nodes.json");
const eng = createEngine(load("champions.json"), { ...lib, nodes: [...lib.nodes, ...seasonNodes(season)] });
const roster = load("roster.json").champions;

const [cmd, ...rest] = process.argv.slice(2);
const flags = {}, args = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith("--")) {
    const k = rest[i].slice(2);
    const v = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[++i] : true;
    (flags[k] ||= []).push(v);
  } else args.push(rest[i]);
}
const one = (k, d) => (flags[k] ? flags[k][0] : d);
const tactic = (k) => (flags[k] || []).filter((x) => x !== true);
const sign = (n) => (n > 0 ? "+" : "") + Math.round(n);
const why = (r, n = 4) => r.reasons.slice(0, n).map((x) => `${sign(x.pts)} ${x.text}`).join("; ");

const FIGHT_WEIGHTS = { boss: 2, mini: 1.5, miniboss: 1.5 };
function fightFrom(spec, extraNodes = [], grants = []) {
  const [body, ...mods] = spec.split("+");
  const [name, ...nodeIds] = body.split("@");
  const c = name ? eng.findChampion(name) : null;
  if (name && !c) throw new Error(`No champion matches "${name}"`);
  const fight = { defender: c ? c.n : null, nodes: [...nodeIds, ...extraNodes], grants };
  for (const m of mods) {
    if (!FIGHT_WEIGHTS[m.toLowerCase()]) throw new Error(`Unknown fight modifier "+${m}" (use +boss or +mini)`);
    fight.weight = FIGHT_WEIGHTS[m.toLowerCase()];
  }
  return fight;
}

switch (cmd) {
  case "attack": {
    const fight = fightFrom(args[0] || "", [...tactic("node"), ...tactic("path-node")], tactic("grant"));
    const list = eng.rankAttackers(flags.all ? null : roster, fight, { attackerTactics: tactic("tactic"), defenderTactics: tactic("def-tactic") }).slice(0, Number(one("top", 10)));
    console.log(`vs ${fight.defender || "(node only)"}${fight.nodes.length ? " on " + fight.nodes.join(", ") : ""}`);
    if (fight.defender) console.log(`mcoc.gg counters: ${eng.describe(fight.defender).counteredBy.join(", ") || "none listed"}\n`);
    for (const r of list) console.log(`${String(Math.round(r.score)).padStart(4)}  ${r.champion.n.padEnd(30)} ${why(r)}`);
    break;
  }
  case "path": {
    const fights = args.map((a) => fightFrom(a));
    const plan = eng.planPath(roster, fights, { teamSize: Number(one("team", 3)), attackerTactics: tactic("tactic"), defenderTactics: tactic("def-tactic"), locked: tactic("lock"), excluded: tactic("skip"), pathNodes: tactic("path-node"), synergies: !flags["no-synergies"] });
    for (const t of plan.teams) {
      console.log(`${Math.round(t.score)}  ${t.members.map((m) => m.champ.n).join(" / ")}`);
      for (const x of t.synergies || []) console.log(`      synergy ${x.name}: ${x.champion} gets ${x.grants} (with ${x.with.join(", ")})`);
      for (const a of t.assign) {
        const f = plan.fights[a.fight];
        const label = (f.defender || "node") + (f.weight > 1 ? (f.weight >= 2 ? " (boss)" : " (mini)") : "");
        const gaps = a.gaps.length ? `  doesn't answer: ${a.gaps.map((g) => g.label + (g.others.length ? ` [${g.others.join(", ")} does]` : "")).join("; ")}` : "";
        console.log(`      ${label.padEnd(30)} -> ${plan.entries[a.index].champ.n} (${Math.round(a.result.score)})${gaps}`);
      }
    }
    break;
  }
  case "defense": {
    const res = eng.planDefense(roster, { count: Number(one("count", 5)), nodes: tactic("node"), defenderTactics: tactic("tactic") });
    for (const p of res.placements) console.log(`${String(Math.round(p.result.score)).padStart(4)}  ${p.entry.champ.n.padEnd(30)} ${why(p.result, 3)}`);
    break;
  }
  case "lookup": {
    const d = eng.describe(args.join(" "));
    console.log(JSON.stringify({ ...d, champion: d.champion.n }, null, 2));
    break;
  }
  case "map": {
    const tier = args[0] || "heroic";
    if (!season || !season.maps[tier]) { console.log(`No season map for "${tier}". Tiers: ${Object.keys(season?.maps || {}).join(", ")}`); break; }
    const opts = { excluded: [...tactic("skip"), ...seasonBans(season, tier)], attackerTactics: tactic("tactic"), defenderTactics: tactic("def-tactic") };
    const rated = eng.rateMap(season, tier, roster, opts);
    const paths = eng.rankMapPaths(season, tier, roster, rated, { ...opts, teamSize: Number(one("team", 3)), synergies: !flags["no-synergies"] });
    console.log(`Season ${season.season}, ${tier}: paths ranked by average fight score for your best team\n`);
    for (const p of paths) {
      const open = p.open.length ? `  (player-placed: ${p.open.join(", ")})` : "";
      console.log(`${String(Math.round(p.perFight ?? 0)).padStart(4)}  path ${p.path}: ${p.nodes.join(" > ")}  ${p.team ? p.team.members.map((m) => m.champ.n).join(" / ") : "no team"}${open}`);
    }
    console.log("");
    for (const r of rated.filter((x) => x.group)) {
      const vs = r.picks.length ? r.picks.map((x) => `${x.defender.n} -> ${x.top[0]?.champion.n} (${Math.round(x.top[0]?.score ?? 0)})`).join("; ") : `player-placed; for the node alone: ${r.open.map((x) => x.champion.n).join(", ")}`;
      console.log(`node ${String(r.node).padEnd(3)} ${r.group.padEnd(26)} ${vs}`);
    }
    break;
  }
  case "nodes":
    for (const n of eng.nodeLibrary.nodes) console.log(`${n.id.padEnd(26)} ${n.name}`);
    for (const [tag, t] of Object.entries(eng.db.tactics || {})) console.log(`${tag.padEnd(26)} ${t.n} (${t.side} tactic)`);
    break;
  default:
    console.log("Commands: attack, path, map, defense, lookup, nodes. See the comment at the top of scripts/cli.mjs.");
}
