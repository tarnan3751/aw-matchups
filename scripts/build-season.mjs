#!/usr/bin/env node
// Builds data/season.json from Kabam's Alliance War season post and the MCOC
// wiki's node list (see scripts/fetch-season.py).
//
//   node scripts/build-season.mjs raw/kabam-aw-season-71.json raw/wiki-node.json
//
// Output: the season's maps by tier (node number, boosts, node effects, the
// defenders that can appear), bans, tactics, and a definition for every node
// effect: the wiki's text where it has one, with effects read from it by the
// node-text reader, or a rule from the name (immunities, stat boosts).
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createEngine } from "../src/engine.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// With no arguments: the newest raw/kabam-aw-season-N.json and raw/wiki-node.json.
const newestPost = () => {
  const n = readdirSync(join(root, "raw")).map((f) => /^kabam-aw-season-(\d+)\.json$/.exec(f)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => b - a)[0];
  if (!n) throw new Error("No raw/kabam-aw-season-N.json; run scripts/fetch-season.py first.");
  return join(root, "raw", `kabam-aw-season-${n}.json`);
};
const [postPath = newestPost(), wikiPath = join(root, "raw", "wiki-node.json")] = process.argv.slice(2);
const db = JSON.parse(readFileSync(join(root, "data", "champions.json"), "utf8"));
const lib = JSON.parse(readFileSync(join(root, "data", "nodes.json"), "utf8"));
const eng = createEngine(db, lib);

const postJson = JSON.parse(readFileSync(postPath, "utf8"));
const post = Array.isArray(postJson) ? postJson[0] : postJson;
const decode = (s) => s.replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/&#8211;|&ndash;/g, "–").replace(/&#8217;|&#039;|&rsquo;/g, "'").replace(/&#8220;|&#8221;|&quot;/g, '"').replace(/&#8230;/g, "…");
const lines = decode(post.content.rendered.replace(/<(br|\/p|\/li|\/h\d|\/tr|\/div|\/td)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " "))
  .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
const seasonNum = Number((/Season (\d+)/.exec(post.title.rendered) || [])[1]) || null;

// Champion names as Kabam writes them.
const ALIAS = { annihulus: "Annihilus", dococtopus: "Doctor Octopus", misterknight: "Mr. Knight", sabertooth: "Sabretooth", zemo: "Baron Zemo", "stormclassic": "Storm", "spidermansupreme": "Spider-Man (Supreme)", "ghostriderreyes": "Ghost Rider (Robbie Reyes)", "scarletwitchsigil": "Scarlet Witch" };
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const champByNorm = new Map();
for (const c of db.champions) { champByNorm.set(norm(c.n), c.n); if (c.al) for (const a of String(c.al).split(/[,;/]/)) if (a.trim()) champByNorm.set(norm(a), c.n); }
const champ = (s) => champByNorm.get(norm(s)) || (ALIAS[norm(s)] && champByNorm.get(norm(ALIAS[norm(s)]))) || null;
const champList = (s) => s.split(/,\s*/).map((x) => x.trim()).filter(Boolean).map((x) => champ(x) || x);

