import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createEngine } from "../src/engine.js";

const load = (f) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url)));
const db = load("champions.json");
const nodes = load("nodes.json");
const roster = load("roster.json").champions;
const eng = createEngine(db, nodes);

test("every roster name resolves to a champion", () => {
  for (const r of roster) assert.ok(eng.findChampion(r.name), r.name);
});

test("name lookup handles case, punctuation and aliases", () => {
  assert.equal(eng.findChampion("hit monkey").n, "Hit-Monkey");
  assert.equal(eng.findChampion("BPCW").n, "Black Panther (Civil War)");
});

test("mcoc.gg's listed counter gets the direct-counter bonus", () => {
  const r = eng.scoreAttack("Agatha Harkness", { defender: "Dark Phoenix" });
  assert.ok(r.reasons.some((x) => x.kind === "direct"));
  const top = eng.rankAttackers(roster, { defender: "Dark Phoenix" })[0];
  assert.ok(eng.describe("Dark Phoenix").counteredBy.includes(top.champion.n), `${top.champion.n} should be a listed counter`);
});

test("class wheel: Mystic beats Cosmic, Cosmic loses to Mystic", () => {
  const r = eng.scoreAttack("Doctor Strange", { defender: "Hyperion" });
  assert.ok(r.reasons.some((x) => x.kind === "class" && x.pts > 0));
  const back = eng.scoreAttack("Hyperion", { defender: "Doctor Strange" });
  assert.ok(back.reasons.some((x) => x.kind === "class" && x.pts < 0));
});

test("node tags from mcoc.gg give a bonus (Hit-Monkey is tagged for Subdue)", () => {
  const r = eng.scoreAttack("Hit-Monkey", { nodes: ["subdue"] });
  assert.ok(r.reasons.some((x) => x.kind === "node" && x.pts > 0));
});

test("node wants: Heal Block helps on a Regeneration node", () => {
  const healBlockers = db.champions.filter((c) => c.a.some(([id]) => db.abilities[id].n === "Heal Block"));
  assert.ok(healBlockers.length > 0);
  const r = eng.scoreAttack(healBlockers[0].n, { nodes: ["regen"] });
  assert.ok(r.reasons.some((x) => /Heal Block/.test(x.text)));
});

test("path planner returns full teams that cover every fight", () => {
  const fights = [{ defender: "Hyperion" }, { defender: "Dark Phoenix" }, { defender: "Medusa", nodes: ["evade"] }];
  const plan = eng.planPath(roster, fights, { teamSize: 3 });
  assert.ok(plan.teams.length > 0);
  for (const t of plan.teams) {
    assert.equal(t.members.length, 3);
    assert.equal(new Set(t.members.map((m) => m.champ.id)).size, 3);
    assert.equal(t.assign.length, fights.length);
  }
});

test("path planner honours locked and excluded champions", () => {
  const fights = [{ defender: "Dark Phoenix" }, { defender: "Onslaught" }];
  const plan = eng.planPath(roster, fights, { teamSize: 3, locked: ["Hulk"], excluded: ["Agatha Harkness"] });
  for (const t of plan.teams) {
    assert.ok(t.members.some((m) => m.champ.n === "Hulk"));
    assert.ok(!t.members.some((m) => m.champ.n === "Agatha Harkness"));
  }
});

test("defense planner places distinct champions in every slot", () => {
  const res = eng.planDefense(roster, { count: 5 });
  assert.equal(res.placements.length, 5);
  assert.equal(new Set(res.placements.map((p) => p.entry.champ.id)).size, 5);
});

test("every ability named in nodes.json resolves (typos would be dropped silently)", () => {
  for (const n of nodes.nodes) {
    for (const f of ["grants", "inflicts", "wants", "punishes", "defenderLikes"]) {
      for (const name of n[f] || []) assert.notEqual(eng.abilityId(name), undefined, `${n.id}.${f}: ${name}`);
    }
    for (const t of n.counterTags || []) assert.ok(db.tags[t], `${n.id}: unknown tag ${t}`);
  }
});

