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

test("describe groups abilities by buff/debuff/passive", () => {
  const d = eng.describe("Hit-Monkey");
  assert.ok(d.abilities.debuffs.includes("Bleed"));
  assert.ok(d.abilities.passiveOpp.includes("Disorient"));
});