// ---- bans, timeline, tactics ----
const bans = {};
const timeline = [];
const tactics = {};
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  let m;
  if (/^(Elite|Expert|Challenger|Heroic|Intermediate|Normal|Easy)$/.test(l) && /^Blacklist/.test(lines[i + 1] || "")) {
    const tier = l.toLowerCase();
    const black = (lines[i + 1].replace(/^Blacklist:?\s*/, "") || "").trim();
    let w = i + 2;
    while (w < lines.length && !/^Whitelist/.test(lines[w]) && w < i + 5) w++;
    const whiteText = (lines[w] || "").replace(/^Whitelist:?\s*/, "") || lines[w + 1] || "";
    bans[tier] = { banned: black && black !== "N/A" ? champList(black) : [], allowed: whiteText && !/^(Elite|Expert|Challenger|Node)/.test(whiteText) ? champList(whiteText) : [] };
  }
  if ((m = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\w+ \d+)\w*, (\d{4})$/.exec(l)) && lines[i + 1]) timeline.push({ date: `${m[2]}, ${m[3]}`, what: lines[i + 1] });
  if ((m = /^(Defense|Attack): (.+)$/.exec(l))) {
    const side = m[1].toLowerCase();
    const name = m[2].replace(/\s+/g, " ").trim();
    const tags = Object.entries(db.tactics || {});
    const tag = tags.find(([, t]) => norm(t.n) === norm(name)) || tags.find(([, t]) => norm(t.n).replace(/\d+$/, "") === norm(name).replace(/\d+$/, ""));
    const block = { name, side, tag: tag ? tag[0] : null, text: [], tiers: {}, champions: [] };
    for (let k = i + 1; k < lines.length && !/^(Defense|Attack): |^Timeline$/.test(lines[k]); k++) {
      const t = /^[A-Z0-9 ]+ – (\d) :$/.exec(lines[k]);
      if (t) { block.tiers[t[1]] = lines[k + 1]; k++; continue; }
      const c = champ(lines[k]);
      if (c) block.champions.push(c); else if (lines[k].length > 40) block.text.push(lines[k]);
    }
    tactics[side] = { ...block, text: block.text.join(" ") };
  }
}

// ---- maps ----
const first = lines.findIndex((l, i) => /^Node 1$/.test(l) && lines.slice(0, i).some((x) => /^Blacklist/.test(x)));
const maps = { "easy-normal": [], intermediate: [], heroic: [], challenger: [] };
let section = "easy-normal", group = null, cur = null, diff = null;
const effectsSeen = new Map();
// Islands and bosses are nodes 37+; anything lower is on the paths.
const startEntry = (n) => { if (n < 37) group = null; cur = { node: n, group, boosts: {}, effects: [], defenders: [], playerSlot: false }; diff = null; return cur; };
let missingHeroicHeader = false;
const pending = []; // Heroic/Challenger entries are pushed per difficulty
for (const l of lines.slice(first)) {
  let m;
  if ((m = /^(Mini Boss Fight Island \d|Final Boss Fight Side \d|Final Boss Node)$/.exec(l))) { group = m[1]; continue; }
  if ((m = /^Node (\d+)( – Intermediate)?$/.exec(l))) {
    if (m[2]) section = "intermediate";
    const n = Number(m[1]);
    if (section === "intermediate" && m[2] === undefined && n === 1 && maps.intermediate.length) section = "heroic-challenger";
    if (section !== "heroic-challenger") { maps[section].push(startEntry(n)); }
    else { if (n < 37) group = null; cur = { node: n, group }; diff = null; }
    continue;
  }
  if (!cur) continue;
  if (/^(Heroic|Challenger)$/.test(l)) {
    // The Heroic/Challenger list starts straight after Intermediate's node 50,
    // without a "Node 1" heading.
    if (section !== "heroic-challenger") { section = "heroic-challenger"; group = null; cur = { node: 1, group: null }; missingHeroicHeader = true; }
    diff = l.toLowerCase();
    const base = cur.node ?? null;
    const entry = { node: base, group: cur.group ?? group, boosts: {}, effects: [], defenders: [], playerSlot: false };
    maps[diff].push(entry);
    cur = Object.assign(entry, { _parent: cur });
    continue;
  }
  if ((m = /^(Champion|Health) Boost (\d+)%$/.exec(l))) { cur.boosts[m[1].toLowerCase()] = Number(m[2]); continue; }
  if (l === "Summoner Selected") { cur.playerSlot = true; continue; }
  const c = champ(l);
  if (c) { cur.defenders.push(c); continue; }
  if (/^[A-Z]/.test(l) && l.length <= 60 && !/^(Easy|Normal|Intermediate|Heroic|Challenger)\b/.test(l)) { cur.effects.push(l); effectsSeen.set(l, (effectsSeen.get(l) || 0) + 1); }
}
// Heroic/Challenger sub-entries were started from a parent; carry the parent's group/node.
for (const tier of ["heroic", "challenger"]) for (const e of maps[tier]) { if (e._parent) { e.node = e._parent.node; e.group = e._parent.group; delete e._parent; } }
// Easy/Normal lists paths top to bottom (1, 7, 13, ...); Kabam's post repeats 29
// and 30 where paths 2 and 3 end, so number nodes by position on the path.
const fixed = [];
maps["easy-normal"].forEach((e, i) => {
  if (i >= 36) return;
  const path = Math.floor(i / 6), step = i % 6, expect = path + 1 + step * 6;
  if (e.node !== expect) { fixed.push(`${e.node} → ${expect}`); e.node = expect; }
});

