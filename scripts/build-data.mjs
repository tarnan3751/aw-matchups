#!/usr/bin/env node
// Turns a raw mcoc.gg export (see scripts/export-mcoc-gg.js) into the compact
// tag database the engine and the page use: data/champions.json.
//
// Usage: node scripts/build-data.mjs [raw/mcoc-gg-data-YYYY-MM-DD.json]
// With no argument it picks the newest file in raw/.

import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function newestRaw() {
  const dir = join(root, "raw");
  const files = readdirSync(dir).filter((f) => /^mcoc-gg-data-.*\.json$/.test(f)).sort();
  if (!files.length) throw new Error("No raw/mcoc-gg-data-*.json found. Export one first (scripts/export-mcoc-gg.js).");
  return join(dir, files[files.length - 1]);
}

const rawPath = process.argv[2] || newestRaw();
const raw = JSON.parse(readFileSync(rawPath, "utf8"));

// ---------- lookups ----------
const classes = Object.fromEntries(raw.data_class.map((c) => [c.id, c.name]));

const abilities = {};
for (const a of raw.data_ability) {
  abilities[a.id] = { n: a.name, k: a.class, g: a.glossary || "" };
  if (a.defensive) abilities[a.id].def = 1; // mcoc.gg lists counters for these
}

// Immunities: base id (I1) plus qualifier suffix: '' full, C conditional,
// P potency/resistance, D duration, R purify-style, M special variant.
const immunities = {};
for (const i of raw.data_immune) {
  const m = /^([A-Z]\d+)([A-Z]*)$/.exec(i.id);
  immunities[i.id] = { n: i.name, k: i.class, base: m ? m[1] : i.id, q: m ? m[2] : "", note: i.NOTE || "" };
}

const tags = Object.fromEntries(raw.data_tags.map((t) => [t.id, t.tag]));

// Ability -> immunity base id. Matched by name, with explicit fixes for
// instants/variants whose names differ from the immunity entry.
const immByName = {};
for (const [id, im] of Object.entries(immunities)) if (im.q === "") immByName[im.n.toLowerCase()] = id;
const abilityImmunityFix = {
  "instant bleed": "I1", "critical bleed": "I1",
  "instant poison": "I2",
  "instant incinerate": "I8",
  "instant shock": "I7", "critical shock": "I7", "static shock": "I7",
  "instant coldsnap": "I5",
  "instant degeneration": "I19",
  "instant rupture": "I4",
  "disintegration": "I60", "instant disintegration": "I60",
  "energy damage effect": "I46",
  "fateseal": "I11",
  "reverse controls": "I17",
  "stun (mid-combo)": "I3", "eviscerating stun": "I3",
  "special 1 lock": "I26", "special 2 lock": "I26",
  "reduce aa": "I28", "reduce defensive aa": "I28",
};
// Effect icons copied from mcoc.gg by scripts/fetch-images.py (SVG, or PNG for heavy ones).
const iconDir = join(root, "assets", "icons");
for (const a of Object.values(abilities)) {
  for (const ext of ["svg", "png"]) if (existsSync(join(iconDir, `${a.k}.${ext}`))) { a.icon = `${a.k}.${ext}`; break; }
}
for (const [id, a] of Object.entries(abilities)) {
  const key = a.n.toLowerCase();
  const imm = abilityImmunityFix[key] || immByName[key];
  if (imm) a.imm = imm;
}

// mcoc.gg's immunity rules, parsed from the source of its immunity filter
// (see scripts/export-mcoc-gg.js). For each effect id: which immunity codes
// count as full, conditional, potency, duration or purify coverage of it.
// { I1: { full: ["I1"], conditional: ["I45C", "I1C", "T1", ...], purify: ["C1", "P1", ...] }, ... }
function parseImmunityRules(js) {
  const rules = {};
  if (!js) return rules;
  const body = js.slice(js.indexOf("switch"));
  let ids = [];
  for (const line of body.split("\n")) {
    const c = /case\s+"([^"]+)"\s*:/.exec(line);
    if (c) { if (!ids.pending) ids = []; ids.push(c[1]); ids.pending = true; continue; }
    const m = /_match\s*=\s*(?:_(\w+)\s*&&\s*)?_value\.inArray\("([^"]+)"\)/.exec(line);
    if (m && ids.length) {
      ids.pending = false;
      const kind = m[1] || "full";
      for (const id of ids) ((rules[id] ||= { full: [id] })[kind] ||= []).includes(m[2]) || rules[id][kind].push(m[2]);
    }
    if (/break;/.test(line)) ids = [];
  }
  return rules;
}
const immunityRules = parseImmunityRules(raw.immunity_rules_js);
if (!Object.keys(immunityRules).length) console.warn("No immunity rules in this export (re-export with the current scripts/export-mcoc-gg.js); falling back to exact immunity matches.");

