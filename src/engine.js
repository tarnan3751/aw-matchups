// AW matchup engine. No dependencies; runs in the browser and in Node.
//
//   const eng = createEngine(db, nodeLibrary);
//   eng.rankAttackers(roster, { defender: "Hyperion", nodes: ["regen"] });
//   eng.planPath(roster, fights, { teamSize: 3 });
//   eng.planDefense(roster, { nodes: [...], count: 5 });
//
// db = data/champions.json, nodeLibrary = data/nodes.json (or the page's edited copy).

export const WEIGHTS = {
  direct: 30,          // mcoc.gg lists the attacker as a counter for this defender
  abilityCounter: 8,   // attacker counters one of the defender's (or node's) abilities
  abilityCounterBig: 12,
  immuneDamage: 4,     // attacker fully immune to a damaging effect the defender/node inflicts
  immuneControl: 3,    // ...to a control effect (stun, power control, nullify...)
  immuneCap: 14,
  cleanse: 3,          // attacker can purify/cleanse and the defender inflicts debuffs
  wastedDamage: 10,    // scaled by the share of your damage effects the defender is immune to
  react: 6,            // defender punishes an effect you inflict
  reactCap: 12,
  nodeTag: 14,         // mcoc.gg tags the attacker for this node
  nodeWant: 6,
  nodeWantCap: 18,
  nodePunish: 6,
  classEdge: 5,
  tactic: 8,
  rank5: 6,
  ascLevel: 2,
  fightCap: 50,        // path planner: max credit per fight
  fightFloor: 25,      // path planner: fights scoring below this are penalised
  // defense
  metaDefender: 20,
  fewCounters: 10,     // minus one per counter mcoc.gg lists
  defAbility: 3,
  defAbilityCap: 15,
  defStyle: 4,
  defReact: 2,
  defReactCap: 6,
  defImmunity: 1,
  defImmunityCap: 8,
  defTactic: 12,
  defNodeLike: 5,
};

const BIG_COUNTERS = new Set([
  "Unstoppable", "Evade", "Miss", "Phase", "Auto-Block", "Indestructible", "Immortality",
  "Death Immunity", "Unblockable", "True Accuracy", "Invisible", "Regeneration", "Untouchable",
]);

// Immunity base ids that are damage (vs control).
const DAMAGE_IMMS = new Set(["I1", "I2", "I4", "I5", "I6", "I7", "I8", "I19", "I38", "I46", "I48", "I60", "I23"]);

const STYLE_DEF = new Set(["S4", "S5", "S6", "S7", "S8"]);
const CLASS_BEATS = { 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 1 }; // Cosmic>Tech>Mutant>Skill>Science>Mystic>Cosmic

// mcoc.gg AW tags: AW1-AW5 are nodes, the rest are season tactics.
export const NODE_TAGS = new Set(["AW1", "AW2", "AW3", "AW4", "AW5"]);

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