// ---- paths ----
// Kabam lists each path's nodes in order, one path after another: Easy/Normal
// as 6 paths of 6 (1, 7, 13, 19, 25, 31, then 2, 8, ...), the other tiers as
// 9 paths of 4 (1, 10, 19, 28, then 2, 11, ...). The path length is where the
// list restarts at the next path's first node. Paths lead to the three mini-boss
// islands (37-45), the two final boss sides (46-49) and the boss (50).
const paths = {};
for (const [tier, list] of Object.entries(maps)) {
  const order = list.map((e) => e.node).filter((n) => n < 37);
  const len = order.indexOf(order[0] + 1);
  const chunks = [];
  for (let i = 0; len > 0 && i < order.length; i += len) chunks.push(order.slice(i, i + len));
  const ok = len > 0 && order.length === 36 && new Set(order).size === 36 && chunks.every((c, k) => c.length === len && c.every((n, j) => n === k + 1 + j * (36 / len)));
  if (!ok) { console.warn(`${tier}: couldn't read the paths from the node order; the Map tab will list nodes only.`); continue; }
  paths[tier] = chunks;
}

// ---- node definitions ----
const wikiJson = JSON.parse(readFileSync(wikiPath, "utf8"));
const whtml = wikiJson.parse.text["*"];
const strip = (s) => decode(s.replace(/<br\s*\/?>/g, " ").replace(/<[^>]+>/g, " ")).replace(/’/g, "'").replace(/\s+/g, " ").trim();
const wiki = new Map();
for (const row of whtml.match(/<tr[\s\S]*?<\/tr>/g) || []) {
  const cells = (row.match(/<t[dh][\s\S]*?<\/t[dh]>/g) || []).map(strip);
  if (cells.length >= 2 && cells[0] !== "Name") wiki.set(cells[0], cells.slice(1).join(" "));
}
const key = (s) => s.toLowerCase().replace(/[–—]/g, "-").replace(/déjà/g, "deja").replace(/\band\b/g, ",").replace(/[^a-z0-9,()-]+/g, "").replace(/,+/g, ",");
const base = (s) => key(s).replace(/-?\d+$/, "").replace(/-+$/, "");
const byKey = new Map([...wiki].map(([n, d]) => [key(n), [n, d]]));
const byBase = new Map();
for (const [n, d] of wiki) if (!byBase.has(base(n))) byBase.set(base(n), [n, d]);
const WIKI_URL = "https://marvel-contestofchampions.fandom.com/wiki/Node";

