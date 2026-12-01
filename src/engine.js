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
  abilityCounterCap: 24, // total for countering the defender's own abilities
  immuneDamage: 4,     // attacker fully immune to a damaging effect the defender/node inflicts
  immuneControl: 3,    // ...to a control effect (stun, power control, nullify...)
  immuneCap: 14,
  purifyShare: 0.75,   // purifying an incoming debuff is worth this share of being immune to it
  wastedDamage: 10,    // scaled by the share of your damage effects the defender is immune to
  react: 6,            // defender punishes an effect you inflict
  reactCap: 12,
  nodeTag: 14,         // mcoc.gg tags the attacker for this node
  nodeWant: 6,
  nodeWantCap: 18,
  nodeCap: 18,         // total credit per node (tag + best ability counter + wants)
  projectile: 12,      // on a node that punishes contact: scaled by the share of basic hits that are projectiles
  nodePunish: 6,
  resist: 6,           // defender's physical / energy resistance against the attacker's basic hit types
  resistK: 3000,       // damage reduction from a resistance rating R: R / (|R| + resistK)
  nodeBuffPunish: 2,   // a node that punishes the attacker's own buffs (Power Snack): per buff...
  nodeBuffPunishCap: 8,
  classEdge: 10,        // calibrated: scripts/calibrate.mjs (5 -> 10 lifts AUC 0.84 -> 0.87 on mcoc.gg's listed counters)
  tactic: 8,
  rank5: 6,           // fallback when a champion has no prestige data
  ascLevel: 2,
  piRef: 33210,       // roster strength: prestige relative to a typical 7-star R4...
  piScale: 25,        // ...so R4 A2 ~ +4, R5 ~ +5, R5 A2 ~ +10, a 6-star-only champion ~ -12
  fightKnee: 40,       // path planner: fight scores count in full up to here...
  fightCurve: 10,      // ...and on a log curve above it: knee + curve * ln(1 + (score - knee) / curve)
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
  defNodeFit: 12,      // node adds a problem the defender's best attackers don't already solve
};

const BIG_COUNTERS = new Set([
  "Unstoppable", "Evade", "Miss", "Phase", "Auto-Block", "Indestructible", "Immortality",
  "Death Immunity", "Unblockable", "True Accuracy", "Invisible", "Regeneration", "Untouchable",
]);

// Immunity base ids that are damage (vs control).
const DAMAGE_IMMS = new Set(["I1", "I2", "I4", "I5", "I6", "I7", "I8", "I19", "I38", "I46", "I48", "I60", "I23"]);

// Effects that hit you as instant power changes, not debuffs: purify can't touch
// them. Only used when the data has no mcoc.gg immunity rules (older exports);
// the rules list no purify for these either.
const NOT_PURIFIABLE = new Set(["I18", "I21", "I23", "I46"]); // Power Steal, Power Drain, Power Burn, Energy Damage Effects

// mcoc.gg ability_type: [type, target]. type 1 = buff/debuff, 2 = passive,
// 3 = both (mcoc.gg's filter counts it as each), 0 = other.
const isDebuffType = (type) => type === 1 || type === 3;

const STYLE_DEF = new Set(["S4", "S5", "S6", "S7", "S8"]);
const CLASS_BEATS = { 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 1 }; // Cosmic>Tech>Mutant>Skill>Science>Mystic>Cosmic

// mcoc.gg AW tags: AW1-AW5 are nodes, the rest are season tactics.
export const NODE_TAGS = new Set(["AW1", "AW2", "AW3", "AW4", "AW5"]);

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

// ---------------- season maps ----------------
// data/season.json (scripts/build-season.mjs) -> library nodes and map lookups.
const slug = (s) => String(s).toLowerCase().replace(/[–—]/g, "-").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const SEASON_TIERS = [["easy-normal", "Easy / Normal"], ["intermediate", "Intermediate"], ["heroic", "Heroic"], ["challenger", "Challenger"], ["expert", "Expert"], ["elite", "Elite"]];
const NODE_FIELDS = ["grants", "inflicts", "inflictsPassive", "immune", "reacts", "punishes", "punishesBuffs", "defenderLikes", "wants", "contact", "weight"];

// The season's node effects as library nodes. Effects that match a hand-checked
// war node use that node; the rest become kind "season" nodes.
export function seasonNodes(season) {
  if (!season || !season.nodes) return [];
  const out = [];
  for (const def of Object.values(season.nodes)) {
    if (def.libraryId) continue;
    const node = { id: `s${season.season}-${slug(def.name)}`, name: def.name, kind: "season", desc: def.text || def.note || "", season: season.season };
    for (const f of NODE_FIELDS) if (def[f] !== undefined) node[f] = def[f];
    if (def.source) node.source = def.source;
    if (def.auto) node.auto = true;
    if (def.kind === "stat") node.stat = true;
    if (!def.text && !def.kind && !def.immune) node.undescribed = true;
    out.push(node);
  }
  return out;
}

// One node on a season map: its effects as node ids, the defenders that can be
// there, its boosts, and a fight weight from where it is (islands and boss).
export function seasonFight(season, tier, number) {
  const entry = season && season.maps && (season.maps[tier] || []).find((e) => e.node === Number(number));
  if (!entry) return null;
  const nodeIds = entry.effects.map((name) => {
    const def = season.nodes[name] || {};
    return def.libraryId || `s${season.season}-${slug(name)}`;
  });
  const weight = entry.group === "Final Boss Node" ? 2 : entry.group ? 1.5 : 1;
  return { node: entry.node, group: entry.group, boosts: entry.boosts, effects: entry.effects, nodeIds, defenders: entry.defenders, playerSlot: entry.playerSlot, weight };
}