export function createEngine(db, nodeLibrary = { nodes: [] }, weights = WEIGHTS) {
  const W = { ...WEIGHTS, ...weights };
  const byId = new Map(db.champions.map((c) => [c.id, c]));
  const byNorm = new Map();
  for (const c of db.champions) {
    byNorm.set(norm(c.n), c);
    if (c.al) for (const a of String(c.al).split(/[,;/]/)) if (a.trim()) byNorm.set(norm(a), c);
  }
  const abilityByName = new Map(Object.entries(db.abilities).map(([id, a]) => [norm(a.n), Number(id)]));
  const abilityName = (id) => (db.abilities[id] ? db.abilities[id].n : `#${id}`);
  const immName = (id) => (db.immunities[id] ? db.immunities[id].n : id);
  const tagName = (id) => db.tags[id] || id;
  const className = (id) => db.classes[id] || "?";

  // Precompute per-champion sets.
  const info = new Map();
  for (const c of db.champions) {
    const abil = new Set(c.a.map((x) => x[0]));
    const fullImm = new Set(), partImm = new Set();
    for (const im of c.im) {
      const rec = db.immunities[im];
      if (!rec) continue;
      (rec.q === "" ? fullImm : partImm).add(rec.base);
    }
    // Effects this champ puts on the opponent that map to an immunity.
    const inflicts = new Map(); // immBase -> ability id
    let inflictsDebuffs = false;
    for (const [id, type, target] of c.a) {
      if (target !== 2) continue;
      if (type === 1) inflictsDebuffs = true;
      const imm = db.abilities[id] && db.abilities[id].imm;
      if (imm) inflicts.set(db.immunities[imm] ? db.immunities[imm].base : imm, id);
    }
    info.set(c.id, {
      abil, fullImm, partImm, inflicts, inflictsDebuffs,
      tags: new Set(c.t), xc: new Set(c.xc || []), xa: new Set(c.xa || []), re: new Set((c.re || []).map((r) => (db.immunities[r] ? db.immunities[r].base : r))),
    });
  }

  function findChampion(q) {
    if (q == null) return null;
    if (typeof q === "object") return q;
    if (typeof q === "number") return byId.get(q) || null;
    const k = norm(q);
    if (byNorm.has(k)) return byNorm.get(k);
    // prefix / contains fallback
    for (const [key, c] of byNorm) if (key.startsWith(k)) return c;
    for (const [key, c] of byNorm) if (key.includes(k)) return c;
    return null;
  }

  function searchChampions(q, limit = 10) {
    const k = norm(q);
    if (!k) return [];
    const scored = [];
    for (const c of db.champions) {
      const n = norm(c.n);
      const al = norm(c.al || "");
      let s = -1;
      if (n === k || al === k) s = 0;
      else if (n.startsWith(k)) s = 1;
      else if (al && al.split(/[^a-z0-9]/).some((x) => x.startsWith(k))) s = 2;
      else if (n.includes(k)) s = 3;
      if (s >= 0) scored.push([s, c.n.length, c]);
    }
    return scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, limit).map((x) => x[2]);
  }

  const abilityId = (name) => (typeof name === "number" ? name : abilityByName.get(norm(name)));

  function resolveNode(n) {
    if (!n) return null;
    if (typeof n === "string") n = nodeLibrary.nodes.find((x) => x.id === n || norm(x.name) === norm(n));
    if (!n) return null;
    const ids = (arr) => (arr || []).map(abilityId).filter((x) => x != null);
    return {
      ...n,
      _grants: ids(n.grants),
      _wants: ids(n.wants),
      _punishes: ids(n.punishes),
      _defLikes: ids(n.defenderLikes),
      _inflictImm: ids(n.inflicts).map((id) => db.abilities[id] && db.abilities[id].imm).filter(Boolean),
      _tags: n.counterTags || [],
    };
  }

  function rosterBonus(entry, reasons) {
    if (!entry) return 0;
    let pts = 0;
    if (entry.rank >= 5) pts += W.rank5;
    pts += (entry.asc || 0) * W.ascLevel;
    if (pts) reasons.push({ pts, text: `R${entry.rank}${entry.asc ? ` A${entry.asc}` : ""}`, kind: "roster" });
    return pts;
  }

  // ---------------- attack ----------------
  function scoreAttack(attacker, fight = {}, opts = {}) {
    const A = findChampion(attacker);
    const D = findChampion(fight.defender);
    const nodes = (fight.nodes || []).map(resolveNode).filter(Boolean);
    const ai = info.get(A.id);
    const di = D ? info.get(D.id) : null;
    const reasons = [];
    let score = 0;
    const add = (pts, text, kind) => { if (!pts) return; score += pts; reasons.push({ pts, text, kind }); };

    // 1. Direct counter from mcoc.gg
    if (D && ai.xc.has(D.id)) add(W.direct, `mcoc.gg lists as a counter for ${D.n}`, "direct");

    // 2. Defensive abilities (defender's own + node grants + manual extras)
    const threats = new Map(); // ability id -> source
    if (D) for (const [id] of D.a) if (db.abilities[id] && db.abilities[id].def) threats.set(id, D.n);
    for (const n of nodes) for (const id of n._grants) if (!threats.has(id)) threats.set(id, n.name);
    for (const name of fight.grants || []) { const id = abilityId(name); if (id != null && !threats.has(id)) threats.set(id, "node"); }
    for (const [id, src] of threats) {
      if (ai.xa.has(id)) {
        const nm = abilityName(id);
        const label = src === D?.n ? `Counters ${D.n}'s ${nm}` : src === nm || src === "node" ? `Counters node ${nm}` : `Counters ${nm} (${src} node)`;
        add(BIG_COUNTERS.has(nm) ? W.abilityCounterBig : W.abilityCounter, label, "ability");
      }
    }

    // 3. Immunity to what the defender/node inflicts
    const incoming = new Map(); // immBase -> label
    if (di) for (const [base, abilId] of di.inflicts) incoming.set(base, `${D.n}'s ${abilityName(abilId)}`);
    for (const n of nodes) for (const imm of n._inflictImm) { const b = db.immunities[imm]?.base || imm; if (!incoming.has(b)) incoming.set(b, `${n.name}: ${immName(imm)}`); }
    let immPts = 0; const immHits = [];
    for (const [base, label] of incoming) {
      const val = DAMAGE_IMMS.has(base) ? W.immuneDamage : W.immuneControl;
      if (ai.fullImm.has(base)) { immPts += val; immHits.push(label); }
      else if (ai.partImm.has(base)) { immPts += val / 2; immHits.push(label + " (partial)"); }
    }
    if (immPts) add(Math.min(W.immuneCap, immPts), `Immune to ${immHits.join(", ")}`, "immune");
    const nodeWantsCleanse = nodes.some((n) => n._inflictImm.length);
    if ((di && di.inflictsDebuffs) || nodeWantsCleanse) {
      const cl = [abilityId("Purify"), abilityId("Cleanse")].find((id) => ai.abil.has(id));
      if (cl != null && !nodes.some((n) => n._wants.includes(cl))) add(W.cleanse, `${abilityName(cl)} handles incoming debuffs`, "immune");
    }

    // 4. Your damage effects the defender ignores; 5. defender reacts to them
    if (di) {
      const mine = [...ai.inflicts.entries()].filter(([b]) => DAMAGE_IMMS.has(b));
      if (mine.length) {
        const blocked = mine.filter(([b]) => di.fullImm.has(b));
        if (blocked.length) add(-Math.round(W.wastedDamage * (blocked.length / mine.length)), `${D.n} is immune to your ${blocked.map(([, id]) => abilityName(id)).join(", ")}`, "wasted");
      }
      let rx = 0; const rxNames = [];
      for (const [b, id] of ai.inflicts) if (di.re.has(b)) { rx += W.react; rxNames.push(abilityName(id)); }
      if (rx) add(-Math.min(W.reactCap, rx), `${D.n} reacts to ${rxNames.join(", ")}`, "react");
    }

    // 6. Nodes: tags, wants, punishes
    for (const n of nodes) {
      const tag = n._tags.find((t) => ai.tags.has(t));
      if (tag) add(W.nodeTag, `mcoc.gg tags for ${n.name}`, "node");
      let w = 0; const wn = [];
      for (const id of n._wants) if (ai.abil.has(id)) { w += W.nodeWant; wn.push(abilityName(id)); }
      if (w) add(Math.min(W.nodeWantCap, w), `Brings ${wn.join(", ")} for ${n.name}`, "node");
      const pn = n._punishes.filter((id) => ai.abil.has(id)).map(abilityName);
      if (pn.length) add(-W.nodePunish * pn.length, `${n.name} shuts down your ${pn.join(", ")}`, "node");
    }

    // 7. Class
    if (D && CLASS_BEATS[A.c] === D.c) add(W.classEdge, `Class advantage vs ${className(D.c)}`, "class");
    else if (D && CLASS_BEATS[D.c] === A.c) add(-W.classEdge, `Class disadvantage vs ${className(D.c)}`, "class");

    // 8. Tactics
    for (const t of opts.attackerTactics || []) if (ai.tags.has(t)) add(W.tactic, `Attacker tactic ${tagName(t).replace(/^AW: /, "#")}`, "tactic");

    // 9. Roster strength
    score += rosterBonus(opts.rosterEntry, reasons);

    reasons.sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts));
    return { champion: A, score: Math.round(score * 10) / 10, reasons, tier: tierFor(score) };
  }

  function tierFor(s) {
    if (s >= 40) return "Top answer";
    if (s >= 25) return "Strong";
    if (s >= 12) return "Workable";
    return "Weak";
  }

  function rosterEntries(roster) {
    return (roster || []).map((r) => ({ ...r, champ: findChampion(r.name) })).filter((r) => r.champ);
  }

  function rankAttackers(roster, fight, opts = {}) {
    const entries = roster ? rosterEntries(roster) : db.champions.map((c) => ({ name: c.n, champ: c }));
    return entries
      .map((e) => ({ ...scoreAttack(e.champ, fight, { ...opts, rosterEntry: roster ? e : null }), entry: e }))
      .sort((a, b) => b.score - a.score);
  }

  // Pick the best team (default 3) to cover every fight on a path.
  function planPath(roster, fights, opts = {}) {
    const teamSize = opts.teamSize || 3;
    const locked = new Set((opts.locked || []).map((n) => findChampion(n)?.id).filter(Boolean));
    const excluded = new Set((opts.excluded || []).map((n) => findChampion(n)?.id).filter(Boolean));
    const entries = rosterEntries(roster).filter((e) => !excluded.has(e.champ.id));
    const valid = fights.filter((f) => f.defender || (f.nodes && f.nodes.length) || (f.grants && f.grants.length));
    if (!valid.length || !entries.length) return { teams: [], matrix: [] };

    const matrix = entries.map((e) => valid.map((f) => scoreAttack(e.champ, f, { ...opts, rosterEntry: e })));
    // Candidate pool: top 14 per fight + locked.
    const pool = new Set();
    valid.forEach((_, j) => {
      entries.map((e, i) => [i, matrix[i][j].score]).sort((a, b) => b[1] - a[1]).slice(0, 14).forEach(([i]) => pool.add(i));
    });
    entries.forEach((e, i) => { if (locked.has(e.champ.id)) pool.add(i); });
    const cand = [...pool];
    const lockedIdx = cand.filter((i) => locked.has(entries[i].champ.id));
    const free = cand.filter((i) => !locked.has(entries[i].champ.id));
    const need = Math.max(0, teamSize - lockedIdx.length);

    const teams = [];
    const evalTeam = (idxs) => {
      let total = 0; const assign = [];
      valid.forEach((_, j) => {
        let best = idxs[0];
        for (const i of idxs) if (matrix[i][j].score > matrix[best][j].score) best = i;
        const s = matrix[best][j].score;
        // One weak fight costs more than a huge score elsewhere earns:
        // credit is capped per fight, and anything below the floor is penalised.
        total += Math.min(s, W.fightCap) - Math.max(0, W.fightFloor - s);
        assign.push({ fight: j, index: best, result: matrix[best][j] });
      });
      const weakest = Math.min(...assign.map((a) => a.result.score));
      teams.push({ score: Math.round(total * 10) / 10, weakest, members: idxs.map((i) => entries[i]), assign });
    };
    const combo = (start, chosen) => {
      if (chosen.length === need) { evalTeam([...lockedIdx, ...chosen]); return; }
      for (let k = start; k < free.length; k++) combo(k + 1, [...chosen, free[k]]);
    };
    if (need === 0) evalTeam(lockedIdx.slice(0, teamSize)); else combo(0, []);
    teams.sort((a, b) => b.score - a.score || b.weakest - a.weakest);
    return { teams: teams.slice(0, opts.limit || 6), fights: valid, entries, matrix };
  }

  // ---------------- defense ----------------
  function scoreDefender(defender, node, opts = {}) {
    const D = findChampion(defender);
    const di = info.get(D.id);
    const n = resolveNode(node);
    const reasons = [];
    let score = 0;
    const add = (pts, text, kind) => { if (!pts) return; score += pts; reasons.push({ pts, text, kind }); };

    if (D.df) {
      add(W.metaDefender, "On mcoc.gg's war defender list", "meta");
      const k = (D.cb || []).length;
      add(Math.max(0, W.fewCounters - k), `${k} counter${k === 1 ? "" : "s"} listed on mcoc.gg`, "meta");
    }
    const defAbs = D.a.filter(([id]) => db.abilities[id] && db.abilities[id].def).map(([id]) => abilityName(id));
    if (defAbs.length) add(Math.min(W.defAbilityCap, defAbs.length * W.defAbility), `Defensive kit: ${defAbs.join(", ")}`, "kit");
    const styles = D.t.filter((t) => STYLE_DEF.has(t)).map(tagName);
    if (styles.length) add(styles.length * W.defStyle, styles.join(", "), "style");
    if (di.re.size) add(Math.min(W.defReactCap, di.re.size * W.defReact), `Punishes ${[...di.re].map(immName).join(", ")}`, "react");
    const fullImms = [...di.fullImm].filter((b) => db.immunities[b]);
    if (fullImms.length) add(Math.min(W.defImmunityCap, fullImms.length * W.defImmunity), `Immune to ${fullImms.map(immName).join(", ")}`, "immune");
    for (const t of opts.defenderTactics || []) if (di.tags.has(t)) add(W.defTactic, `Defender tactic ${tagName(t).replace(/^AW: /, "#")}`, "tactic");
    if (n) {
      const likes = n._defLikes.filter((id) => di.abil.has(id)).map(abilityName);
      if (likes.length) add(likes.length * W.defNodeLike, `${n.name} boosts their ${likes.join(", ")}`, "node");
    }
    score += rosterBonus(opts.rosterEntry, reasons);
    reasons.sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts));
    return { champion: D, score: Math.round(score * 10) / 10, reasons };
  }

  // Assign defenders to nodes (or just rank the best `count` if no nodes given).
  function planDefense(roster, opts = {}) {
    const entries = rosterEntries(roster).filter((e) => !(opts.excluded || []).some((x) => findChampion(x)?.id === e.champ.id));
    const slots = opts.nodes && opts.nodes.length ? opts.nodes : Array.from({ length: opts.count || 5 }, () => null);
    const cells = [];
    entries.forEach((e, i) => slots.forEach((s, j) => cells.push({ i, j, r: scoreDefender(e.champ, s, { ...opts, rosterEntry: e }) })));
    cells.sort((a, b) => b.r.score - a.r.score);
    const usedI = new Set(), usedJ = new Set(), placements = [];
    for (const c of cells) {
      if (usedI.has(c.i) || usedJ.has(c.j)) continue;
      usedI.add(c.i); usedJ.add(c.j);
      placements.push({ slot: c.j, node: slots[c.j], entry: entries[c.i], result: c.r });
      if (usedJ.size === slots.length) break;
    }
    placements.sort((a, b) => a.slot - b.slot);
    const ranking = entries
      .map((e) => ({ entry: e, result: scoreDefender(e.champ, null, { ...opts, rosterEntry: e }) }))
      .sort((a, b) => b.result.score - a.result.score);
    return { placements, ranking };
  }

  // ---------------- lookup helpers ----------------
  function describe(champ) {
    const c = findChampion(champ);
    const i = info.get(c.id);
    const group = { buffs: [], debuffs: [], passiveSelf: [], passiveOpp: [], other: [] };
    for (const [id, type, target] of c.a) {
      const nm = abilityName(id);
      if (type === 1 && target === 1) group.buffs.push(nm);
      else if (type === 1 && target === 2) group.debuffs.push(nm);
      else if (type === 2 && target === 1) group.passiveSelf.push(nm);
      else if (type === 2 && target === 2) group.passiveOpp.push(nm);
      else group.other.push(nm);
    }
    const imms = { full: [], partial: [] };
    for (const im of c.im) {
      const rec = db.immunities[im];
      if (!rec) continue;
      if (rec.q === "") imms.full.push(rec.n);
      else imms.partial.push(`${rec.n} (${(rec.note || rec.q).toLowerCase()})`);
    }
    return {
      champion: c,
      className: className(c.c),
      tags: c.t.map(tagName),
      awTags: c.t.filter((t) => t.startsWith("AW")).map(tagName),
      style: c.t.filter((t) => /^S\d$/.test(t)).map(tagName),
      abilities: group,
      immunities: imms,
      reacts: [...i.re].map(immName),
      counters: [...i.xc].map((id) => byId.get(id)?.n).filter(Boolean),
      countersAbilities: [...i.xa].map(abilityName),
      counteredBy: (c.cb || []).map((id) => byId.get(id)?.n).filter(Boolean),
    };
  }

  return {
    db, weights: W, nodeLibrary,
    findChampion, searchChampions, abilityId, abilityName, tagName, className, resolveNode,
    scoreAttack, rankAttackers, planPath, scoreDefender, planDefense, describe, tierFor,
  };
}