// ---------- champions ----------
const toISO = (d) => {
  const [m, day, y] = String(d || "").split("/").map(Number);
  return y ? `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}` : "";
};

const champions = raw.data_champions.map((c) => {
  const rec = {
    id: c.id,
    n: c.name,
    c: c.class,
    t: c.tags || [],
    a: (c.ability || []).map((id, i) => {
      const [type, target] = (c.ability_type && c.ability_type[i]) || [0, 0];
      return [id, Number(type) || 0, Number(target) || 0];
    }),
    im: c.immune || [],
  };
  if (c.alias) rec.al = c.alias;
  if (c.image && existsSync(join(root, "assets", "portraits", `${c.image}.webp`))) rec.img = c.image;
  if (c.react && c.react.length) rec.re = c.react;
  if (c.xchampion && c.xchampion.length) rec.xc = c.xchampion;
  if (c.xability && c.xability.length) rec.xa = c.xability;
  if (c.defensive) rec.df = 1;
  if (c.ascend) rec.asc = 1;
  // Prestige (PI) at 7-star [R4, R4 A1, R4 A2, R5, R5 A1, R5 A2] (0 where it
  // can't ascend), the champion's top prestige, and its highest star level.
  if (c.pi_74) rec.p = [c.pi_74, c.pi_74_a1 || 0, c.pi_74_a2 || 0, c.pi_75 || 0, c.pi_75_a1 || 0, c.pi_75_a2 || 0];
  if (c.pi) rec.pm = c.pi;
  if ((c.rarity || []).length) rec.st = Math.max(...c.rarity);
  // Stats at the champion's top rank, and each stat's rank among all champions
  // (mcoc.gg's data_ranks, "T71" = tied 71st).
  const STATS = ["attack", "health", "critrate", "critdamage", "armor", "block", "critresist", "physicalresist", "energyresist"];
  if (c.attack) rec.ss = STATS.map((k) => c[k] || 0); // "ss": not "sx", which holds synergy counters
  const ranks = (raw.data_ranks || []).find((x) => x.id === c.id);
  if (ranks) rec.sr = STATS.map((k) => (ranks[k] ? String(ranks[k][0]) : ""));
  // Basic hits (mediums, lights, heavy; mcoc.gg has no special-attack hits) by
  // type: [Contact Physical, Contact Energy, Projectile Physical, Projectile Energy].
  const hitCount = [0, 0, 0, 0];
  for (const slot of (c.hits || []).slice(0, 7)) for (const h of slot) {
    const k = ["CP", "CE", "PP", "PE"].indexOf(String(h).slice(0, 2));
    if (k >= 0) hitCount[k]++;
  }
  if (hitCount.some(Boolean)) rec.h = hitCount;
  // What synergies give this champion: [ability, type, target, synergy],
  // [immunity code, synergy], [countered ability, synergy].
  const pair = (vals, map, extra) => (vals || []).map((v, i) => [...(extra ? [v, ...extra(i)] : [v]), map[i]]);
  if ((c.synergy_ability || []).length) rec.sa = pair(c.synergy_ability, c.synergy_ability_map, (i) => (c.synergy_ability_type[i] || [0, 0]).map(Number));
  if ((c.synergy_immune || []).length) rec.si = pair(c.synergy_immune, c.synergy_immune_map);
  if ((c.synergy_xability || []).length) rec.sx = pair(c.synergy_xability, c.synergy_xability_map);
  rec.d = toISO(c.date);
  return rec;
});

// Synergies that grant abilities, immunities or counters (stat-only ones are
// left out). Each is listed on its owner with a group of possible partners; a
// champion gets its grant when it's the owner and any partner is on the team,
// or it's a partner and the owner is on the team.
// { id: { n: name, l: [[owner, [partners]], ...] } }
const granting = new Set(champions.flatMap((c) => [...(c.sa || []).map((x) => x[3]), ...(c.si || []).map((x) => x[1]), ...(c.sx || []).map((x) => x[1])]));
const synergyName = new Map((raw.data_synergy || []).map((x) => [Number(x.id), x.name]));
const synergies = {};
for (const c of raw.data_champions) {
  (c.synergy || []).forEach((group, i) => {
    const sid = (c.synergy_map || [])[i];
    if (!granting.has(sid)) return;
    (synergies[sid] ||= { n: synergyName.get(sid) || `Synergy ${sid}`, l: [] }).l.push([c.id, group]);
  });
}