test("each node's credit is capped as a whole, for every node and attacker", () => {
  const cap = eng.weights.nodeCap;
  for (const n of nodes.nodes) {
    for (const r of eng.rankAttackers(null, { nodes: [n.id] })) {
      const pos = r.reasons.filter((x) => x.kind === "node" && x.pts > 0).reduce((a, x) => a + x.pts, 0);
      assert.ok(pos <= cap, `${r.champion.n} on ${n.id}: ${pos} > ${cap}`);
    }
  }
});

test("a multi-ability node is one problem: countering Evade and Miss doesn't double up", () => {
  const r = eng.scoreAttack("Bullseye", { nodes: ["evade"] });
  const node = r.reasons.filter((x) => x.kind === "node");
  assert.equal(node.length, 1);
  assert.ok(node[0].pts <= eng.weights.nodeCap);
  assert.ok(r.score < eng.weights.direct, "a node answer alone should be worth less than a listed counter");
});

test("countering the defender's own abilities is capped", () => {
  for (const r of eng.rankAttackers(null, { defender: "Medusa" })) {
    const ab = r.reasons.filter((x) => x.kind === "ability").reduce((a, x) => a + x.pts, 0);
    assert.ok(ab <= eng.weights.abilityCounterCap, `${r.champion.n}: ${ab}`);
  }
});

test("a node grant the defender already has isn't credited twice", () => {
  const plain = eng.scoreAttack("Attuma", { defender: "Medusa" });
  const dup = eng.scoreAttack("Attuma", { defender: "Medusa", grants: ["Auto-Block"] });
  assert.equal(dup.score, plain.score);
});

const credit = (s) => Math.min(s, eng.weights.fightCap) - Math.max(0, eng.weights.fightFloor - s);
function bruteBest(plan, teamSize) {
  const M = plan.matrix.map((row) => row.map((r) => r.score));
  let best = -Infinity;
  const rec = (from, chosen) => {
    if (chosen.length === teamSize) {
      let t = 0;
      for (let j = 0; j < plan.fights.length; j++) t += credit(Math.max(...chosen.map((i) => M[i][j])));
      best = Math.max(best, t);
      return;
    }
    for (let i = from; i < M.length; i++) { chosen.push(i); rec(i + 1, chosen); chosen.pop(); }
  };
  rec(0, []);
  return Math.round(best * 10) / 10;
}

test("path planner finds the same best team as an exhaustive search", () => {
  const cases = [
    { fights: [{ defender: "Hyperion", nodes: ["power-gain"] }, { defender: "Dark Phoenix" }, { defender: "Medusa", nodes: ["evade"] }], size: 3, roster },
    { fights: [{ defender: "Onslaught", nodes: ["regen"] }, { defender: "Kindred", nodes: ["auto-block"] }, { defender: "Knull" }, { defender: "Hyperion" }, { defender: "Medusa" }], size: 4, roster: roster.slice(0, 30) },
  ];
  for (const c of cases) {
    const plan = eng.planPath(c.roster, c.fights, { teamSize: c.size });
    assert.equal(plan.teams[0].score, bruteBest(plan, c.size));
    for (let k = 1; k < plan.teams.length; k++) assert.ok(plan.teams[k - 1].score >= plan.teams[k].score);
  }
});

test("path planner stays fast at team size 5 on a long path", () => {
  const defs = ["Hyperion", "Dark Phoenix", "Medusa", "Onslaught", "Kindred", "Knull", "Doctor Doom", "Serpent"];
  const nn = ["regen", "evade", "power-gain", "auto-block", "unstoppable", "phase", "buffed", "armor-up"];
  const t = Date.now();
  const plan = eng.planPath(roster, defs.map((d, i) => ({ defender: d, nodes: [nn[i]] })), { teamSize: 5 });
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
  assert.ok(plan.teams.length > 0);
  for (const tm of plan.teams) assert.equal(new Set(tm.members.map((m) => m.champ.id)).size, 5);
});

test("path planner fills the team even when the candidate pool is small", () => {
  const plan = eng.planPath(roster.slice(0, 4), [{ defender: "Hyperion" }], { teamSize: 3 });
  assert.ok(plan.teams.length > 0);
  assert.equal(plan.teams[0].members.length, 3);
});

test("describe groups abilities by buff/debuff/passive", () => {
  const d = eng.describe("Hit-Monkey");
  assert.ok(d.abilities.debuffs.includes("Bleed"));
  assert.ok(d.abilities.passiveOpp.includes("Disorient"));
});