// Strict reader for imported node text: only unambiguous phrasings become
// scored effects; everything else stays as text for the player to read.
const ABILITY_ALIASES = { "auto block": "Auto-Block", "stunned": "Stun", "stuns": "Stun", "bleeding": "Bleed", "poisoned": "Poison", "incinerated": "Incinerate", "shocked": "Shock", "nullified": "Nullify", "armor broken": "Armor Break" };
const abilityAt = (str) => {
  // Longest leading phrase (up to 4 words) that is an mcoc.gg ability or effect.
  const words = str.replace(/^[\s,]+/, "").split(/\s+/);
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    const raw = words.slice(0, n).join(" ");
    const phrase = raw.replace(/[.,;:)]+$/, "");
    const sep = raw.endsWith(",") ? ", " : ""; // keep a list separator the word carried
    const alias = ABILITY_ALIASES[phrase.toLowerCase()];
    const id = eng.abilityId(alias || phrase);
    if (id != null && /^[A-Z]/.test(phrase)) return { name: eng.abilityName(id), rest: sep + words.slice(n).join(" ") };
    if (!alias && n === 1 && eng.effectBase(phrase) && /^[A-Z]/.test(phrase)) return { name: phrase, rest: sep + words.slice(1).join(" ") };
  }
  return null;
};
const listAt = (str) => {
  // "Stun, Slow and Heal Block" -> names
  const out = []; let rest = str;
  for (let guard = 0; guard < 6; guard++) {
    const a = abilityAt(rest.replace(/^(and|or|,)\s+/i, ""));
    if (!a) break;
    out.push(a.name); rest = a.rest.replace(/^(Debuffs?|Buffs?|effects?)\b/i, "").trim();
    if (!/^(,|and\b|or\b)/i.test(rest)) break;
    rest = rest.replace(/^,?\s*(and|or)?\s*/i, "");
  }
  return out;
};
const SKIP = /\b(?:ability accuracy|well-timed|combat power rate)\b/i;
function readStrict(text) {
  const r = { grants: [], inflicts: [], inflictsPassive: [], immune: [], reacts: [], punishesBuffs: false };
  const add = (f, names) => { for (const n of names) if (!r[f].includes(n)) r[f].push(n); };
  const ATK = "(?:attacker|opponent)s?";
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    let m;
    // Effects put on the attacker.
    const inflictRe = new RegExp(`(?:${ATK}\\s+(?:is|are|becomes?|gets?)\\s+(?:inflicted|afflicted)\\s+with|inflicts?\\s+(?:the\\s+)?${ATK}\\s+with|${ATK}\\s+(?:suffers|receives)|afflicts?\\s+them\\s+with)\\s+(?:an?\\s+|\\d+%\\s+|permanent\\s+|severe\\s+|indefinite\\s+)*(.+)`, "i");
    if ((m = inflictRe.exec(sentence)) && (!/^afflicts?\s+them/i.test(m[0]) || new RegExp(ATK, "i").test(sentence.slice(0, m.index)))) {
      const names = listAt(m[1]);
      const passive = /^[^.]{0,40}\bPassive/.test(m[1].slice((names.join(" ").length)));
      add(passive ? "inflictsPassive" : "inflicts", names);
    }
    if (/\bthe attacker becomes stunned\b/i.test(sentence)) add("inflicts", ["Stun"]);
    // Immunities.
    if (!SKIP.test(sentence)) {
      if ((m = /\bimmune to (?:all )?(.+)/i.exec(sentence))) add("immune", listAt(m[1]).length ? listAt(m[1]) : /^Debuffs\b/i.test(m[1]) ? ["Debuffs"] : []);
      if ((m = /(?:between|has|gains?)\s+(.+?)\s+Immunity\b/.exec(sentence))) add("immune", listAt(m[1]));
    }
    // The defender gaining a defensive ability.
    if ((m = /\b(?:the\s+)?defender\s+(?:gains?|has|receives?|becomes)\s+(?:an?\s+|\d+(?:\.\d+)?%\s+|a\s+permanent\s+|indefinite\s+|chance to\s+)*(.+)/i.exec(sentence)) || (m = /^(?:every [^,]+,\s*)?gains?\s+an?\s+(.+)/i.exec(sentence))) {
      const a = abilityAt(m[1].replace(/^\d+%\s+chance to\s+/i, ""));
      if (a && (db.abilities[eng.abilityId(a.name)] || {}).def) add("grants", [a.name]);
    }
    // The defender profiting from debuffs on them, or from the attacker's buffs.
    if (/\b(?:whenever|when|each time)\s+an?\s+(?:damage over time|damaging)\s+debuff is (?:applied|inflicted)\s+(?:to|on)\s+the defender/i.test(sentence)) add("reacts", ["Damaging Effects"]);
    else if (/\b(?:whenever|when|each time)\s+(?:the defender is inflicted with an?|an?)\s+debuff/i.test(sentence) || /\bfor each debuff\b/i.test(sentence)) add("reacts", ["Debuffs"]);
    // "Each time the Defender receives a Stun Debuff, ..." (Limber): the node works against that effect.
    if ((m = /\b(?:whenever|when|each time)\s+the defender (?:receives|is inflicted with)\s+an?\s+(.+?)\s+debuff/i.exec(sentence))) add("reacts", listAt(m[1]));
    if (/\battacker triggers a buff, it is (?:immediately )?nullified/i.test(sentence)) r.punishesBuffs = true;
  }
  return r;
}