// Season tactics, from mcoc.gg's content sections ("Defense: Wrath" /
// "Attack: Forbearance" with their effect text), matched to the AW tags.
// { AW18: { n: "Wrath", side: "defense", text: "Every 7 seconds, ..." } }
const stripHtml = (x) => String(x || "").replace(/<\/l>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const normName = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const editDistance = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
};
const awTags = Object.entries(tags).filter(([id, t]) => /^AW\d+$/.test(id) && /^AW: /.test(t)).map(([id, t]) => [id, t.slice(4)]);
const tactics = {};
for (const c of raw.data_content || []) {
  (c.titles || []).forEach((title, i) => {
    const m = /^(Attack|Defense):\s*(.+)$/.exec(stripHtml(title));
    if (!m) return;
    const name = m[2].trim();
    const match = awTags.find(([, t]) => normName(t) === normName(name)) || awTags.find(([, t]) => editDistance(normName(t), normName(name)) <= 2);
    if (!match || tactics[match[0]]) return;
    tactics[match[0]] = { n: match[1], side: m[1].toLowerCase(), text: stripHtml((c.descriptions || [])[i]).replace(/\s*\|\|\s*/g, " ") };
  });
}

// Ability text (scripts/fetch-abilities.py -> raw/abilities/<image>.json):
// each champion's kit by section, with every ability, immunity, reaction and
// counter tag linked to the paragraphs that grant it (mcoc.gg's *_map fields).
// Tags granted only by the Signature Ability are marked on the champion
// (sg abilities, sgi immunities, sgx countered abilities).
// data/abilities.json: { champId: { s: [[title, [paragraphs]]], a: {abilityId: [[section, [paragraph]]]}, i: {...}, r: {...}, x: {...} } }
const abilityDir = join(root, "raw", "abilities");
const abilityText = {};
if (existsSync(abilityDir)) {
  const clean = (h) => String(h || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  const isSig = (title) => /^signature ability/i.test(title || "");
  let linked = 0;
  for (const c of raw.data_champions) {
    const f = join(abilityDir, `${c.image}.json`);
    if (!c.image || !existsSync(f)) continue;
    const sections = (JSON.parse(readFileSync(f, "utf8")).abilities || []).map((x) => [clean(x.title), (x.content || []).map(clean)]);
    const rec = champions.find((r) => r.id === c.id);
    const links = (ids, maps) => {
      const out = {}, sigOnly = [];
      (ids || []).forEach((id, k) => {
        const m = (maps || [])[k];
        if (!m || !m.length) return;
        out[id] = m.map((e) => [e.t - 1, (e.c || []).map((n) => n - 1)]).filter(([sec]) => sections[sec]);
        if (out[id].length && out[id].every(([sec]) => isSig(sections[sec][0]))) sigOnly.push(id);
        linked++;
      });
      return [out, sigOnly];
    };
    const [a, sg] = links(c.ability, c.ability_map);
    const [i, sgi] = links(c.immune, c.immune_map);
    const [r] = links(c.react, c.react_map);
    const [x, sgx] = links(c.xability, c.xability_map);
    abilityText[c.id] = { s: sections, a, i, r, x };
    if (sg.length) rec.sg = sg;
    if (sgi.length) rec.sgi = sgi;
    if (sgx.length) rec.sgx = sgx;
  }
  writeFileSync(join(root, "data", "abilities.json"), JSON.stringify(abilityText));
  console.log(`Wrote data/abilities.json: ability text for ${Object.keys(abilityText).length} champions, ${linked} tags linked to their text`);
}

// Reverse index: who mcoc.gg lists as counters for each defender.
const counteredBy = {};
for (const c of champions) for (const target of c.xc || []) (counteredBy[target] ||= []).push(c.id);
for (const c of champions) if (counteredBy[c.id]) c.cb = counteredBy[c.id];

const out = {
  meta: {
    source: raw.source || "https://mcoc.gg",
    siteVersion: raw.site_version,
    exportedAt: raw.exported_at,
    builtAt: new Date().toISOString(),
    champions: champions.length,
    immunityRules: Object.keys(immunityRules).length,
    synergies: Object.keys(synergies).length,
    tactics: Object.keys(tactics).length,
    newest: champions.reduce((a, b) => (a.d > b.d ? a : b)).n,
  },
  classes,
  abilities,
  immunities,
  tags,
  immunityRules,
  synergies,
  tactics,
  champions,
};

mkdirSync(join(root, "data"), { recursive: true });
const dest = join(root, "data", "champions.json");
writeFileSync(dest, JSON.stringify(out));
console.log(`Wrote ${dest}: ${champions.length} champions, ${(JSON.stringify(out).length / 1024).toFixed(0)} KB (newest: ${out.meta.newest})`);
