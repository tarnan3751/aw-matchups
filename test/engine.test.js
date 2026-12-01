import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createEngine, seasonNodes, seasonFight, seasonBans } from "../src/engine.js";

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
    for (const f of ["grants", "inflicts", "inflictsPassive", "wants", "punishes", "defenderLikes"]) {
      for (const name of n[f] || []) assert.notEqual(eng.abilityId(name), undefined, `${n.id}.${f}: ${name}`);
    }
    for (const t of n.counterTags || []) assert.ok(db.tags[t], `${n.id}: unknown tag ${t}`);
    for (const f of ["immune", "reacts"]) for (const name of n[f] || []) assert.ok(eng.effectBase(name), `${n.id}.${f}: ${name}`);
  }
  for (const [tag, t] of Object.entries(nodes.tactics)) {
    assert.ok(db.tactics[tag], `tactic ${tag} has mcoc.gg text`);
    for (const f of ["grants", "inflicts", "wants", "defenderLikes", "counters"]) for (const name of t[f] || []) assert.notEqual(eng.abilityId(name), undefined, `${tag}.${f}: ${name}`);
    for (const [name, who] of t.gains || []) { assert.notEqual(eng.abilityId(name), undefined, `${tag}.gains: ${name}`); assert.ok(["self", "opponent"].includes(who)); }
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

const credit = eng.fightCredit;
function bruteBest(plan, teamSize) {
  const M = plan.matrix.map((row) => row.map((r) => r.score));
  let best = -Infinity;
  const rec = (from, chosen) => {
    if (chosen.length === teamSize) {
      let t = 0;
      for (let j = 0; j < plan.fights.length; j++) t += credit(Math.max(...chosen.map((i) => M[i][j]))) * (Number(plan.fights[j].weight) || 1);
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
    const plan = eng.planPath(c.roster, c.fights, { teamSize: c.size, synergies: false });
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

function bestAssignmentTotal(res, slotCount) {
  // Exhaustive: every way to put distinct champions in the slots.
  const n = res.length;
  let best = -Infinity;
  const rec = (j, used, sum) => {
    if (j === slotCount) { best = Math.max(best, sum); return; }
    for (let i = 0; i < n; i++) if (!used.has(i)) { used.add(i); rec(j + 1, used, sum + res[i][j]); used.delete(i); }
  };
  rec(0, new Set(), 0);
  return Math.round(best * 10) / 10;
}

test("defense placement maximises the total across slots", () => {
  const small = roster.slice(0, 9);
  const slotNodes = ["regen", "evade", "subdue", "auto-block"];
  const res = eng.planDefense(small, { nodes: slotNodes });
  const grid = small.map((r) => slotNodes.map((s) => eng.scoreDefender(r.name, s, { rosterEntry: r }).score));
  const got = Math.round(res.placements.reduce((a, p) => a + p.result.score, 0) * 10) / 10;
  assert.equal(got, bestAssignmentTotal(grid, slotNodes.length));
  assert.equal(new Set(res.placements.map((p) => p.entry.champ.id)).size, slotNodes.length);
});

test("defense fills what it can when there are more slots than champions", () => {
  const res = eng.planDefense(roster.slice(0, 2), { count: 4 });
  assert.equal(res.placements.length, 2);
});

test("defense uses every kind of node, including AW nodes with only a tag", () => {
  const r = eng.scoreDefender("Enchantress", "subdue");
  assert.ok(r.reasons.some((x) => x.kind === "node"), "Subdue should produce a node-fit reason");
  const plain = eng.scoreDefender("Enchantress", null);
  assert.ok(r.score >= plain.score);
});

test("node fit rewards a node the defender's best attackers don't already handle", () => {
  const W = eng.weights;
  for (const d of ["Baron Zemo", "Sersi", "Medusa"]) {
    for (const nodeId of ["regen", "evade", "subdue"]) {
      const fit = eng.scoreDefender(d, nodeId).reasons.filter((x) => x.kind === "node" && /attackers/.test(x.text));
      assert.equal(fit.length, 1, `${d} on ${nodeId}`);
      assert.ok(fit[0].pts >= 0 && fit[0].pts <= W.defNodeFit);
      const gain = eng.attackPressure(d, nodeId).avg - eng.attackPressure(d).avg;
      const expected = Math.round(W.defNodeFit * Math.max(0, Math.min(1, 1 - gain / W.nodeCap)) * 10) / 10;
      assert.equal(fit[0].pts, expected);
    }
  }
});

test("attack pressure on a node is close to scoring every champion", () => {
  for (const d of ["Baron Zemo", "Medusa", "Hyperion", "Onslaught"]) {
    for (const nodeId of ["evade", "regen", "buffed", "subdue"]) {
      const node = eng.resolveNode(nodeId);
      const exact = db.champions.map((a) => eng.scoreAttack(a, { defender: d, nodes: [node] }).score)
        .sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + b, 0) / 5;
      assert.ok(Math.abs(exact - eng.attackPressure(d, nodeId).avg) <= 1, `${d}@${nodeId}`);
    }
  }
});

const purifyText = (r) => r.reasons.filter((x) => x.kind === "immune").map((x) => x.text).join(" ");

test("purify credit follows mcoc.gg's purify type: stun-only vs non-stun", () => {
  const stun = { nodes: ["stun-on-attacker"] }, dot = { nodes: ["dot-on-attacker"] };
  assert.match(purifyText(eng.scoreAttack("Kate Bishop", stun)), /Purifies Stun/);  // Purify Stun
  assert.doesNotMatch(purifyText(eng.scoreAttack("Kate Bishop", dot)), /Purifies/);
  for (const nonStun of ["Doctor Bong", "Baron Zemo"]) {                              // Purify / Cleanse: non-stun
    assert.doesNotMatch(purifyText(eng.scoreAttack(nonStun, stun)), /Purifies/, nonStun);
    assert.match(purifyText(eng.scoreAttack(nonStun, dot)), /Purifies Bleed, Poison, Incinerate/, nonStun);
  }
  const bishop = purifyText(eng.scoreAttack("Bishop", dot));                          // Purify Bleed only
  assert.match(bishop, /Purifies Bleed \(/);
  assert.doesNotMatch(bishop, /Purifies[^;]*Poison/);
});

test("instant power effects and passives can't be purified", () => {
  const r = eng.scoreAttack("Aegon", { nodes: ["power-control-on-attacker"] });
  assert.doesNotMatch(purifyText(r), /Power Drain|Power Burn/);
  // A defender's passive (not a debuff) effect: a general purifier gets no purify credit for it.
  const purifier = db.champions.find((c) => c.n === "Aegon");
  const ab = (id) => db.abilities[id];
  for (const d of db.champions) {
    const base = (id) => db.immunities[ab(id).imm]?.base || ab(id).imm;
    const debuffBases = new Set(d.a.filter(([id, type, target]) => type === 1 && target === 2 && ab(id).imm).map(([id]) => base(id)));
    // Passives whose effect the defender doesn't also inflict as a debuff.
    const only = d.a.filter(([id, type, target]) => type === 2 && target === 2 && ab(id).imm && !debuffBases.has(base(id))).map(([id]) => ab(id).n);
    if (!only.length) continue;
    const text = purifyText(eng.scoreAttack(purifier, { defender: d.n }));
    for (const n of only) assert.ok(!new RegExp(`Purifies[^;]*\\b${n}\\b`).test(text), `${d.n}'s passive ${n}: ${text}`);
  }
});

test("node immunities waste your damage effects, with or without a defender", () => {
  const bleedWall = { id: "t-bleed", name: "Bleed wall", immune: ["Bleed"] };
  const r = eng.scoreAttack("Hit-Monkey", { nodes: [bleedWall] });
  assert.ok(r.reasons.some((x) => x.kind === "wasted" && /Bleed wall/.test(x.text) && x.pts < 0));
  const all = eng.scoreAttack("Hit-Monkey", { nodes: [{ id: "t-debuffs", name: "Debuff wall", immune: ["Debuffs"] }] });
  assert.ok(all.reasons.some((x) => x.kind === "wasted"), "immune to Debuffs blocks debuff damage");
});

test("node reacts penalise attackers who inflict that effect", () => {
  const node = { id: "t-react", name: "Poison trap", reacts: ["Poison"] };
  const poisoner = db.champions.find((c) => c.a.some(([id, type, target]) => target === 2 && db.abilities[id].n === "Poison"));
  const r = eng.scoreAttack(poisoner.n, { nodes: [node] });
  assert.ok(r.reasons.some((x) => x.kind === "react" && x.pts < 0 && /Poison trap/.test(x.text)), poisoner.n);
});

test("node weight scales how much answering the node is worth", () => {
  const base = { id: "t-w", name: "Heavy regen", grants: ["Regeneration"], wants: ["Heal Block", "Petrify"] };
  const nodePts = (n) => eng.scoreAttack("Scarlet Witch", { nodes: [n] }).reasons.filter((x) => x.kind === "node").reduce((a, x) => a + x.pts, 0);
  assert.equal(nodePts({ ...base, weight: 2 }), 2 * nodePts(base));
  assert.equal(nodePts({ ...base, weight: 0.5 }), 0.5 * nodePts(base));
});

test("node text reader sorts names into the right fields", () => {
  const cases = [
    ["The Defender gains a Fury Buff every 10 seconds.", { grants: ["Fury"] }],
    ["When the Attacker inflicts a Bleed or Poison Debuff, the Defender gains an Unstoppable Buff for 3 seconds.", { reacts: ["Bleed", "Poison"], grants: ["Unstoppable"] }],
    ["The Defender is immune to Bleed and Incinerate.", { immune: ["Bleed", "Incinerate"] }],
    ["The Defender is immune to all Debuffs.", { immune: ["Debuffs"] }],
    ["Every 8 seconds, the Defender inflicts a Stun on the Attacker for 1.5 seconds.", { inflicts: ["Stun"] }],
    ["The Attacker suffers a Power Drain of 10% each time they block.", { inflicts: ["Power Drain"] }],
    ["The Attacker's Evade abilities are disabled.", { punishes: ["Evade"] }],
    ["Fury Buffs on the Defender have their Potency increased by 100%.", { defenderLikes: ["Fury"] }],
    ["Each time the Defender is struck by a Special Attack, they Regenerate 5% of their max Health.", { grants: ["Regeneration"] }],
    ["Whenever the Defender is Bleeding, they gain Armor Up.", { reacts: ["Bleed"], grants: ["Armor Up"] }],
    ["Attackers cannot Evade while the Defender has True Accuracy.", { punishes: ["Evade"], grants: ["True Accuracy"] }],
    ["Landing a Heavy Attack grants the Attacker a Fury Buff.", {}],
  ];
  const fields = ["grants", "inflicts", "immune", "reacts", "punishes", "defenderLikes"];
  for (const [text, want] of cases) {
    const r = eng.parseNodeText(text);
    for (const f of fields) assert.deepEqual(r[f], want[f] || [], `${f} for: ${text}`);
  }
});

test("node text reader fills in answers and reports what it couldn't read", () => {
  const r = eng.parseNodeText("The Defender gains Regeneration. Damage dealt by the Defender is increased by 20%.");
  assert.ok(r.wants.includes("Heal Block"), "Regeneration's answers come from the library's Regeneration node");
  assert.equal(r.unread.length, 1);
  // Everything it outputs resolves when saved as a node.
  const node = eng.resolveNode({ id: "t-parsed", name: "Parsed", ...r });
  assert.equal(node._grants.length, r.grants.length);
});

test("boss and mini-boss fights weigh more, and the planner still finds the best team", () => {
  const fights = [{ defender: "Hyperion" }, { defender: "Dark Phoenix", weight: 1.5 }, { defender: "Onslaught", nodes: ["regen"], weight: 2 }];
  const plan = eng.planPath(roster.slice(0, 30), fights, { teamSize: 2, synergies: false });
  assert.equal(plan.teams[0].score, bruteBest(plan, 2));
  // With one attacker, weighting a fight pulls the pick towards it.
  const two = [{ defender: "Hyperion" }, { defender: "Onslaught" }];
  const pickFor = (w) => eng.planPath(roster, two.map((f, j) => ({ ...f, weight: w[j] })), { teamSize: 1 }).teams[0].members[0].champ.id;
  const best = (j) => eng.rankAttackers(roster, two[j])[0].champion.id;
  assert.equal(pickFor([3, 0.25]), best(0));
  assert.equal(pickFor([0.25, 3]), best(1));
});

test("path-wide nodes apply to every fight", () => {
  const fights = [{ defender: "Hyperion" }, { defender: "Medusa", nodes: ["evade"] }];
  const a = eng.planPath(roster, fights, { teamSize: 3, pathNodes: ["regen"] });
  const b = eng.planPath(roster, fights.map((f) => ({ ...f, nodes: ["regen", ...(f.nodes || [])] })), { teamSize: 3 });
  assert.equal(a.teams[0].score, b.teams[0].score);
  assert.deepEqual(eng.withPathNodes({ nodes: ["evade"] }, ["evade", "regen"]).nodes, ["regen", "evade"]);
});

test("gaps: what the assigned attacker doesn't answer, and who on the team does", () => {
  assert.ok(!eng.unanswered("Hit-Monkey", { nodes: ["subdue"] }).includes("Subdue node"), "tagged for Subdue");
  const untagged = db.champions.find((c) => !c.t.includes("AW1"));
  assert.ok(eng.unanswered(untagged.n, { nodes: ["subdue"] }).includes("Subdue node"));
  // A listed mcoc.gg counter handles the defender's own kit.
  assert.ok(!eng.unanswered("Agatha Harkness", { defender: "Dark Phoenix" }).some((g) => g.startsWith("Dark Phoenix's")));
  // Purify types: Purify Stun answers a stun node, a non-stun purify doesn't.
  assert.ok(!eng.unanswered("Kate Bishop", { nodes: ["stun-on-attacker"] }).some((g) => g.startsWith("Stun")));
  assert.ok(eng.unanswered("Doctor Bong", { nodes: ["stun-on-attacker"] }).some((g) => g.startsWith("Stun")));
  const plan = eng.planPath(roster, [{ defender: "Hyperion" }, { defender: "Medusa", nodes: ["evade"] }], { teamSize: 3, pathNodes: ["stun-on-attacker"] });
  for (const t of plan.teams) for (const a of t.assign) {
    const pick = plan.entries[a.index].champ;
    const mates = t.members.map((m) => m.champ.n);
    assert.deepEqual(a.gaps.map((g) => g.label), eng.unanswered(pick, eng.withPathNodes(plan.fights[a.fight], ["stun-on-attacker"]), mates));
    for (const g of a.gaps) for (const o of g.others) assert.ok(t.members.some((m) => m.champ.n === o) && o !== pick.n);
  }
});

test("data carries mcoc.gg's immunity rules and hit data", () => {
  const r = db.immunityRules;
  assert.ok(Object.keys(r).length >= 40, "immunity rules exported from mcoc.gg's filter");
  // Stun: only general, stun-and-DOT and stun purifies clear it.
  assert.deepEqual([...r.I3.purify].sort(), ["C1", "P1", "P2", "P6"]);
  // Conditional Debuff immunity and Tranquilize count as partial Bleed immunity.
  assert.ok(r.I1.conditional.includes("I45C") && r.I1.conditional.includes("T1"));
  assert.ok(db.champions.every((c) => Array.isArray(c.h) && c.h.length === 4), "every champion has basic-hit counts");
});

test("purify follows mcoc.gg's rules: non-DOT and non-stun purifies don't clear stuns", () => {
  const stun = { nodes: ["stun-on-attacker"] };
  const p3 = db.champions.find((c) => c.im.includes("P3") && !c.im.some((x) => ["P1", "P2", "P6", "C1", "I3", "I3C", "I45C", "T1", "I3D", "I45D", "I52D"].includes(x)));
  assert.ok(p3, "a champion whose only purify is non-DOT");
  assert.doesNotMatch(purifyText(eng.scoreAttack(p3.n, stun)), /Purifies/, p3.n);
  // A conditional purify counts half.
  const cond = db.champions.find((c) => c.im.includes("P4") && !c.im.some((x) => /^(P[12356789]|C[12])$/.test(x)) && !c.im.some((x) => x.startsWith("I1")));
  const r = eng.scoreAttack(cond.n, { nodes: [{ id: "t-bleed", name: "Bleeder", inflicts: ["Bleed"] }] });
  const pts = r.reasons.filter((x) => x.kind === "immune").reduce((a, x) => a + x.pts, 0);
  assert.equal(pts, eng.weights.immuneDamage * eng.weights.purifyShare * 0.5, cond.n);
});

test("every defender reaction mcoc.gg lists is understood", () => {
  for (const c of db.champions.filter((x) => (x.re || []).length)) assert.ok(eng.describe(c.n).reacts.length > 0, c.n);
  const rx = (a, d) => eng.scoreAttack(a, { defender: d }).reasons.filter((x) => x.kind === "react").map((x) => x.text).join(" ");
  assert.match(rx("Hit-Monkey", "Baron Zemo"), /Debuffs/);             // I45C: any debuff
  assert.match(rx("Hit-Monkey", "Hulk (Ragnarok)"), /damaging effects/); // I39P: damaging effects
  const unblockable = db.champions.find((c) => c.a.some(([id, , t]) => db.abilities[id].n === "Unblockable" && t === 1));
  assert.match(rx(unblockable.n, "Ruby Thursday"), /Unblockable/);      // I64R: an attacker ability
});

test("ability type 3 (both buff/debuff and passive) counts as a purifiable debuff", () => {
  const ab = (id) => db.abilities[id];
  let found = null;
  for (const c of db.champions) {
    const t3 = c.a.find(([id, type, target]) => type === 3 && target === 2 && ab(id).imm && ab(id).n !== "Bleed");
    if (t3) { found = [c, ab(t3[0]).n]; break; }
  }
  assert.ok(found, "a type-3 debuff in the data");
  const [def, effect] = found;
  const d = eng.describe(def.n);
  assert.ok(d.abilities.debuffs.includes(effect) && d.abilities.passiveOpp.includes(effect));
  const purifier = db.champions.find((c) => c.im.includes("C1"));
  const base = db.immunities[ab(eng.abilityId(effect)).imm].base;
  if ((db.immunityRules[base]?.purify || []).includes("C1")) assert.match(purifyText(eng.scoreAttack(purifier.n, { defender: def.n })), new RegExp(`Purifies[^;]*${effect}`));
});

test("contact-punishing nodes favour projectile attackers", () => {
  const top = eng.rankAttackers(null, { nodes: ["thorns"] }).slice(0, 5);
  for (const r of top) assert.match(r.reasons.map((x) => x.text).join(" "), /projectile|counters Thorns/, r.champion.n);
  const melee = db.champions.find((c) => c.h[2] + c.h[3] === 0);
  assert.ok(eng.unanswered(melee.n, { nodes: ["thorns"] }).some((g) => g.startsWith("Contact hits")));
  const parsed = eng.parseNodeText("Each time the Attacker makes contact with the Defender, they take 5% Direct Damage.");
  assert.equal(parsed.contact, "punished");
  assert.deepEqual(parsed.grants, []);
  assert.deepEqual(parsed.unread, []);
});

test("Lookup lists purifies separately from immunities", () => {
  const d = eng.describe("Hit-Monkey");
  assert.ok(!d.immunities.full.includes("Purify"));
  assert.ok(d.immunities.purify.length > 0);
});

test("synergies switch on only with the right teammate", () => {
  const fight = { defender: "Dark Phoenix" };
  const alone = eng.scoreAttack("Rhino", fight);
  const withPartner = eng.scoreAttack("Rhino", fight, { teammates: ["Red Guardian"] });
  const withOther = eng.scoreAttack("Rhino", fight, { teammates: ["Hulk"] });
  assert.ok(withPartner.score > alone.score, "Eastern Blockers with Red Guardian");
  assert.equal(withOther.score, alone.score);
  assert.ok(withPartner.synergies.some((x) => x.name === "Eastern Blockers"));
  // Owner/partner rule: the partner side of a synergy switches on with the owner.
  for (const c of db.champions) {
    for (const [sid] of (c.si || []).map((x) => [x[1]])) {
      const links = db.synergies[sid].l;
      const partner = links.find(([owner]) => owner !== c.id)?.[0] ?? links[0][1].find((g) => g !== c.id);
      if (partner == null) continue;
      const r = eng.scoreAttack(c.n, {}, { teammates: [db.champions.find((x) => x.id === partner).n] });
      assert.ok(r.synergies.some((x) => x.id === sid), `${c.n} with ${partner} for ${sid}`);
      return;
    }
  }
});

test("synergy hints name roster partners and the gain", () => {
  const hints = eng.synergyHints("Rhino", { defender: "Dark Phoenix" }, roster);
  const h = hints.find((x) => x.partners.includes("Red Guardian"));
  assert.ok(h && h.gain > 0);
  assert.equal(h.gain, Math.round((eng.scoreAttack("Rhino", { defender: "Dark Phoenix" }, { teammates: ["Red Guardian"] }).score - eng.scoreAttack("Rhino", { defender: "Dark Phoenix" }).score) * 10) / 10);
});

test("with synergies, the planner still finds the best team", () => {
  // A roster with synergy pairs in it, checked against every possible team.
  const names = ["Mister Negative", "Photon", "Rhino", "Red Guardian", "Spider-Man (Pavitr Prabhakar)", "Silk", "Agatha Harkness", "Attuma", "Ruby Thursday", "Medusa", "Hulk", "Domino"];
  const small = roster.filter((r) => names.includes(eng.findChampion(r.name).n));
  const fights = [{ defender: "The Destroyer" }, { defender: "Thanos (Deathless)" }, { defender: "Enchantress", weight: 1.5 }];
  const plan = eng.planPath(small, fights, { teamSize: 3 });
  let best = -Infinity;
  for (let a = 0; a < small.length; a++) for (let b = a + 1; b < small.length; b++) for (let c = b + 1; c < small.length; c++) {
    best = Math.max(best, eng.teamScore(small, fights, [small[a].name, small[b].name, small[c].name]));
  }
  assert.equal(plan.teams[0].score, best);
  for (const t of plan.teams) assert.equal(t.score, eng.teamScore(small, fights, t.members.map((m) => m.champ.n)));
  // Synergies can only help the best team here, and the team lists the ones it uses.
  const off = eng.planPath(small, fights, { teamSize: 3, synergies: false });
  assert.ok(plan.teams[0].score >= off.teams[0].score);
  for (const x of plan.teams[0].synergies) assert.ok(plan.teams[0].members.some((m) => m.champ.n === x.champion) && x.with.length);
});

test("Lookup lists a champion's matchup synergies with their partners", () => {
  const s = eng.describe("Hit-Monkey").synergies;
  const ff = s.find((x) => x.name === "Furry Frenemies");
  assert.ok(ff && ff.partners.includes("Rocket Raccoon") && /Armor Break/.test(ff.grants));
});

test("fight credit: full up to the knee, log curve above, never decreasing", () => {
  const { fightKnee: k, fightCurve: c, fightFloor: f } = eng.weights;
  assert.equal(credit(k), k);
  assert.equal(credit(30), 30);
  assert.equal(credit(10), 10 - (f - 10)); // under the floor: shortfall counted again
  assert.ok(Math.abs(credit(50) - (k + c * Math.log(2))) < 1e-9);
  let prev = -Infinity;
  for (let s = -20; s <= 150; s += 0.5) { const v = credit(s); assert.ok(v >= prev, `not decreasing at ${s}`); prev = v; }
  // Slope 1 on both sides of the knee (smooth), and well under 1 far above it.
  assert.ok(Math.abs((credit(k + 0.01) - credit(k)) / 0.01 - 1) < 0.01);
  assert.ok(credit(80) - credit(50) > 5 && credit(80) - credit(50) < 15);
});

test("season tactics come from mcoc.gg with their side, matched to AW tags", () => {
  assert.equal(db.tactics.AW18.n, "Wrath");
  assert.equal(db.tactics.AW18.side, "defense");
  assert.equal(db.tactics.AW19.side, "attack");
  assert.equal(db.tactics.AW8.n, "House of Mirrors"); // mcoc.gg's title spells it "Mirros"
  for (const [tag, t] of Object.entries(db.tactics)) assert.ok(db.tags[tag] && t.text.length > 20 && ["attack", "defense"].includes(t.side), tag);
});

test("a defense tactic is a node on defenders with its tag, only when it's selected", () => {
  const tagged = (t) => db.champions.filter((c) => c.t.includes(t)).map((c) => c.n);
  const wrathDef = tagged("AW18")[0];
  const other = db.champions.find((c) => !c.t.includes("AW18") && c.df).n;
  const fBy = tagged("AW19")[0]; // Forbearance attacker: counters Unstoppable
  const on = eng.scoreAttack(fBy, { defender: wrathDef }, { defenderTactics: ["AW18"], attackerTactics: ["AW19"] });
  assert.ok(on.reasons.some((x) => /Wrath tactic: counters Unstoppable/.test(x.text)), "Forbearance answers Wrath's Unstoppable");
  const off = eng.scoreAttack(fBy, { defender: wrathDef }, { attackerTactics: ["AW19"] });
  assert.ok(!off.reasons.some((x) => /Wrath tactic/.test(x.text)), "not applied unless selected");
  const untagged = eng.scoreAttack(fBy, { defender: other }, { defenderTactics: ["AW18"], attackerTactics: ["AW19"] });
  assert.ok(!untagged.reasons.some((x) => /Wrath tactic/.test(x.text)), "not applied to a defender without the tag");
  // The tactic is also a threat to answer.
  const plain = db.champions.find((c) => !c.t.includes("AW19") && !(c.xa || []).includes(eng.abilityId("Unstoppable"))).n;
  assert.ok(eng.unanswered(plain, { defender: wrathDef }, [], { defenderTactics: ["AW18"] }).includes("Wrath tactic node"));
  assert.ok(!eng.unanswered(fBy, { defender: wrathDef }, [], { defenderTactics: ["AW18"], attackerTactics: ["AW19"] }).includes("Wrath tactic node"));
});

test("an attack tactic only helps attackers with its tag", () => {
  const clarity = db.champions.find((c) => c.t.includes("AW9") && !(c.xa || []).includes(eng.abilityId("Evade"))).n;
  const noTag = db.champions.find((c) => !c.t.includes("AW9") && !(c.xa || []).includes(eng.abilityId("Evade"))).n;
  const fight = { nodes: ["evade"] };
  const pts = (n, o) => eng.scoreAttack(n, fight, o).reasons.filter((x) => x.kind === "node").reduce((a, x) => a + x.pts, 0);
  assert.ok(pts(clarity, { attackerTactics: ["AW9"] }) > pts(clarity, {}), "Clarity counters Evade");
  assert.equal(pts(noTag, { attackerTactics: ["AW9"] }), pts(noTag, {}));
});

test("new node types change scores the way their effects say", () => {
  const bleeder = db.champions.find((c) => c.a.some(([id, , t]) => db.abilities[id].n === "Bleed" && t === 2)).n;
  const r = eng.scoreAttack(bleeder, { nodes: ["immune-dot"] });
  assert.ok(r.reasons.some((x) => x.kind === "wasted" && x.pts < 0), "Bleed wasted on a DOT-immune node");
  const debuffer = db.champions.find((c) => c.a.some(([, ty, t]) => (ty === 1 || ty === 3) && t === 2)).n;
  assert.ok(eng.scoreAttack(debuffer, { nodes: ["punishes-debuffs"] }).reasons.some((x) => x.kind === "react" && /Debuffs/.test(x.text)));
  const top = eng.rankAttackers(null, { nodes: ["poison-on-contact"] })[0];
  assert.ok(top.reasons.some((x) => /projectile|Poison/.test(x.text)), top.champion.n);
});

test("war nodes carry a source and score their effects", () => {
  const war = nodes.nodes.filter((n) => n.kind === "war");
  assert.ok(war.length >= 15);
  for (const n of war) assert.match(n.source || "", /^https:\/\//, n.id);
  assert.equal(war.filter((n) => n.id.startsWith("hazard-shift-")).length, 9);
  // Hazard Shift inflicts debuffs, so purify types apply.
  const text = (a, f) => eng.scoreAttack(a, f).reasons.filter((x) => x.kind === "immune").map((x) => x.text).join(" ");
  assert.match(text("Doctor Bong", { nodes: ["hazard-shift-shock-bleed"] }), /Purifies Shock, Bleed/);
  assert.doesNotMatch(text("Kate Bishop", { nodes: ["hazard-shift-shock-bleed"] }), /Purifies/); // stun-only purify
});

test("passive effects from a node can't be purified, only resisted", () => {
  const purifier = db.champions.find((c) => c.im.includes("P1") && !c.im.some((x) => x.startsWith("I15") || ["I45C", "T1", "I34", "I45D", "I52D"].includes(x))).n;
  assert.doesNotMatch(eng.scoreAttack(purifier, { nodes: ["arrogance"] }).reasons.map((x) => x.text).join(" "), /Purifies[^;]*Falter/);
  assert.ok(eng.unanswered(purifier, { nodes: ["arrogance"] }).some((g) => /Falter/.test(g)), "Falter still needs an answer");
});

test("Power Snack punishes the attacker's own buffs, capped", () => {
  const buffs = (c) => new Set(c.a.filter(([, ty, t]) => (ty === 1 || ty === 3) && t === 1).map(([id]) => id)).size;
  const many = db.champions.find((c) => buffs(c) >= 5);
  const none = db.champions.find((c) => buffs(c) === 0);
  const pen = (c) => eng.scoreAttack(c.n, { nodes: ["power-snack"] }).reasons.filter((x) => /punishes your buffs/.test(x.text)).reduce((a, x) => a + x.pts, 0);
  assert.equal(pen(many), -eng.weights.nodeBuffPunishCap);
  assert.equal(pen(none), 0);
});

test("a node's weight scales its reactions (Limber is half weight)", () => {
  const stunner = db.champions.find((c) => c.a.some(([id, , t]) => db.abilities[id].n === "Stun" && t === 2)).n;
  const rx = eng.scoreAttack(stunner, { nodes: ["limber"] }).reasons.filter((x) => x.kind === "react");
  assert.equal(rx.reduce((a, x) => a + x.pts, 0), -eng.weights.react * 0.5);
});

const season = load("season.json");

test("season map has nodes 1-50 on every tier, with Heroic/Challenger player slots", () => {
  for (const tier of ["easy-normal", "intermediate", "heroic", "challenger"]) {
    const nums = season.maps[tier].map((e) => e.node).sort((a, b) => a - b);
    assert.deepEqual(nums, Array.from({ length: 50 }, (_, i) => i + 1), tier);
  }
  // Every node either has preset defenders or is left for players to place.
  for (const m of Object.values(season.maps)) for (const e of m) assert.ok(e.defenders.length >= 1 || e.playerSlot, `node ${e.node}`);
  if (season.season === 71) {
    // Kabam: 30 Saga defenders on Heroic/Challenger, 20 spaces for players.
    assert.equal(season.maps.heroic.filter((e) => e.playerSlot).length, 20);
    assert.equal(season.maps.challenger.filter((e) => e.playerSlot).length, 20);
    for (const tier of ["easy-normal", "intermediate"]) for (const e of season.maps[tier]) assert.ok(e.defenders.length >= 1, `${tier} node ${e.node}`);
  }
  // Every defender named is a champion we know.
  for (const m of Object.values(season.maps)) for (const e of m) for (const d of e.defenders) assert.ok(eng.findChampion(d) && eng.findChampion(d).n === d, d);
});

test("season fights resolve to library nodes, weights and bans", () => {
  const lib2 = { ...nodes, nodes: [...nodes.nodes, ...seasonNodes(season)] };
  const e2 = createEngine(db, lib2);
  for (const tier of ["easy-normal", "challenger"]) for (let n = 1; n <= 50; n++) {
    const f = seasonFight(season, tier, n);
    for (const id of f.nodeIds) assert.ok(e2.resolveNode(id), `${tier} ${n}: ${id}`);
  }
  assert.equal(seasonFight(season, "challenger", 50).weight, 2);   // final boss
  assert.equal(seasonFight(season, "challenger", 37).weight, 1.5); // mini-boss island
  assert.equal(seasonFight(season, "challenger", 1).weight, 1);
  if (season.season === 71) {
    // Hand-checked war nodes take precedence over text read from the wiki.
    const hs = Object.values(season.nodes).find((d) => /^Hazard Shift – Shock and Bleed/.test(d.name));
    assert.equal(hs.libraryId, "hazard-shift-shock-bleed");
    assert.ok(seasonBans(season, "challenger").includes("Venom the Duck"));
    assert.deepEqual(seasonBans(season, "heroic"), []);
  }
  const plan = e2.planPath(roster, [1, 2, 3].map((n) => { const f = seasonFight(season, "easy-normal", n); return { defender: f.defenders[0] || null, nodes: f.nodeIds, weight: f.weight }; }), { teamSize: 3, excluded: seasonBans(season, "challenger") });
  assert.ok(plan.teams.length > 0);
});

test("roster strength comes from mcoc.gg prestige at rank and ascension", () => {
  const asc = db.champions.find((c) => c.asc && c.p && c.p[5]);
  const pts = (rank, a) => eng.scoreAttack(asc.n, {}, { rosterEntry: { name: asc.n, rank, asc: a } }).reasons.filter((x) => x.kind === "roster").reduce((s, x) => s + x.pts, 0);
  assert.ok(pts(5, 2) > pts(5, 1) && pts(5, 1) > pts(5, 0) && pts(5, 0) > pts(4, 0), "higher rank and ascension, more strength");
  assert.equal(eng.prestige(asc, { rank: 5, asc: 2 }), asc.p[5]);
  // A champion that can't ascend: ascension doesn't add prestige.
  const noAsc = db.champions.find((c) => !c.asc && c.p);
  assert.equal(eng.prestige(noAsc, { rank: 5, asc: 2 }), noAsc.p[3]);
  // A 6-star-only champion counts as weaker than a 7-star R4.
  const six = db.champions.find((c) => !c.p && c.pm && c.st < 7);
  const r = eng.scoreAttack(six.n, {}, { rosterEntry: { name: six.n, rank: 5, asc: 0 } }).reasons.find((x) => x.kind === "roster");
  assert.ok(r && r.pts < 0, six.n);
});

test("an unawakened champion loses effects only its Signature Ability gives", () => {
  const c = db.champions.find((x) => (x.sg || []).length);
  const ab = eng.abilityName(c.sg[0]);
  const node = { id: "t-wants", name: "Wants it", wants: [ab] };
  const brings = (awakened) => eng.scoreAttack(c.n, { nodes: [node] }, { rosterEntry: { name: c.n, rank: 5, asc: 0, ...(awakened ? {} : { awakened: false }) } })
    .reasons.some((x) => x.kind === "node" && x.text.includes(ab));
  assert.ok(brings(true), `${c.n} brings ${ab} when awakened`);
  assert.ok(!brings(false), `${c.n} doesn't bring ${ab} unawakened`);
});

test("champion records keep each field's shape (no key collisions)", () => {
  for (const c of db.champions) {
    for (const x of c.sx || []) assert.ok(Array.isArray(x) && x.length === 2, `${c.n}: sx holds [countered ability, synergy] pairs`);
    if (c.ss) assert.ok(c.ss.length === 9 && c.ss.every((v) => typeof v === "number"), `${c.n}: ss holds 9 stats`);
    if (c.p) assert.equal(c.p.length, 6, `${c.n}: p holds 6 prestige values`);
  }
  const d = eng.describe("Hit-Monkey");
  assert.equal(d.stats.length, 9);
  assert.ok(d.stats[0].value > 0 && d.stats[0].rank);
});

test("resistances: Yellowjacket's energy resistance costs energy attackers, Wiccan's physical weakness helps physical ones", () => {
  const yj = eng.findChampion("Yellowjacket"), wiccan = eng.findChampion("Wiccan");
  const energy = eng.findChampion("Human Torch"), phys = eng.findChampion("Hercules");
  const r = (A, D) => eng.scoreAttack(A, { defender: D }).reasons.find((x) => x.kind === "stats");
  const vsYJ = r(energy, yj);
  assert.ok(vsYJ && vsYJ.pts < -3 && /resists your energy hits/.test(vsYJ.text), JSON.stringify(vsYJ));
  const vsWiccan = r(phys, wiccan);
  assert.ok(vsWiccan && vsWiccan.pts > 1 && /weak to your physical hits/.test(vsWiccan.text), JSON.stringify(vsWiccan));
  assert.equal(r(phys, eng.findChampion("Photon")), undefined, "Photon only resists energy");
});

test("season map: paths follow Kabam's listing, 9 x 4 on Heroic and 6 x 6 on Easy/Normal", () => {
  const season = load("season.json");
  if (season.season === 71) {
    assert.deepEqual(season.paths.heroic[0], [1, 10, 19, 28]);
    assert.deepEqual(season.paths.heroic[8], [9, 18, 27, 36]);
    assert.deepEqual(season.paths["easy-normal"][1], [2, 8, 14, 20, 26, 32]);
  }
  // A new season's post must still give readable paths for every tier.
  for (const tier of Object.keys(season.maps)) assert.deepEqual(season.paths[tier].flat().sort((a, b) => a - b), Array.from({ length: 36 }, (_, i) => i + 1), tier);
});

test("rateMap and rankMapPaths: every node rated, paths ranked per fight, player-placed nodes left open", () => {
  const season = load("season.json");
  const lib = load("nodes.json");
  const e = createEngine(db, { ...lib, nodes: [...lib.nodes, ...seasonNodes(season)] });
  const rated = e.rateMap(season, "heroic", roster, {});
  assert.equal(rated.length, 50);
  const preset = rated.find((r) => r.picks.length >= 2);
  assert.equal(preset.worst, Math.min(...preset.picks.map((p) => p.top[0].score)));
  for (const r of rated) if (!r.picks.length) assert.ok(r.worst === null && r.open.length === 3, `node ${r.node}`);
  const paths = e.rankMapPaths(season, "heroic", roster, rated, { teamSize: 3 });
  assert.equal(paths.length, season.paths.heroic.length);
  for (let i = 1; i < paths.length; i++) assert.ok(paths[i - 1].perFight >= paths[i].perFight);
  for (const p of paths) {
    assert.deepEqual(p.open, p.nodes.filter((n) => !rated.find((r) => r.node === n).picks.length));
    assert.equal(p.preset + p.open.length, p.nodes.length);
  }
  // The hardest defender is the one the roster's best answer scores lowest against.
  const p = paths.find((x) => x.nodes.includes(preset.node));
  assert.equal(p.fights.find((f) => f.mapNode === preset.node).defender, preset.picks.reduce((a, b) => (a.top[0].score <= b.top[0].score ? a : b)).defender.n);
  if (season.season === 71) {
    assert.deepEqual(paths.find((x) => x.path === 2).open, [29]); // node 29 is player-placed on Heroic
    assert.ok(rated.find((r) => r.node === 50).playerSlot);
  }
});

test("benchmark: without the listed-counter bonus, the scoring still finds mcoc.gg's counters", async () => {
  const { benchmark } = await import("../scripts/calibrate.mjs");
  const r = benchmark(eng.weights);
  // Calibrated at AUC 0.87 / 31% in the top 10 (scripts/calibrate.mjs); guard against regressions.
  assert.ok(r.auc >= 0.86, `AUC ${r.auc.toFixed(3)}`);
  assert.ok(r.top10 >= 0.29, `top 10 ${(r.top10 * 100).toFixed(1)}%`);
});

test("describe groups abilities by buff/debuff/passive", () => {
  const d = eng.describe("Hit-Monkey");
  assert.ok(d.abilities.debuffs.includes("Bleed"));
  assert.ok(d.abilities.passiveOpp.includes("Disorient"));
});