// Champions banned on a tier this season.
export const seasonBans = (season, tier) => ((season && season.bans && season.bans[tier]) || {}).banned || [];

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

  const RULES = db.immunityRules || {};
  const CONDITIONAL_CODE = (code) => /CONDITIONAL/i.test((db.immunities[code] && db.immunities[code].note) || "");

  // What a defender punishes (mcoc.gg "react"): specific effects by immunity
  // base, any Debuff (I45/I45C), any damaging effect (I39 Damaging Effects,
  // I0 Damaging Debuffs), or an attacker ability (the "REACTION" codes, e.g.
  // I64R Unblockable, I63R Pierce, which have no immunity of their own).
  function resolveReacts(codes) {
    const out = { bases: new Set(), anyDebuff: false, damaging: false, abilities: new Set() };
    for (const code of codes) {
      const rec = db.immunities[code];
      if (!rec) continue;
      if (rec.base === "I45") { out.anyDebuff = true; continue; }
      if (rec.base === "I39" || rec.base === "I0") { out.damaging = true; continue; }
      const plain = Object.entries(db.immunities).find(([id, x]) => x.base === rec.base && x.q === "");
      if (plain) { out.bases.add(rec.base); continue; }
      // No plain immunity for this base: match it to an ability or effect by name.
      const k = norm(rec.n);
      const viaImm = Object.values(db.immunities).find((x) => x.q === "" && [k, k + "effect", k + "effects"].includes(norm(x.n)));
      if (viaImm) { out.bases.add(viaImm.base); continue; }
      const ab = Object.entries(db.abilities).find(([, a]) => norm(a.n) === k);
      if (ab) { out.abilities.add(Number(ab[0])); if (ab[1].imm) out.bases.add(db.immunities[ab[1].imm]?.base || ab[1].imm); }
    }
    return out;
  }

  // Share of a champion's basic hits (mediums, lights, heavy) that are
  // projectiles, from mcoc.gg's hit data ([CP, CE, PP, PE] counts). null if unknown.
  function projectileShare(c) {
    if (!c.h) return null;
    const total = c.h.reduce((a, b) => a + b, 0);
    return total ? (c.h[2] + c.h[3]) / total : null;
  }

  // The defender's resistance to the attacker's basic hits: physical and energy
  // resistance (mcoc.gg stats) weighted by the attacker's physical / energy hit
  // counts. Negative resistance is a weakness. Returns a damage-reduction
  // fraction (negative = extra damage), or null when either side is unknown.
  function resistAgainst(A, D) {
    if (!A.h || !D || !D.ss) return null;
    const phys = A.h[0] + A.h[2], energy = A.h[1] + A.h[3];
    if (phys + energy === 0) return null;
    const R = (phys * D.ss[7] + energy * D.ss[8]) / (phys + energy);
    return R ? R / (Math.abs(R) + W.resistK) : 0;
  }

  // Precompute per-champion sets. buildInfo(c, noSig) leaves out what only the
  // Signature Ability gives (c.sg: ability ids, c.sgi: immunity codes, c.sgx:
  // countered abilities), for champions that aren't awakened.
  function buildInfo(c, noSig) {
    const skipA = new Set(noSig ? c.sg || [] : []), skipI = new Set(noSig ? c.sgi || [] : []), skipX = new Set(noSig ? c.sgx || [] : []);
    const kit = c.a.filter(([id]) => !skipA.has(id));
    const imCodes = c.im.filter((x) => !skipI.has(x));
    const abil = new Set(kit.map((x) => x[0]));
    const fullImm = new Set(), partImm = new Set();
    for (const im of imCodes) {
      const rec = db.immunities[im];
      if (!rec) continue;
      (rec.q === "" ? fullImm : partImm).add(rec.base);
    }
    // Effects this champ puts on the opponent that map to an immunity.
    const inflicts = new Map(); // immBase -> ability id
    const debuffBases = new Set(); // bases inflicted as debuffs (purifiable), not passives
    const otherDebuffs = [];       // debuffs with no matching immunity
    for (const [id, type, target] of kit) {
      if (target !== 2) continue;
      const imm = db.abilities[id] && db.abilities[id].imm;
      const base = imm ? (db.immunities[imm] ? db.immunities[imm].base : imm) : null;
      if (base && (isDebuffType(type) || !inflicts.has(base))) inflicts.set(base, id); // name the debuff over a passive
      if (isDebuffType(type)) { if (base) debuffBases.add(base); else otherDebuffs.push(id); }
    }
    return {
      abil, fullImm, partImm, inflicts, debuffBases, otherDebuffs, imCodes: new Set(imCodes), projectile: projectileShare(c),
      selfBuffs: [...new Set(kit.filter(([, type, target]) => isDebuffType(type) && target === 1).map(([id]) => id))],
      tags: new Set(c.t), xc: new Set(c.xc || []), xa: new Set((c.xa || []).filter((id) => !skipX.has(id))), re: resolveReacts(c.re || []),
    };
  }
  const info = new Map();
  for (const c of db.champions) info.set(c.id, buildInfo(c, false));
  const unawakenedInfo = new Map();
  // The kit to score: without Signature Ability effects when the roster says
  // the champion isn't awakened (awakened unless told otherwise).
  const baseInfo = (c, entry) => {
    if (!entry || entry.awakened !== false || !(c.sg || c.sgi || c.sgx)) return info.get(c.id);
    if (!unawakenedInfo.has(c.id)) unawakenedInfo.set(c.id, buildInfo(c, true));
    return unawakenedInfo.get(c.id);
  };

  // How a champion copes with an effect being put on them, by mcoc.gg's own
  // immunity rules (db.immunityRules): full immunity, partial (conditional,
  // potency or duration), and purify (1, or 0.5 for a conditional purify).
  // Immunity to all Debuffs covers any debuff. Only debuffs can be purified.
  function coverage(ai, base, debuff) {
    const r = RULES[base];
    const has = (list) => (list || []).some((x) => ai.imCodes.has(x));
    const allDebuffs = debuff && ai.imCodes.has("I45");
    if (!r) {
      return { full: ai.fullImm.has(base) || allDebuffs, partial: ai.partImm.has(base), purify: debuff && !NOT_PURIFIABLE.has(base) ? legacyPurify(ai) : 0 };
    }
    let purify = 0;
    if (debuff) for (const x of r.purify || []) if (ai.imCodes.has(x)) purify = Math.max(purify, CONDITIONAL_CODE(x) ? 0.5 : 1);
    return { full: has(r.full) || allDebuffs, partial: has(r.conditional) || has(r.potency) || has(r.duration), purify };
  }
  // Debuffs with no immunity of their own (Fear, Marked...): covered by Debuffs
  // immunity, partly by conditional Debuffs immunity or Tranquilize, and purified
  // by the purifies mcoc.gg counts for a plain non-damage debuff (Armor Break's list).
  function coverageOther(ai) {
    let purify = 0;
    for (const x of (RULES.I14 && RULES.I14.purify) || []) if (ai.imCodes.has(x)) purify = Math.max(purify, CONDITIONAL_CODE(x) ? 0.5 : 1);
    if (!RULES.I14) purify = legacyPurify(ai);
    return { full: ai.imCodes.has("I45"), partial: ai.imCodes.has("I45C") || ai.imCodes.has("T1"), purify };
  }
  // ---------- synergies ----------
  // db.synergies: { id: { n: name, l: [[owner, [partners]]] } }; champions carry
  // what each synergy grants them (sa abilities, si immunities, sx counters).
  const SYN = db.synergies || {};
  const synOf = new Map(); // champ id -> Map(synergy id -> { abil: [[id, type, target]], imm: [codes], xa: [ids] })
  for (const c of db.champions) {
    const m = new Map();
    const get = (sid) => m.get(sid) || m.set(sid, { abil: [], imm: [], xa: [] }).get(sid);
    for (const [id, type, target, sid] of c.sa || []) get(sid).abil.push([id, type, target]);
    for (const [code, sid] of c.si || []) get(sid).imm.push(code);
    for (const [id, sid] of c.sx || []) get(sid).xa.push(id);
    synOf.set(c.id, m);
  }
  // A synergy is on for a champion when it owns it and a listed partner is on
  // the team, or it's a listed partner and the owner is on the team.
  function synergyActive(id, sid, team) {
    for (const [owner, group] of (SYN[sid] && SYN[sid].l) || []) {
      if (owner === id && group.some((g) => g !== id && team.has(g))) return true;
      if (owner !== id && group.includes(id) && team.has(owner)) return true;
    }
    return false;
  }
  const activeSynergies = (id, team) => [...synOf.get(id).keys()].filter((sid) => synergyActive(id, sid, team));
  // Champions who would switch a synergy on for this champion.
  function synergyPartners(id, sid) {
    const out = new Set();
    for (const [owner, group] of (SYN[sid] && SYN[sid].l) || []) {
      if (owner === id) group.forEach((g) => g !== id && out.add(g));
      else if (group.includes(id)) out.add(owner);
    }
    return out;
  }
  // "Armor Break; immune to Bleed; counters Evade"
  function synergyGrants(id, sid) {
    const g = synOf.get(id).get(sid);
    if (!g) return "";
    return [
      g.abil.length ? [...new Set(g.abil.map(([a]) => abilityName(a)))].join(", ") : "",
      g.imm.length ? "immune to " + [...new Set(g.imm.map((x) => { const r = db.immunities[x]; return r ? r.n + (r.q ? ` (${(r.note || r.q).toLowerCase()})` : "") : x; }))].join(", ") : "",
      g.xa.length ? "counters " + [...new Set(g.xa.map(abilityName))].join(", ") : "",
    ].filter(Boolean).join("; ");
  }
  // A champion's kit with some synergies switched on.
  const withCache = new Map();
  // A champion's kit with some synergies (sids) and attacker tactics (tacs) switched on.
  function infoWith(id, sids, tacs, unawakened) {
    sids = sids || []; tacs = tacs || [];
    const base = unawakened ? baseInfo(byId.get(id), { awakened: false }) : info.get(id);
    if (!sids.length && !tacs.length) return base;
    const key = id + "|" + [...sids].sort((a, b) => a - b).join(",") + "|" + [...tacs].sort().join(",") + (unawakened ? "|u" : "");
    if (withCache.has(key)) return withCache.get(key);
    const b = base;
    const x = { ...b, abil: new Set(b.abil), fullImm: new Set(b.fullImm), partImm: new Set(b.partImm), imCodes: new Set(b.imCodes),
      inflicts: new Map(b.inflicts), debuffBases: new Set(b.debuffBases), otherDebuffs: [...b.otherDebuffs], xa: new Set(b.xa) };
    const groups = [...sids.map((sid) => synOf.get(id).get(sid)), ...tacs.map((t) => tacticKit(t))];
    for (const g of groups) {
      if (!g) continue;
      for (const [aid, type, target] of g.abil) {
        x.abil.add(aid);
        if (target !== 2) continue;
        const imm = db.abilities[aid] && db.abilities[aid].imm;
        const base = imm ? (db.immunities[imm] ? db.immunities[imm].base : imm) : null;
        if (base && (isDebuffType(type) || !x.inflicts.has(base))) x.inflicts.set(base, aid);
        if (isDebuffType(type)) { if (base) x.debuffBases.add(base); else x.otherDebuffs.push(aid); }
      }
      for (const code of g.imm) {
        const rec = db.immunities[code];
        if (!rec) continue;
        x.imCodes.add(code);
        (rec.q === "" ? x.fullImm : x.partImm).add(rec.base);
      }
      for (const aid of g.xa) x.xa.add(aid);
    }
    withCache.set(key, x);
    return x;
  }
  // ---------- season tactics ----------
  // db.tactics: { AW18: { n, side, text } } from mcoc.gg; nodeLibrary.tactics:
  // the scoring effects for each (defense: node fields; attack: gains/counters).
  const TACT = (nodeLibrary && nodeLibrary.tactics) || {};
  const tacticInfo = (tag) => (db.tactics || {})[tag];
  // A defense tactic as a node on the defenders that have its tag.
  const tacticNodeCache = new Map();
  function tacticNode(tag) {
    const t = tacticInfo(tag);
    if (!t || t.side !== "defense" || !TACT[tag]) return null;
    if (!tacticNodeCache.has(tag)) {
      const { why, ...fields } = TACT[tag];
      tacticNodeCache.set(tag, resolveNode({ id: "tactic-" + tag, name: `${t.n} tactic`, kind: "tactic", desc: t.text, counterTags: [], ...fields }));
    }
    return tacticNodeCache.get(tag);
  }
  // An attack tactic as additions to the attacker's kit: { abil: [[id, type, target]], imm: [], xa: [ids] }.
  const tacticKitCache = new Map();
  function tacticKit(tag) {
    const t = tacticInfo(tag);
    if (!t || t.side !== "attack" || !TACT[tag]) return null;
    if (!tacticKitCache.has(tag)) {
      const spec = TACT[tag];
      const abil = (spec.gains || []).map(([name, who]) => [abilityId(name), 2, who === "opponent" ? 2 : 1]).filter(([id]) => id != null);
      const xa = (spec.counters || []).map(abilityId).filter((id) => id != null);
      tacticKitCache.set(tag, { abil, imm: [], xa });
    }
    return tacticKitCache.get(tag);
  }
  // The selected tactics that apply to this champion (it has the tag).
  const attackTacticsFor = (id, opts) => (opts.attackerTactics || []).filter((t) => info.get(id).tags.has(t) && tacticKit(t));
  const defenseTacticNodes = (D, opts) => (D ? (opts.defenderTactics || []).filter((t) => info.get(D.id).tags.has(t)).map(tacticNode).filter(Boolean) : []);

  const teamIds = (list, self) => { const t = new Set((list || []).map((x) => findChampion(x)?.id).filter(Boolean)); t.delete(self); return t; };

  // Without rules: any Purify/Cleanse immunity code counts, conditional ones half.
  function legacyPurify(ai) {
    let f = 0;
    for (const x of ai.imCodes) if (/^[PC]\d/.test(x)) f = Math.max(f, CONDITIONAL_CODE(x) ? 0.5 : 1);
    return f;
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

  const counterValue = (abilityNm) => (BIG_COUNTERS.has(abilityNm) ? W.abilityCounterBig : W.abilityCounter);

  // Effect name -> immunity base id ("Bleed" -> I1, "Debuffs" -> I45), by
  // immunity name or by an ability that maps to an immunity.
  const immByName = new Map();
  for (const [id, im] of Object.entries(db.immunities)) {
    if (im.q !== "") continue;
    const k = norm(im.n);
    if (!immByName.has(k) || (id.startsWith("I") && !immByName.get(k).startsWith("I"))) immByName.set(k, im.base);
  }
  function effectBase(name) {
    const k = norm(name);
    if (immByName.has(k)) return immByName.get(k);
    if (k.endsWith("s") && immByName.has(k.slice(0, -1))) return immByName.get(k.slice(0, -1));
    const id = abilityId(name);
    const imm = id != null && db.abilities[id] && db.abilities[id].imm;
    return imm ? (db.immunities[imm] ? db.immunities[imm].base : imm) : null;
  }

  // Node "reacts" are effect bases; Debuffs (I45) and damaging effects mean any.
  function resolveReactBases(bases) {
    const out = { bases: new Set(), anyDebuff: false, damaging: false, abilities: new Set() };
    for (const b of bases) {
      if (b === "I45") out.anyDebuff = true;
      else if (b === "I39" || b === "I0") out.damaging = true;
      else out.bases.add(b);
    }
    return out;
  }

  // Library lookups by id or name, rebuilt whenever the library's contents
  // change (the page swaps nodes in and out of the same array).
  let libIndex = null, libSnap = [];
  function libraryNode(key) {
    const arr = nodeLibrary.nodes;
    if (!libIndex || libSnap.length !== arr.length || arr.some((x, i) => x !== libSnap[i])) {
      libIndex = new Map(); libSnap = arr.slice();
      for (const x of arr) { if (!libIndex.has(x.id)) libIndex.set(x.id, x); const k = "~" + norm(x.name); if (!libIndex.has(k)) libIndex.set(k, x); }
    }
    return libIndex.get(key) || libIndex.get("~" + norm(key)) || null;
  }
  const resolvedNodes = new WeakMap();

  function resolveNode(n) {
    if (!n) return null;
    if (n._resolved) return n;
    if (typeof n === "string") n = libraryNode(n);
    if (!n) return null;
    if (resolvedNodes.has(n)) return resolvedNodes.get(n);
    const r = resolveRaw(n);
    resolvedNodes.set(n, r);
    return r;
  }
  function resolveRaw(n) {
    const ids = (arr) => (arr || []).map(abilityId).filter((x) => x != null);
    return {
      ...n,
      _grants: ids(n.grants),
      _wants: ids(n.wants),
      _punishes: ids(n.punishes),
      _defLikes: ids(n.defenderLikes),
      _inflictImm: ids(n.inflicts).map((id) => db.abilities[id] && db.abilities[id].imm).filter(Boolean),
      // Passive effects on the attacker (Arrogance's Falter): immunity helps, purify doesn't.
      _inflictPassiveImm: ids(n.inflictsPassive).map((id) => db.abilities[id] && db.abilities[id].imm).filter(Boolean),
      _punishBuffs: !!n.punishesBuffs,
      _tags: n.counterTags || [],
      _immune: (n.immune || []).map(effectBase).filter(Boolean),
      _reacts: (n.reacts || []).map(effectBase).filter(Boolean),
      _weight: Math.min(3, Math.max(0.25, Number(n.weight) || 1)),
      _contact: n.contact === "punished",
      _resolved: true,
    };
  }

  // A fight with the path-wide nodes added (no duplicates).
  function withPathNodes(fight, pathNodes = []) {
    if (!pathNodes || !pathNodes.length) return fight;
    const key = (n) => (typeof n === "string" ? n : n.id || n.name);
    const own = fight.nodes || [];
    return { ...fight, nodes: [...pathNodes.filter((p) => !own.some((n) => key(n) === key(p))), ...own] };
  }

  // The problems in a fight an attacker should have an answer for: the
  // defender's big defensive abilities (Evade, Unstoppable, Regeneration...),
  // each node as a whole, and each effect a node puts on the attacker.
  function fightThreats(fight, opts = {}) {
    const D = fight.defender ? findChampion(fight.defender) : null;
    const nodes = [...(fight.nodes || []).map(resolveNode).filter(Boolean), ...defenseTacticNodes(D, opts)];
    const out = [];
    if (D) {
      for (const [id] of D.a) {
        const a = db.abilities[id];
        // A listed mcoc.gg counter for the defender is taken to handle their kit.
        if (a && a.def && BIG_COUNTERS.has(a.n)) out.push({ label: `${D.n}'s ${a.n}`, handles: (ai) => ai.xc.has(D.id) || ai.xa.has(id) });
      }
    }
    for (const n of nodes) {
      if (n._contact) out.push({ label: `Contact hits (${n.name})`, handles: (ai) => (ai.projectile || 0) >= 0.5 });
      if (n._tags.length || n._grants.length || n._wants.length) {
        out.push({ label: `${n.name} node`, handles: (ai) => n._tags.some((t) => ai.tags.has(t)) || n._grants.some((id) => ai.xa.has(id)) || n._wants.some((id) => ai.abil.has(id)) });
      }
      for (const imm of n._inflictPassiveImm) {
        const b = db.immunities[imm]?.base || imm;
        out.push({ label: `${immName(imm)} (${n.name})`, handles: (ai) => { const cv = coverage(ai, b, false); return cv.full || cv.partial; } });
      }
      for (const imm of n._inflictImm) {
        const b = db.immunities[imm]?.base || imm;
        out.push({ label: `${immName(imm)} (${n.name})`, handles: (ai) => { const cv = coverage(ai, b, true); return cv.full || cv.partial || cv.purify >= 0.5; } });
      }
    }
    for (const name of fight.grants || []) {
      const id = abilityId(name);
      if (id != null) out.push({ label: `Defender gains ${abilityName(id)}`, handles: (ai) => ai.xa.has(id) });
    }
    return out;
  }

  // Threats in a fight this attacker has no answer for.
  function unanswered(attacker, fight, teammates, opts = {}) {
    const A = findChampion(attacker);
    const ai = infoWith(A.id, teammates && teammates.length ? activeSynergies(A.id, teamIds(teammates, A.id)) : [], attackTacticsFor(A.id, opts), !!(opts.rosterEntry && opts.rosterEntry.awakened === false));
    return fightThreats(fight, opts).filter((t) => !t.handles(ai)).map((t) => t.label);
  }

  // A roster champion's prestige from mcoc.gg: 7-star R4/R5 with ascension, or
  // the top prestige of a champion that only goes to 6 stars. null if unknown.
  function prestige(c, entry) {
    if (!c || !entry) return null;
    if (c.p && (entry.rank === 4 || entry.rank === 5)) {
      const v = c.p[(entry.rank === 5 ? 3 : 0) + Math.min(2, entry.asc || 0)];
      return v || c.p[entry.rank === 5 ? 3 : 0];
    }
    if (!c.p && c.pm && (c.st || 7) < 7) return c.pm;
    return null;
  }

  function rosterBonus(entry, reasons) {
    if (!entry) return 0;
    const pi = prestige(entry.champ || findChampion(entry.name), entry);
    let pts;
    if (pi) pts = Math.round(W.piScale * (pi / W.piRef - 1) * 10) / 10;
    else pts = (entry.rank >= 5 ? W.rank5 : 0) + (entry.asc || 0) * W.ascLevel;
    const label = `R${entry.rank}${entry.asc ? ` A${entry.asc}` : ""}${pi ? ` · ${String(pi).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} prestige` : ""}`;
    if (pts) reasons.push({ pts, text: label, kind: "roster" });
    return pts;
  }

  // ---------------- attack ----------------
  function scoreAttack(attacker, fight = {}, opts = {}) {
    const A = findChampion(attacker);
    const D = findChampion(fight.defender);
    // The fight's nodes, plus the defender's season tactic when it's selected and they have the tag.
    const nodes = [...(fight.nodes || []).map(resolveNode).filter(Boolean), ...defenseTacticNodes(D, opts)];
    // Synergies: given directly (synergyIds) or worked out from teammates.
    const syn = opts.synergyIds || (opts.teammates && opts.teammates.length ? activeSynergies(A.id, teamIds(opts.teammates, A.id)) : []);
    const ai = infoWith(A.id, syn, attackTacticsFor(A.id, opts), !!(opts.rosterEntry && opts.rosterEntry.awakened === false));
    const di = D ? info.get(D.id) : null;
    const reasons = [];
    let score = 0;
    const add = (pts, text, kind) => { if (!pts) return; score += pts; reasons.push({ pts, text, kind }); };

    // 1. Direct counter from mcoc.gg
    if (D && ai.xc.has(D.id)) add(W.direct, `mcoc.gg lists as a counter for ${D.n}`, "direct");

    // 2. The defender's own defensive abilities. Node grants are scored per node in step 6.
    const defThreats = new Set();
    if (D) for (const [id] of D.a) if (db.abilities[id] && db.abilities[id].def) defThreats.add(id);
    let abPts = 0; const abNames = [];
    for (const id of defThreats) {
      if (!ai.xa.has(id)) continue;
      const nm = abilityName(id);
      abPts += counterValue(nm);
      abNames.push(nm);
    }
    if (abPts) add(Math.min(W.abilityCounterCap, abPts), `Counters ${D.n}'s ${abNames.join(", ")}`, "ability");

    // 3. Handling what the defender/node puts on you: immune (full credit),
    // can purify it (purifyShare, by purify type), partly immune (half).
    // Only debuffs can be purified: a defender's passives and instant power
    // effects can't.
    const incoming = new Map(); // key -> { base, label, debuff }
    if (di) {
      for (const [base, abilId] of di.inflicts) incoming.set(base, { base, src: D.n, name: abilityName(abilId), debuff: di.debuffBases.has(base) });
      for (const abilId of di.otherDebuffs) incoming.set(`a${abilId}`, { base: null, src: D.n, name: abilityName(abilId), debuff: true });
    }
    for (const n of nodes) for (const imm of n._inflictImm) {
      const b = db.immunities[imm]?.base || imm;
      if (!incoming.has(b)) incoming.set(b, { base: b, src: n.name, node: true, name: immName(imm), debuff: true });
    }
    for (const n of nodes) for (const imm of n._inflictPassiveImm) {
      const b = db.immunities[imm]?.base || imm;
      if (!incoming.has(b)) incoming.set(b, { base: b, src: n.name, node: true, name: immName(imm), debuff: false });
    }
    let immPts = 0; const immHits = [], purHits = [];
    for (const inc of incoming.values()) {
      const { base, debuff } = inc;
      const val = base && DAMAGE_IMMS.has(base) ? W.immuneDamage : W.immuneControl;
      const cv = base ? coverage(ai, base, debuff) : coverageOther(ai);
      if (cv.full) { immPts += val; immHits.push(inc); continue; }
      const part = cv.partial ? 0.5 : 0;
      const pur = debuff ? cv.purify * W.purifyShare : 0;
      if (pur && pur >= part) { immPts += val * pur; purHits.push(inc); }
      else if (part) { immPts += val * part; immHits.push({ ...inc, name: inc.name + " (partial)" }); }
    }
    // "Medusa's Bleed, Stun" / "Bleed, Poison (Damage over time node)"
    const bySource = (hits) => {
      const groups = new Map();
      for (const h of hits) { if (!groups.has(h.src)) groups.set(h.src, { node: h.node, names: [] }); groups.get(h.src).names.push(h.name); }
      return [...groups].map(([src, g]) => (g.node ? `${g.names.join(", ")} (${src})` : `${src}'s ${g.names.join(", ")}`)).join("; ");
    };
    const handled = [immHits.length ? `Immune to ${bySource(immHits)}` : "", purHits.length ? `Purifies ${bySource(purHits)}` : ""].filter(Boolean);
    if (immPts) add(Math.round(Math.min(W.immuneCap, immPts) * 10) / 10, handled.join("; "), "immune");

    // 4. Your damage effects the defender ignores; 5. defender reacts to them.
    // Both come from the defender and from nodes ("immune", "reacts").
    const nodeImm = new Map(), nodeRe = new Map(); // base -> node name
    for (const n of nodes) {
      for (const b of n._immune) if (!nodeImm.has(b)) nodeImm.set(b, n.name);
      for (const b of n._reacts) if (!nodeRe.has(b)) nodeRe.set(b, n.name);
    }
    const from = (srcs) => { const u = [...new Set(srcs)]; return u.length === 1 && D && u[0] === D.n ? D.n : `Defender (${u.join(", ")})`; };
    const mine = [...ai.inflicts.entries()].filter(([b]) => DAMAGE_IMMS.has(b));
    if (mine.length && (di || nodeImm.size)) {
      // The defender's own full immunity (by mcoc.gg's rules, incl. all-Debuffs immunity), or a node's.
      const immuneTo = (b) => {
        const debuff = ai.debuffBases.has(b);
        if (di && coverage(di, b, debuff).full) return D.n;
        return nodeImm.get(b) || (debuff ? nodeImm.get("I45") : null) || null;
      };
      const blocked = mine.filter(([b]) => immuneTo(b));
      if (blocked.length) add(-Math.round(W.wastedDamage * (blocked.length / mine.length)), `${from(blocked.map(([b]) => immuneTo(b)))} is immune to your ${blocked.map(([, id]) => abilityName(id)).join(", ")}`, "wasted");
    }
    // What the defender (or a node) punishes you for: specific effects, any
    // debuff, any damaging effect, or abilities like Unblockable.
    const rxHits = []; // [name, source, weight]
    const reacts = [];
    if (di) reacts.push([di.re, D.n, 1]);
    for (const n of nodes) if (n._reacts.length) reacts.push([resolveReactBases(n._reacts), n.name, n._weight]);
    const seen = new Set();
    let rxWeight = 1;
    const hit = (name, src) => { if (!seen.has(name)) { seen.add(name); rxHits.push([name, src, rxWeight]); } };
    for (const [r, src, w] of reacts) {
      rxWeight = w;
      for (const [b, id] of ai.inflicts) if (r.bases.has(b)) hit(abilityName(id), src);
      if (r.anyDebuff && (ai.debuffBases.size || ai.otherDebuffs.length)) hit("Debuffs", src);
      if (r.damaging && [...ai.inflicts.keys()].some((b) => DAMAGE_IMMS.has(b))) hit("damaging effects", src);
      for (const id of r.abilities) if (ai.abil.has(id)) hit(abilityName(id), src);
    }
    // A node's weight scales its reactions (Limber is mild); the defender's own count in full.
    if (rxHits.length) add(-Math.round(Math.min(W.reactCap, rxHits.reduce((a, x) => a + W.react * x[2], 0)) * 10) / 10, `${from(rxHits.map((x) => x[1]))} reacts to ${rxHits.map((x) => x[0]).join(", ")}`, "react");

    // 6. Nodes. Each node is one problem to solve, so its credit is capped as a
    // whole: the tag, the best single counter to what it grants (Evade and Miss
    // are the same problem), and the abilities it calls for.
    // A node's weight (0.25-3, default 1) scales how much answering it matters.
    const groups = nodes.map((n) => ({ name: n.name, tags: n._tags, grants: n._grants, wants: n._wants, punishes: n._punishes, weight: n._weight, contact: n._contact, punishBuffs: n._punishBuffs }));
    const extra = (fight.grants || []).map(abilityId).filter((id) => id != null);
    if (extra.length) groups.push({ name: "Defender gains", tags: [], grants: extra, wants: [], punishes: [], weight: 1 });
    for (const g of groups) {
      let pts = 0; const parts = [];
      if (g.tags.some((t) => ai.tags.has(t))) { pts += W.nodeTag; parts.push("mcoc.gg tags for it"); }
      let best = 0; const countered = [];
      for (const id of g.grants) {
        if (defThreats.has(id) || !ai.xa.has(id)) continue; // already credited against the defender
        const nm = abilityName(id);
        best = Math.max(best, counterValue(nm));
        countered.push(nm);
      }
      if (best) { pts += best; parts.push(`counters ${countered.join(", ")}`); }
      let w = 0; const wn = [];
      for (const id of g.wants) if (ai.abil.has(id)) { w += W.nodeWant; wn.push(abilityName(id)); }
      if (w) { pts += Math.min(W.nodeWantCap, w); parts.push(`brings ${wn.join(", ")}`); }
      // Contact-punishing nodes (Thorns and the like): projectile hits avoid them.
      if (g.contact && ai.projectile) { pts += Math.round(W.projectile * ai.projectile); parts.push(`${Math.round(ai.projectile * 100)}% of basic hits are projectiles`); }
      if (pts) add(Math.round(Math.min(W.nodeCap, pts) * g.weight * 10) / 10, `${g.name}: ${parts.join("; ")}`, "node");
      const pn = g.punishes.filter((id) => ai.abil.has(id)).map(abilityName);
      if (pn.length) add(-Math.round(W.nodePunish * pn.length * g.weight * 10) / 10, `${g.name} shuts down your ${pn.join(", ")}`, "node");
      if (g.punishBuffs && ai.selfBuffs.length) {
        const names = ai.selfBuffs.map(abilityName);
        add(-Math.round(Math.min(W.nodeBuffPunishCap, W.nodeBuffPunish * names.length) * g.weight * 10) / 10, `${g.name} punishes your buffs (${names.slice(0, 4).join(", ")}${names.length > 4 ? ", …" : ""})`, "node");
      }
    }

    // 7. Class
    if (D && CLASS_BEATS[A.c] === D.c) add(W.classEdge, `Class advantage vs ${className(D.c)}`, "class");
    else if (D && CLASS_BEATS[D.c] === A.c) add(-W.classEdge, `Class disadvantage vs ${className(D.c)}`, "class");

    // 7b. Damage type against the defender's resistances
    const rf = resistAgainst(A, D);
    if (rf) {
      const pts = -Math.round(W.resist * rf * 10) / 10;
      const energy = A.h[1] + A.h[3] > A.h[0] + A.h[2] ? "energy" : "physical";
      const rating = D.ss[energy === "energy" ? 8 : 7];
      if (Math.abs(pts) >= 0.5) add(pts, `${D.n} ${rf > 0 ? "resists" : "is weak to"} your ${energy} hits (${energy} resistance ${rating > 0 ? "+" : ""}${rating})`, "stats");
    }

    // 8. Tactics
    for (const t of opts.attackerTactics || []) if (ai.tags.has(t)) add(W.tactic, `Attacker tactic ${tagName(t).replace(/^AW: /, "#")}`, "tactic");

    // 9. Roster strength
    score += rosterBonus(opts.rosterEntry, reasons);

    reasons.sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts));
    const synergies = syn.map((sid) => ({ id: sid, name: SYN[sid] ? SYN[sid].n : `Synergy ${sid}`, grants: synergyGrants(A.id, sid) }));
    return { champion: A, score: Math.round(score * 10) / 10, reasons, tier: tierFor(score), synergies };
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

  // Every node of a tier's season map, rated for a roster: for each defender
  // that can be on the node, the roster's best attackers there. `worst` is the
  // best answer to the hardest of those defenders (you face whichever is
  // placed). Player-placed slots have no preset defender, so `open` holds the
  // best attackers for the node's effects alone and `worst` is null.
  // opts: excluded (names), attackerTactics, defenderTactics, pathNodes, top (default 3).
  function rateMap(season, tier, roster, opts = {}) {
    const map = season && season.maps && season.maps[tier];
    if (!map) return [];
    const skip = new Set(opts.excluded || []);
    const entries = (roster ? rosterEntries(roster) : db.champions.map((c) => ({ name: c.n, champ: c }))).filter((e) => !skip.has(e.champ.n));
    const tac = { attackerTactics: opts.attackerTactics || [], defenderTactics: opts.defenderTactics || [] };
    const top = opts.top || 3;
    const best = (fight) => entries
      .map((e) => ({ ...scoreAttack(e.champ, fight, { ...tac, rosterEntry: roster ? e : null }), entry: e }))
      .sort((a, b) => b.score - a.score).slice(0, top);
    return map.map((entry) => {
      const sf = seasonFight(season, tier, entry.node);
      const fightFor = (d) => withPathNodes({ defender: d, nodes: sf.nodeIds, grants: [] }, opts.pathNodes || []);
      const picks = sf.defenders.filter((d) => findChampion(d)).map((d) => ({ defender: findChampion(d), top: best(fightFor(d)) }));
      const open = !picks.length ? best(fightFor(null)) : null;
      const worst = picks.length ? Math.min(...picks.map((p) => (p.top[0] ? p.top[0].score : 0))) : null;
      return { ...sf, picks, open, worst, worstTier: worst === null ? null : tierFor(worst) };
    });
  }

  // Rank a tier's paths for a roster: each path's fights, with each node's
  // hardest possible defender for this roster (the pool defender your best
  // answer scores lowest against; none for player-placed slots), planned like
  // the Attack tab. `rated` is rateMap's result, so it's only worked out once.
  // opts: as planPath (teamSize, excluded, locked, tactics, pathNodes, synergies).
  function rankMapPaths(season, tier, roster, rated, opts = {}) {
    const layout = season && season.paths && season.paths[tier];
    if (!layout) return [];
    const byNode = new Map(rated.map((r) => [r.node, r]));
    return layout.map((nodes, i) => {
      const fights = nodes.map((n) => {
        const r = byNode.get(n);
        const hard = r && r.picks.length ? r.picks.reduce((a, b) => ((a.top[0]?.score ?? 0) <= (b.top[0]?.score ?? 0) ? a : b)).defender : null;
        return { mapNode: n, defender: hard ? hard.n : null, nodes: r ? r.nodeIds : [], grants: [], weight: r ? r.weight : 1, playerSlot: !!(r && r.playerSlot) };
      });
      // Player-placed nodes are unknown until the opponent places a defender, so
      // the team is planned for the preset fights; paths are compared per fight.
      const preset = fights.filter((f) => f.defender);
      const plan = planPath(roster, preset, { ...opts, limit: 1 });
      const team = plan.teams[0] || null;
      const weight = preset.reduce((a, f) => a + f.weight, 0);
      return { path: i + 1, nodes, fights, preset: preset.length, open: fights.filter((f) => !f.defender).map((f) => f.mapNode), team, perFight: team && weight ? Math.round(team.score / weight * 10) / 10 : null };
    }).sort((a, b) => (b.perFight ?? -Infinity) - (a.perFight ?? -Infinity) || (b.team?.weakest ?? 0) - (a.team?.weakest ?? 0));
  }

  function rankAttackers(roster, fight, opts = {}) {
    const entries = roster ? rosterEntries(roster) : db.champions.map((c) => ({ name: c.n, champ: c }));
    return entries
      .map((e) => ({ ...scoreAttack(e.champ, fight, { ...opts, rosterEntry: roster ? e : null }), entry: e }))
      .sort((a, b) => b.score - a.score);
  }

  // Synergies this attacker could switch on with someone in the roster that
  // would raise their score in this fight, best first:
  // [{ id, name, grants, partners: [names], gain }]
  function synergyHints(attacker, fight, roster, opts = {}) {
    const A = findChampion(attacker);
    const inRoster = new Set(rosterEntries(roster).map((e) => e.champ.id));
    inRoster.delete(A.id);
    const base = scoreAttack(A, fight, { ...opts, teammates: null, synergyIds: [] }).score;
    const out = [];
    for (const sid of synOf.get(A.id).keys()) {
      const partners = [...synergyPartners(A.id, sid)].filter((id) => inRoster.has(id));
      if (!partners.length) continue;
      const gain = Math.round((scoreAttack(A, fight, { ...opts, teammates: null, synergyIds: [sid] }).score - base) * 10) / 10;
      if (gain > 0) out.push({ id: sid, name: SYN[sid].n, grants: synergyGrants(A.id, sid), partners: partners.map((id) => byId.get(id).n), gain });
    }
    return out.sort((a, b) => b.gain - a.gain);
  }

  // How much a fight score counts toward a team: in full up to fightKnee, then
  // on a log curve (knee + curve * ln(1 + (s - knee) / curve)) that meets the
  // line smoothly and keeps rising slowly, so a safer answer still beats a
  // barely-good-enough one without one huge fight covering for a weak one.
  // Scores under fightFloor lose the shortfall again. Never decreases as s rises,
  // which the planner's search bound relies on.
  function fightCredit(s) {
    const k = W.fightKnee, c = W.fightCurve;
    const up = s <= k ? s : k + c * Math.log(1 + (s - k) / c);
    return up - Math.max(0, W.fightFloor - s);
  }

  // Pick the best team (default 3) to cover every fight on a path.
  //
  // Team score = sum over fights of credit(best member's score) x fight weight,
  // where credit (fightCredit) counts a score in full up to fightKnee, on a log
  // curve above it, and penalises anything under fightFloor, so one weak fight
  // costs more than a huge score elsewhere earns.
  // Members' synergies with each other count (opts.synergies !== false).
  //
  // The search is a branch and bound. Its bound uses each champion's best score
  // over every combination of synergies the roster could switch on for them, so
  // it never undercounts; each complete team is then scored with the synergies
  // it actually has. Only the best `limit` teams are kept.
  function planPath(roster, fights, opts = {}) {
    const teamSize = opts.teamSize || 3;
    const keep = opts.limit || 6;
    const useSyn = opts.synergies !== false;
    const locked = new Set((opts.locked || []).map((n) => findChampion(n)?.id).filter(Boolean));
    const excluded = new Set((opts.excluded || []).map((n) => findChampion(n)?.id).filter(Boolean));
    const entries = rosterEntries(roster).filter((e) => !excluded.has(e.champ.id));
    const valid = fights.filter((f) => f.defender || (f.nodes && f.nodes.length) || (f.grants && f.grants.length));
    if (!valid.length || !entries.length) return { teams: [], fights: valid, entries, matrix: [] };

    const resolved = valid.map((f) => { const g = withPathNodes(f, opts.pathNodes); return { ...g, nodes: (g.nodes || []).map(resolveNode).filter(Boolean) }; });
    // Fight weight: a boss (2) or mini-boss (1.5) counts more than a normal fight (1).
    const fw = valid.map((f) => Math.min(3, Math.max(0.25, Number(f.weight) || 1)));
    const F = valid.length;
    const credit = fightCredit;
    const scoreOpts = { ...opts, teammates: null };

    // Scores for entry i with a set of synergies on, per fight (cached).
    const rowCache = new Map();
    const row = (i, sids) => {
      const key = i + "|" + sids.join(",");
      if (!rowCache.has(key)) rowCache.set(key, resolved.map((f) => scoreAttack(entries[i].champ, f, { ...scoreOpts, rosterEntry: entries[i], synergyIds: sids })));
      return rowCache.get(key);
    };
    const matrix = entries.map((_, i) => row(i, [])); // without synergies

    // Synergies each entry could get from someone else in the roster.
    const rosterSet = new Set(entries.map((e) => e.champ.id));
    const possible = entries.map((e) => (useSyn && teamSize > 1
      ? [...synOf.get(e.champ.id).keys()].filter((sid) => [...synergyPartners(e.champ.id, sid)].some((p) => p !== e.champ.id && rosterSet.has(p))).sort((a, b) => a - b)
      : []));
    // Optimistic credit: the best over every combination of those synergies.
    const C = entries.map((_, i) => {
      const best = matrix[i].map((r) => r.score);
      const sids = possible[i];
      for (let mask = 1; mask < 1 << sids.length; mask++) {
        const on = sids.filter((_, b) => mask & (1 << b));
        row(i, on).forEach((r, j) => { if (r.score > best[j]) best[j] = r.score; });
      }
      return best.map((s, j) => credit(s) * fw[j]);
    });

    // Candidate pool: top 14 per fight (by optimistic credit) + locked. If that
    // leaves too few to fill the team, fall back to the whole roster.
    const pool = new Set();
    for (let j = 0; j < F; j++) {
      entries.map((e, i) => [i, C[i][j]]).sort((a, b) => b[1] - a[1]).slice(0, 14).forEach(([i]) => pool.add(i));
    }
    const isLocked = (i) => locked.has(entries[i].champ.id);
    const lockedIdx = entries.map((_, i) => i).filter(isLocked).slice(0, teamSize);
    let free = [...pool].filter((i) => !isLocked(i));
    if (free.length < teamSize - lockedIdx.length) free = entries.map((_, i) => i).filter((i) => !isLocked(i));
    const need = Math.min(Math.max(0, teamSize - lockedIdx.length), free.length);

    // Strongest overall candidates first, so good teams are found early and prune more.
    const total = (i) => C[i].reduce((a, b) => a + b, 0);
    free.sort((a, b) => total(b) - total(a));

    // suf[k][j] = best optimistic credit any of free[k..] gets on fight j.
    const suf = Array.from({ length: free.length + 1 }, () => new Array(F).fill(-Infinity));
    for (let k = free.length - 1; k >= 0; k--) for (let j = 0; j < F; j++) suf[k][j] = Math.max(suf[k + 1][j], C[free[k]][j]);

    // A complete team, scored with the synergies its members give each other.
    const evaluate = (idxs) => {
      const ids = new Set(idxs.map((i) => entries[i].champ.id));
      const rows = idxs.map((i) => {
        const id = entries[i].champ.id;
        return row(i, possible[i].filter((sid) => synergyActive(id, sid, ids)));
      });
      let sum = 0;
      const assign = [];
      for (let j = 0; j < F; j++) {
        let b = 0;
        for (let m = 1; m < idxs.length; m++) if (rows[m][j].score > rows[b][j].score) b = m;
        sum += credit(rows[b][j].score) * fw[j];
        const solo = matrix[idxs[b]][j].score;
        assign.push({ fight: j, index: idxs[b], result: rows[b][j], synergyGain: Math.round((rows[b][j].score - solo) * 10) / 10 });
      }
      return { sum, assign };
    };

    const top = []; // best `keep` teams, best first
    const better = (a, b) => a.score - b.score || a.weakest - b.weakest;
    const record = (idxs) => {
      const { sum, assign } = evaluate(idxs);
      const team = { score: Math.round(sum * 10) / 10, weakest: Math.min(...assign.map((a) => a.result.score)), members: idxs.map((i) => entries[i]), assign };
      if (top.length >= keep && better(team, top[top.length - 1]) <= 0) return;
      let at = top.findIndex((t) => better(team, t) > 0);
      if (at < 0) at = top.length;
      top.splice(at, 0, team);
      if (top.length > keep) top.pop();
    };

    const start = new Array(F).fill(-Infinity);
    for (const i of lockedIdx) for (let j = 0; j < F; j++) start[j] = Math.max(start[j], C[i][j]);

    const search = (from, chosen, cur) => {
      if (chosen.length === need) { record([...lockedIdx, ...chosen]); return; }
      const left = need - chosen.length;
      for (let k = from; k <= free.length - left; k++) {
        // Upper bound: every fight gets the best optimistic credit still
        // available. It only shrinks as k grows, so once it can't beat the
        // worst kept team, stop.
        if (top.length >= keep) {
          let bound = 0;
          for (let j = 0; j < F; j++) bound += Math.max(cur[j], suf[k][j]);
          if (bound < top[top.length - 1].score - 1e-9) break;
        }
        const i = free[k];
        const next = new Array(F);
        for (let j = 0; j < F; j++) next[j] = Math.max(cur[j], C[i][j]);
        chosen.push(i);
        search(k + 1, chosen, next);
        chosen.pop();
      }
    };
    if (need === 0) { if (lockedIdx.length) record(lockedIdx); } else search(0, [], start);

    const threats = resolved.map((f) => fightThreats(f, opts));
    for (const team of top) {
      const ids = new Set(team.members.map((m) => m.champ.id));
      const kit = (id) => infoWith(id, activeSynergies(id, ids), attackTacticsFor(id, opts), team.members.find((m) => m.champ.id === id)?.awakened === false);
      // Synergies on in this team that grant something: [{ name, members, grants }]
      team.synergies = [];
      for (const m of team.members) {
        for (const sid of activeSynergies(m.champ.id, ids)) {
          team.synergies.push({ id: sid, name: SYN[sid].n, champion: m.champ.n, grants: synergyGrants(m.champ.id, sid),
            with: [...synergyPartners(m.champ.id, sid)].filter((p) => ids.has(p)).map((p) => byId.get(p).n) });
        }
      }
      // What each fight's pick doesn't answer, and who on the team does.
      for (const a of team.assign) {
        const pickId = entries[a.index].champ.id;
        a.gaps = threats[a.fight].filter((t) => !t.handles(kit(pickId))).map((t) => ({
          label: t.label,
          others: team.members.filter((m) => m.champ.id !== pickId && t.handles(kit(m.champ.id))).map((m) => m.champ.n),
        }));
      }
    }
    return { teams: top, fights: valid, entries, matrix };
  }

  // A team's score on a path, scored the way planPath scores it (for checks).
  function teamScore(roster, fights, members, opts = {}) {
    const names = members.map((m) => findChampion(m).n);
    const entries = rosterEntries(roster).filter((e) => names.includes(e.champ.n));
    const credit = fightCredit;
    let sum = 0;
    for (const f of fights) {
      const fight = withPathNodes(f, opts.pathNodes);
      const best = Math.max(...entries.map((e) => scoreAttack(e.champ, fight, { ...opts, rosterEntry: e, teammates: opts.synergies === false ? null : names }).score));
      sum += credit(best) * Math.min(3, Math.max(0.25, Number(f.weight) || 1));
    }
    return Math.round(sum * 10) / 10;
  }

  // ---------------- defense ----------------

  // How well the strongest attackers in the game do against a defender, on a
  // node or not: the average of the top PRESSURE_K attack scores across every
  // champion (no roster bonus). Defense uses it to see whether a node adds a
  // new problem or just more credit for the attackers who already beat them.
  const PRESSURE_K = 5;
  const PRESSURE_POOL = 25; // attackers rescored on a node: top N vs the defender plus top N vs the node
  const pressureCache = new Map();
  const nodeKey = (n) => JSON.stringify([n.id, n.grants, n.inflicts, n.inflictsPassive, n.wants, n.punishes, n.punishesBuffs, n.counterTags, n.immune, n.reacts, n.weight, n.contact]);
  const affectsAttack = (n) => !!(n && (n._tags.length || n._grants.length || n._inflictImm.length || n._wants.length || n._punishes.length || n._immune.length || n._reacts.length || n._contact || n._inflictPassiveImm.length || n._punishBuffs));
  const topOf = (cands, fight) => cands
    .map((a) => ({ champion: a, score: scoreAttack(a, fight).score }))
    .sort((x, y) => y.score - x.score);
  // Top PRESSURE_POOL plus anyone tied with the last of them (node-only scores tie a lot at the cap).
  const poolOf = (list) => { const cut = list[Math.min(list.length, PRESSURE_POOL) - 1]?.score ?? -Infinity; return list.filter((x) => x.score >= cut); };
  const avgTop = (list) => list.slice(0, PRESSURE_K).reduce((s, x) => s + x.score, 0) / Math.min(PRESSURE_K, list.length || 1);

  function attackPressure(defender, node = null) {
    const D = findChampion(defender);
    const n = node ? resolveNode(node) : null;
    const key = `${D.id}|${n ? nodeKey(n) : ""}`;
    if (pressureCache.has(key)) return pressureCache.get(key);
    let out;
    if (!n) {
      const list = topOf(db.champions, { defender: D });
      out = { avg: avgTop(list), top: poolOf(list) };
    } else {
      const nk = `node|${nodeKey(n)}`;
      if (!pressureCache.has(nk)) pressureCache.set(nk, { top: poolOf(topOf(db.champions, { nodes: [n] })) });
      const cands = new Set([...attackPressure(D).top, ...pressureCache.get(nk).top].map((x) => x.champion));
      const list = topOf([...cands], { defender: D, nodes: [n] });
      out = { avg: avgTop(list), top: poolOf(list) };
    }
    pressureCache.set(key, out);
    return out;
  }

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
    const punishes = [...[...di.re.bases].map(immName), ...(di.re.anyDebuff ? ["Debuffs"] : []), ...(di.re.damaging ? ["damaging effects"] : []), ...[...di.re.abilities].map(abilityName)];
    const uniq = [...new Set(punishes)];
    if (uniq.length) add(Math.min(W.defReactCap, uniq.length * W.defReact), `Punishes ${uniq.join(", ")}`, "react");
    const fullImms = [...di.fullImm].filter((b) => db.immunities[b]);
    if (fullImms.length) add(Math.min(W.defImmunityCap, fullImms.length * W.defImmunity), `Immune to ${fullImms.map(immName).join(", ")}`, "immune");
    for (const t of opts.defenderTactics || []) if (di.tags.has(t)) add(W.defTactic, `Defender tactic ${tagName(t).replace(/^AW: /, "#")}`, "tactic");
    if (n) {
      const likes = n._defLikes.filter((id) => di.abil.has(id)).map(abilityName);
      if (likes.length) add(likes.length * W.defNodeLike, `${n.name} boosts their ${likes.join(", ")}`, "node");
      // Node fit: does the node add a problem the defender's best attackers
      // don't already solve? If their top answers also handle the node, it adds
      // little; if the node's answers are different champions, it stacks.
      if (opts.nodeFit !== false && affectsAttack(n)) {
        const gain = attackPressure(D, n).avg - attackPressure(D).avg;
        const fit = Math.round(W.defNodeFit * Math.max(0, Math.min(1, 1 - gain / W.nodeCap)) * 10) / 10;
        const g = Math.round(gain);
        add(fit, gain <= W.nodeCap / 3
          ? `${n.name} is a separate problem from ${D.n}'s best attackers (${g >= 0 ? "+" : ""}${g} for them)`
          : `${D.n}'s best attackers also handle ${n.name} (+${g} for them)`, "node");
        if (!fit) reasons.push({ pts: 0, text: `${D.n}'s best attackers also handle ${n.name} (+${g} for them)`, kind: "node" });
      }
    }
    score += rosterBonus(opts.rosterEntry, reasons);
    reasons.sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts));
    return { champion: D, score: Math.round(score * 10) / 10, reasons };
  }

  // Assign defenders to nodes (or just rank the best `count` if no nodes given).
  // Placement maximises the total score over all slots (Hungarian algorithm),
  // so one strong slot doesn't take the only good fit for another.
  function planDefense(roster, opts = {}) {
    const entries = rosterEntries(roster).filter((e) => !(opts.excluded || []).some((x) => findChampion(x)?.id === e.champ.id));
    const slots = opts.nodes && opts.nodes.length ? opts.nodes : Array.from({ length: opts.count || 5 }, () => null);
    const nodesR = slots.map((s) => (s ? resolveNode(s) : null));
    const ranking = entries
      .map((e) => ({ entry: e, result: scoreDefender(e.champ, null, { ...opts, rosterEntry: e }) }))
      .sort((a, b) => b.result.score - a.result.score);
    if (!entries.length) return { placements: [], ranking };

    // Score every defender on every slot without node fit (cheap), then add node
    // fit for the defenders who could plausibly win each slot. Node fit is worth
    // at most defNodeFit, so the rest are too far behind to matter.
    const S = entries.map((e) => nodesR.map((n) => scoreDefender(e.champ, n, { ...opts, rosterEntry: e, nodeFit: false })));
    nodesR.forEach((n, j) => {
      if (!affectsAttack(n)) return;
      const order = entries.map((_, i) => i).sort((a, b) => S[b][j].score - S[a][j].score);
      const cutoff = S[order[Math.min(order.length, slots.length) - 1]][j].score - W.defNodeFit;
      for (const i of order) {
        if (S[i][j].score < cutoff) break;
        S[i][j] = scoreDefender(entries[i].champ, n, { ...opts, rosterEntry: entries[i] });
      }
    });

    // Rows = slots, columns = defenders (padded with empty seats if the roster is short).
    const m = Math.max(entries.length, slots.length);
    const EMPTY = -1000;
    const cost = slots.map((_, j) => Array.from({ length: m }, (_, i) => -(i < entries.length ? S[i][j].score : EMPTY)));
    const pick = hungarian(cost);
    const placements = [];
    pick.forEach((i, j) => { if (i >= 0 && i < entries.length) placements.push({ slot: j, node: slots[j], entry: entries[i], result: S[i][j] }); });
    return { placements, ranking };
  }

  // Minimum-cost assignment of n rows to m >= n columns. Returns the column for each row.
  function hungarian(cost) {
    const n = cost.length, m = cost[0].length;
    const u = new Array(n + 1).fill(0), v = new Array(m + 1).fill(0);
    const p = new Array(m + 1).fill(0), way = new Array(m + 1).fill(0);
    for (let i = 1; i <= n; i++) {
      p[0] = i;
      let j0 = 0;
      const minv = new Array(m + 1).fill(Infinity), used = new Array(m + 1).fill(false);
      do {
        used[j0] = true;
        const i0 = p[j0];
        let delta = Infinity, j1 = 0;
        for (let j = 1; j <= m; j++) {
          if (used[j]) continue;
          const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
          if (minv[j] < delta) { delta = minv[j]; j1 = j; }
        }
        for (let j = 0; j <= m; j++) {
          if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
        }
        j0 = j1;
      } while (p[j0] !== 0);
      do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    }
    const out = new Array(n).fill(-1);
    for (let j = 1; j <= m; j++) if (p[j]) out[p[j] - 1] = j - 1;
    return out;
  }

  // ---------------- node text ----------------
  // Reads a node's in-game description into node fields. It's a heuristic
  // meant to pre-fill the Nodes form for a person to check: it finds mcoc.gg
  // ability and effect names (capitalised, as the game writes them) and sorts
  // each by the words around it.
  const TEXT_SKIP = new Set(["prefight", "crossfightability", "jiggywithit"]);
  const TEXT_ALIASES = { Regenerate: "Regeneration", Regenerates: "Regeneration", Regenerating: "Regeneration", Stunned: "Stun", Stunning: "Stun",
    Nullified: "Nullify", Nullifies: "Nullify", Petrified: "Petrify", Purified: "Purify", Purifies: "Purify", Evasion: "Evade", "Heal Blocked": "Heal Block" };
  let textTerms = null;
  function terms() {
    if (textTerms) return textTerms;
    const list = [];
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = (nm) => esc(nm) + (/e$/i.test(nm) ? `(?:s|d|ing)?|${esc(nm.slice(0, -1))}(?:ing|ed)` : "(?:s|es|ed|ing)?");
    for (const [id, a] of Object.entries(db.abilities)) {
      if (TEXT_SKIP.has(norm(a.n)) || a.n.length < 3) continue;
      list.push({ name: a.n, ability: Number(id), re: pattern(a.n) });
    }
    for (const [alias, nm] of Object.entries(TEXT_ALIASES)) { const id = abilityId(nm); if (id != null) list.push({ name: nm, ability: id, re: esc(alias) }); }
    const seen = new Set(list.map((t) => norm(t.name)));
    for (const im of Object.values(db.immunities)) { // effects only nameable as immunities: Debuffs, Buffs, Critical Hits...
      if (im.q !== "" || seen.has(norm(im.n)) || /^[PCT]\d/.test(im.base)) continue;
      seen.add(norm(im.n));
      list.push({ name: im.n, ability: null, re: esc(im.n) + "s?" });
    }
    list.sort((a, b) => b.name.length - a.name.length);
    for (const t of list) t.rx = new RegExp(`(?<![A-Za-z-])(?:${t.re})(?![A-Za-z])`, "gi");
    return (textTerms = list);
  }

  const ATK = "(?:attackers?|opponents?|enemy|enemies)";
  // Who the nearest subject before a name is: the attacker or the defender.
  const lastSubject = (before) => {
    const a = [...before.matchAll(new RegExp(`\\b${ATK}\\b`, "g"))].pop()?.index ?? -1;
    const d = [...before.matchAll(/\b(?:defenders?|they|their|this champion)\b/g)].pop()?.index ?? -1;
    return a > d ? "atk" : d >= 0 ? "def" : null;
  };
  function parseNodeText(text) {
    const out = { grants: [], inflicts: [], immune: [], reacts: [], punishes: [], defenderLikes: [], wants: [], contact: null, found: [], unread: [] };
    const push = (field, name, sentence) => {
      if (!out[field].includes(name)) out[field].push(name);
      out.found.push({ field, name, sentence });
    };
    const sentences = String(text || "").split(/(?<=[.!?;])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
    for (const sentence of sentences) {
      // Find names, longest first, without overlaps. Game text capitalises effects.
      const taken = [], hits = [];
      for (const t of terms()) {
        for (const m of sentence.matchAll(t.rx)) {
          const a = m.index, b = a + m[0].length;
          if (!/[A-Z]/.test(sentence[a]) || taken.some(([x, y]) => a < y && b > x)) continue;
          taken.push([a, b]); hits.push({ ...t, at: a, end: b });
        }
      }
      // "Contact" damage to the attacker (Thorns-like): projectile attackers avoid it.
      const contactHurts = /\b(?:mak(?:e|es|ing) contact|contact (?:attacks?|hits?|damage))\b/i.test(sentence)
        && /\b(?:damage|take|takes|suffer|suffers|inflict|inflicts|burn|bleed|poison|shock|thorns|reflect)/i.test(sentence);
      if (contactHurts) { out.contact = "punished"; out.found.push({ field: "contact", name: "Contact punished", sentence }); }
      if (!hits.length) { if (!contactHurts) out.unread.push(sentence); continue; }
      const low = sentence.toLowerCase();
      const cond = /^(?:when|whenever|if|while|each time|every time|after|once)\b/.test(low) ? low.indexOf(",") : -1;
      let used = 0;
      for (const h of hits.sort((x, y) => x.at - y.at)) {
        if (contactHurts && /damage$/i.test(h.name)) continue; // the harm contact does, not something the defender gains
        const ab = h.ability != null ? db.abilities[h.ability] : null;
        const isEffect = !!(ab ? ab.imm : true); // something that can be put on a champion
        const clauseStart = Math.max(low.lastIndexOf(",", h.at) + 1, cond >= 0 && h.at > cond ? cond + 1 : 0);
        const before = low.slice(cond >= 0 && h.at < cond ? 0 : clauseStart, h.at);
        const after = low.slice(h.end, (low.indexOf(",", h.end) + 1 || low.length + 1) - 1);
        let field = null;
        if (/immun(?:e|ity)\b[^.]*$/.test(before) || /^\s*immunity/.test(after)) field = "immune";
        else if (cond >= 0 && h.at < cond) {
          if (isEffect && (/(inflict|appl(?:y|ies)|place|trigger)/.test(before + after) || /\b(?:defender|they)\b[^,]*\b(?:is|are|has|have|suffers?|under|affected)\b/.test(before))) field = "reacts";
          else if (new RegExp(`\\b${ATK}\\b`).test(before)) field = "punishes";
          else if (ab) field = "defenderLikes";
        } else if (isEffect && ab && ((/(inflict|place|appl(?:y|ies))\w*/.test(before) && new RegExp(`\\b(?:on|to)\\s+(?:the\\s+)?${ATK}`).test(after))
            || new RegExp(`\\b${ATK}\\b[^,]*\\b(?:is|are|becomes?|gets?|suffers?|receives?|takes?|afflicted)\\b[^,]*$`).test(before)
            || new RegExp(`^\\w*\\s+(?:the\\s+)?${ATK}\\b`).test(after))) field = "inflicts";
        else if (ab && lastSubject(before) === "atk" && /(cannot|can't|can not|unable|disabled|fails?|removed|reduced|prevented|no longer)/.test(low)) field = "punishes";
        else if (ab && (lastSubject(before) === "atk" || new RegExp(`\\b(?:grants?|gives?)\\s+(?:the\\s+)?${ATK}\\b`).test(before))) field = null; // helps the attacker: not a node field
        else if (ab && /(potency|duration|ability accuracy|chance)\b/.test(low) && /(increas|boost|doubl|extend)/.test(low) && !/\b(?:gains?|grants?)\b/.test(before)) field = "defenderLikes";
        else if (ab) field = "grants";
        if (field) { push(field, h.name, sentence); used++; }
      }
      if (!used && !contactHurts) out.unread.push(sentence);
    }
    // Abilities that answer what the node grants, from the node types in the library.
    for (const g of out.grants) {
      for (const n of nodeLibrary.nodes) {
        if (n.kind !== "type" || !(n.grants || []).some((x) => norm(x) === norm(g))) continue;
        for (const w of n.wants || []) if (!out.wants.includes(w)) out.wants.push(w);
      }
    }
    return out;
  }

  // ---------------- lookup helpers ----------------
  function describe(champ) {
    const c = findChampion(champ);
    const i = info.get(c.id);
    const group = { buffs: [], debuffs: [], passiveSelf: [], passiveOpp: [], other: [] };
    for (const [id, type, target] of c.a) {
      const nm = abilityName(id);
      // Type 3 is both a buff/debuff and a passive: list it in both.
      if (isDebuffType(type) && target === 1) group.buffs.push(nm);
      if (isDebuffType(type) && target === 2) group.debuffs.push(nm);
      if ((type === 2 || type === 3) && target === 1) group.passiveSelf.push(nm);
      if ((type === 2 || type === 3) && target === 2) group.passiveOpp.push(nm);
      if (!type || !target) group.other.push(nm);
    }
    // Purify/Cleanse codes (P*, C*, and R codes noted PURIFY) are listed
    // separately: they clear effects, they don't make the champion immune.
    const imms = { full: [], partial: [], purify: [] };
    for (const im of c.im) {
      const rec = db.immunities[im];
      if (!rec) continue;
      const note = rec.note ? ` (${rec.note.toLowerCase()})` : "";
      if (rec.k === "purify" || /PURIFY/.test(rec.note)) imms.purify.push(/PURIFY/.test(rec.note) ? `${rec.n}` : `${rec.n}${note}`);
      else if (rec.q === "") imms.full.push(rec.n);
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
      stats: c.ss ? ["Attack", "Health", "Critical Rating", "Critical Damage", "Armor Rating", "Block Proficiency", "Critical Resistance", "Physical Resistance", "Energy Resistance"].map((label, k) => ({ label, value: c.ss[k], rank: c.sr ? c.sr[k] : "" })) : null,
      hits: c.h ? { contactPhysical: c.h[0], contactEnergy: c.h[1], projectilePhysical: c.h[2], projectileEnergy: c.h[3] } : null,
      reacts: [...new Set([...[...i.re.bases].map(immName), ...(i.re.anyDebuff ? ["Debuffs"] : []), ...(i.re.damaging ? ["Damaging effects"] : []), ...[...i.re.abilities].map(abilityName)])],
      counters: [...i.xc].map((id) => byId.get(id)?.n).filter(Boolean),
      countersAbilities: [...i.xa].map(abilityName),
      counteredBy: (c.cb || []).map((id) => byId.get(id)?.n).filter(Boolean),
      // Synergies that change abilities, immunities or counters: who switches them on, and what they give.
      synergies: [...synOf.get(c.id).keys()].map((sid) => ({ id: sid, name: SYN[sid] ? SYN[sid].n : `Synergy ${sid}`,
        partners: [...synergyPartners(c.id, sid)].map((id) => byId.get(id)?.n).filter(Boolean), grants: synergyGrants(c.id, sid) })),
    };
  }

  return {
    db, weights: W, nodeLibrary,
    findChampion, searchChampions, abilityId, abilityName, effectBase, tagName, className, resolveNode, withPathNodes, fightThreats, unanswered,
    scoreAttack, rankAttackers, rateMap, rankMapPaths, planPath, teamScore, fightCredit, tacticNode, prestige, synergyHints, scoreDefender, planDefense, attackPressure, parseNodeText, describe, tierFor,
  };
}