const STAT = /^(Champion Boost|Health Boost|Armor|Physical Resistance|Energy Resistance|Recovery|Mighty-Charge)\b/;
// Hand-checked war nodes in data/nodes.json take precedence over text read
// from the wiki ("Hazard Shift – Shock and Bleed" -> hazard-shift-shock-bleed).
const libByBase = new Map(lib.nodes.filter((n) => n.kind === "war").map((n) => [base(n.name), n]));
const nodes = {};
for (const name of effectsSeen.keys()) {
  const def = { name };
  const curated = libByBase.get(base(name));
  if (curated) { def.libraryId = curated.id; def.text = curated.desc; def.source = curated.source; nodes[name] = def; continue; }
  let m;
  if (STAT.test(name)) { def.kind = "stat"; def.note = "Stat boost: makes the fight harder, but doesn't change who answers it."; }
  else if ((m = /^(\w[\w ]*?) Immunity$/.exec(name)) && eng.effectBase(m[1])) { def.immune = [m[1]]; def.note = "Effect from the node's name."; }
  else if (/^Immunity \(All\)$/.test(name)) { def.immune = ["Debuffs"]; def.note = "Effect from the node's name: immune to all Debuffs."; }
  const hit = byKey.get(key(name)) || byBase.get(base(name));
  if (hit) {
    def.text = hit[1];
    def.source = WIKI_URL;
    if (hit[0] !== name) def.wikiName = hit[0];
    if (!def.kind && !def.immune) {
      const r = readStrict(hit[1]);
      for (const f of ["grants", "inflicts", "inflictsPassive", "immune", "reacts"]) if (r[f].length) def[f] = r[f];
      if (r.punishesBuffs) def.punishesBuffs = true;
      if (/\b(?:mak(?:e|es|ing) contact|contact (?:attacks?|hits?|damage))\b/i.test(hit[1]) && /\b(?:damage|take|suffer|inflict)/i.test(hit[1])) def.contact = "punished";
      // Answers to what it grants, from the library's node types (e.g. Heal Block for Regeneration).
      const wants = new Set();
      for (const g of def.grants || []) for (const n of lib.nodes) if (n.kind === "type" && (n.grants || []).includes(g)) for (const w of n.wants || []) wants.add(w);
      if (wants.size) def.wants = [...wants];
      def.auto = true; // read from the wiki's text: check against the game
    }
  } else if (!def.kind && !def.immune) def.note = "No description found yet: paste the in-game text in the Nodes tab.";
  nodes[name] = def;
}

const out = {
  season: seasonNum, title: decode(post.title.rendered), url: post.link || `https://playcontestofchampions.com/news/alliance-war-season-${seasonNum}/`, published: post.date,
  builtAt: new Date().toISOString(),
  notes: [
    "Easy and Normal maps aren't labelled in Kabam's post; they're the first list (the one with defender pools before the Intermediate list).",
    ...(missingHeroicHeader ? ["Kabam's post has no \"Node 1\" heading at the start of the Heroic/Challenger list; that first entry is taken as node 1."] : []),
    ...(fixed.length ? [`Kabam's post numbers two Easy/Normal nodes out of path order (${fixed.join(", ")}); they're numbered by their place on the path here.`] : []),
    "Node effects marked auto were read from the wiki's text by the node-text reader; check them against the game.",
  ],
  timeline, bans, tactics, maps, paths, nodes,
};
writeFileSync(join(root, "data", "season.json"), JSON.stringify(out));
const described = Object.values(nodes).filter((n) => n.text).length;
console.log(`Wrote data/season.json: season ${seasonNum}; maps ${Object.entries(maps).map(([k, v]) => `${k} ${v.length}`).join(", ")}; ${Object.keys(nodes).length} node effects (${described} described, ${Object.values(nodes).filter((n) => n.kind === "stat").length} stat boosts); bans for ${Object.keys(bans).join("/")}; ${fixed.length ? "renumbered " + fixed.join(", ") : ""}`);
