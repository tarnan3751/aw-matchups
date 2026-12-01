import { createEngine, NODE_TAGS, seasonNodes, seasonFight, seasonBans, SEASON_TIERS } from "./engine.js";

{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const KEY = "awm.v1";
  const TABS = ["attack", "map", "defense", "lookup", "roster", "nodes"];
  const EXAMPLE = [
    { defender: "Hyperion", nodes: ["power-gain"], grants: [] },
    { defender: "Dark Phoenix", nodes: [], grants: [] },
    { defender: "Medusa", nodes: ["evade"], grants: [] },
    { defender: "Onslaught", nodes: ["regen"], grants: [] },
  ];

  let eng, data, lib, plan, S;

  const clone = (x) => JSON.parse(JSON.stringify(x));
  const loadState = () => { try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch { return null; } };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* storage unavailable: state lives for this visit */ } };

  async function getData() {
    if (window.__AW__) return window.__AW__;
    const get = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(u + " " + r.status); return r.json(); });
    const [db, nodes, roster, season] = await Promise.all([get("data/champions.json"), get("data/nodes.json"), get("data/roster.json"), get("data/season.json").catch(() => null)]);
    return { db, nodes, roster, season };
  }

  // ---------- helpers ----------
  const champ = (name) => (name ? eng.findChampion(name) : null);
  const exact = (name) => { const c = champ(name); return c && c.n.toLowerCase() === String(name).trim().toLowerCase() ? c : null; };
  const rosterEntry = (c) => c && S.roster.find((r) => champ(r.name)?.id === c.id);
  const badge = (e) => (e ? `<span class="badge">R${e.rank}${e.asc ? " A" + e.asc : ""}</span>` : "");
  // Images (Kabam's art via mcoc.gg) ship with the hosted page; the single
  // offline file has none and falls back to class-colour dots.
  const ASSETS = !window.__AW__;
  const dot = (c) => (!c ? "" : ASSETS && c.img
    ? `<img class="face r${c.c}" src="assets/portraits/${esc(c.img)}.webp" alt="" loading="lazy" title="${esc(c.n)} · ${esc(eng.className(c.c))}">`
    : `<span class="dot c${c.c}" title="${esc(eng.className(c.c))}"></span>`);
  const classIcon = (c) => (!c ? "" : ASSETS
    ? `<img class="ci" src="assets/icons/class/${esc(eng.className(c.c).toLowerCase())}.svg" alt="">`
    : `<span class="dot c${c.c}"></span>`);
  // Effect icon by ability name (mcoc.gg's icon for Bleed, Fury, ...).
  const fxIcon = (name) => {
    if (!ASSETS) return "";
    const id = eng.abilityId(name);
    const a = id != null && eng.db.abilities[id];
    return a && a.icon ? `<img class="fx" src="assets/icons/${esc(a.icon)}" alt="">` : "";
  };
  // A node's icon: the icon of its main effect.
  const nodeIcon = (n) => {
    if (!n) return "";
    const main = [n.grants, n.inflicts, n.inflictsPassive, n.immune, n.reacts, n.punishes, n.wants].find((x) => x && x.length);
    return main ? fxIcon(main[0]) : "";
  };
  const fxList = (arr) => arr.map((x) => `<span class="fxn">${fxIcon(x)}${esc(x)}</span>`).join(", ");
  const tacticLabel = (t) => "#" + eng.tagName(t).replace(/^AW: /, "");
  const nodeById = (id) => lib.nodes.find((n) => n.id === id);
  const fmt = (n) => (n > 0 ? "+" : "") + Math.round(n);

  function rebuildLibrary() {
    const custom = S.customNodes || [];
    const builtIn = [...data.nodes.nodes, ...seasonNodes(data.season)];
    const base = builtIn.map((n) => custom.find((c) => c.id === n.id) || n);
    lib.nodes.splice(0, lib.nodes.length, ...base, ...custom.filter((c) => !builtIn.some((n) => n.id === c.id)));
  }

  // ---------- season map ----------
  const hasMap = (tier) => !!(data.season && data.season.maps && data.season.maps[tier]);
  const banned = () => (data.season ? seasonBans(data.season, S.tier) : []);
  // Fill a fight from its node on the season map: the node's effects, its weight
  // (islands and bosses count more), and the defenders that can be there.
  function applyMapNode(f) {
    f.nodes = f.nodes.filter((id) => !(f.autoNodes || []).includes(id));
    const sf = hasMap(S.tier) && f.mapNode ? seasonFight(data.season, S.tier, f.mapNode) : null;
    if (!sf) { f.autoNodes = []; f.pool = []; f.playerSlot = false; f.boosts = null; return; }
    f.autoNodes = sf.nodeIds;
    f.nodes = [...sf.nodeIds.filter((id) => !f.nodes.includes(id)), ...f.nodes];
    f.pool = sf.defenders; f.playerSlot = sf.playerSlot; f.boosts = sf.boosts; f.group = sf.group;
    if (!f.weightSet) { if (sf.weight > 1) f.weight = sf.weight; else delete f.weight; }
    if (sf.defenders.length === 1 && !f.defender) f.defender = sf.defenders[0];
  }

  function validFights() {
    return S.fights.map((f, i) => ({ ...f, _i: i, defender: exact(f.defender)?.n || "" }))
      .filter((f) => f.defender || f.nodes.length || f.grants.length);
  }

  // Tactic menus: mcoc.gg says which tactics are attack and which defense;
  // tactics it has no description for are offered on both sides.
  function tacticOptions(sel, side) {
    // Any AW tag a node in the library uses is a node tag, not a tactic.
    const nodeTags = new Set([...NODE_TAGS, ...lib.nodes.flatMap((n) => n.counterTags || [])]);
    const known = eng.db.tactics || {};
    const tags = Object.keys(eng.db.tags).filter((t) => t.startsWith("AW") && !nodeTags.has(t) && (!known[t] || known[t].side === side));
    return `<option value="">None</option>` + tags.map((t) => `<option value="${t}"${t === sel ? " selected" : ""}>${esc(tacticLabel(t))}</option>`).join("");
  }

  const FIGHT_WEIGHTS = [[1, "Normal"], [1.5, "Mini-boss"], [2, "Boss"]];
  const NODE_GROUPS = [["War nodes", (n) => n.kind === "war"], ["This season's nodes", (n) => n.kind === "season" && !n.stat], ["AW node tags", (n) => n.kind === "aw"], ["Node types", (n) => n.kind === "type"], ["Your nodes", (n) => n.kind === "custom"]];
  const KIND_LABEL = { war: "War node", season: "Season node", aw: "AW node tag", custom: "Yours", type: "Node type" };

  function nodeOptions(withGrants = true, prompt = "+ Add node or effect") {
    const defAbilities = withGrants ? Object.entries(eng.db.abilities).filter(([, a]) => a.def).map(([, a]) => a.n).sort() : [];
    return `<option value="">${esc(prompt)}</option>` +
      NODE_GROUPS.map(([label, test]) => {
        const list = lib.nodes.filter(test);
        return list.length ? `<optgroup label="${label}">${list.map((n) => `<option value="node:${esc(n.id)}">${esc(n.name)}</option>`).join("")}</optgroup>` : "";
      }).join("") +
      (defAbilities.length ? `<optgroup label="Defender gains">${defAbilities.map((a) => `<option value="grant:${esc(a)}">${esc(a)}</option>`).join("")}</optgroup>` : "");
  }

  // ---------- attack ----------
  function computePlan() {
    const fights = validFights();
    plan = fights.length
      ? eng.planPath(S.roster, fights, { teamSize: S.teamSize, attackerTactics: S.atkTactic ? [S.atkTactic] : [], defenderTactics: S.defTactic ? [S.defTactic] : [], locked: S.locked, excluded: [...S.excluded, ...banned()], pathNodes: S.pathNodes, synergies: S.synergies, limit: 5 })
      : { teams: [], fights: [] };
    plan.valid = fights;
    if (!plan.teams[S.teamSel]) S.teamSel = 0;
  }

  function pickFor(i) {
    const team = plan.teams[S.teamSel];
    if (!team) return null;
    const j = plan.valid.findIndex((f) => f._i === i);
    return j < 0 ? null : team.assign[j];
  }

  function renderPath() {
    const opts = nodeOptions();
    $("path").innerHTML = S.fights.map((f, i) => {
      const c = exact(f.defender);
      const bad = f.defender && !c;
      const chips = f.nodes.map((id, k) => `<span class="chip${(f.autoNodes || []).includes(id) ? " auto" : ""}" title="${esc(nodeById(id)?.desc || "")}">${nodeIcon(nodeById(id))}${esc(nodeById(id)?.name || id)}<button class="x" type="button" data-act="delNode" data-i="${i}" data-k="${k}" aria-label="Remove node">×</button></span>`).join("") +
        f.grants.map((g, k) => `<span class="chip grant" title="Defender gains ${esc(g)}">+${esc(g)}<button class="x" type="button" data-act="delGrant" data-i="${i}" data-k="${k}" aria-label="Remove effect">×</button></span>`).join("");
      const p = pickFor(i);
      const pc = p && plan.entries[p.index].champ;
      const w = Number(f.weight) || 1;
      const gaps = p && p.gaps && p.gaps.length ? `<div class="gaps">Doesn't answer: ${p.gaps.map((g) => esc(g.label) + (g.others.length ? ` <span class="note">(${esc(g.others.join(", "))} does)</span>` : "")).join("; ")}</div>` : "";
      return `<div class="fight${i === S.sel ? " sel" : ""}${w > 1 ? " boss" : ""}" data-fight="${i}">
        <div class="fhead"><span class="node">${i + 1}</span>${hasMap(S.tier) ? `<input id="mn-${i}" class="mapnode" type="number" inputmode="numeric" min="1" max="50" placeholder="#" title="Node number on the map" value="${esc(f.mapNode || "")}" data-act="mapNode" data-i="${i}" aria-label="Map node for fight ${i + 1}">` : ""}<select id="fw-${i}" class="fw" data-act="fightWeight" data-i="${i}" aria-label="How much fight ${i + 1} matters">${FIGHT_WEIGHTS.map(([v, l]) => `<option value="${v}"${v === w ? " selected" : ""}>${l}</option>`).join("")}</select><span class="cls" title="${c ? esc(eng.className(c.c)) : ""}">${c ? classIcon(c) + (hasMap(S.tier) ? "" : " " + esc(eng.className(c.c))) : ""}</span><button class="x" type="button" data-act="delFight" data-i="${i}" aria-label="Remove fight ${i + 1}">×</button></div>
        <div class="defrow">${c ? dot(c) : ""}<input id="def-${i}" data-picker="defender" role="combobox" aria-autocomplete="list" aria-expanded="false" placeholder="${f.playerSlot ? "Player-placed defender" : "Defender"}" autocomplete="off" value="${esc(f.defender)}" data-act="defender" data-i="${i}" aria-label="Defender for fight ${i + 1}"${bad ? ' aria-invalid="true" style="border-color:var(--red)"' : ""}></div>
        ${f.pool && f.pool.length > 1 || (f.pool && f.pool.length && !c) ? `<div class="pool"><span class="note">Can be:</span>${f.pool.map((n) => { const pc2 = champ(n); return `<button type="button" class="poolpick${c && pc2 && c.id === pc2.id ? " on" : ""}" data-act="pickPool" data-i="${i}" data-n="${esc(n)}" title="${esc(n)}">${dot(pc2)}<span>${esc(n)}</span></button>`; }).join("")}</div>` : ""}
        ${f.boosts ? `<div class="note boosts">${f.group ? esc(f.group) + " · " : ""}Champion Boost ${f.boosts.champion || 0}% · Health Boost ${f.boosts.health || 0}%${f.playerSlot ? " · a player places this defender" : ""}</div>` : ""}
        ${chips ? `<div class="chips">${chips}</div>` : ""}
        <select id="addnode-${i}" class="add" data-act="addNode" data-i="${i}" aria-label="Add a node to fight ${i + 1}">${opts}</select>
        <div class="pick">${pc ? `${dot(pc)}<b>${esc(pc.n)}</b><span class="sc">${Math.round(p.result.score)}</span>` : `<span class="note">${bad ? "Defender not found" : "Pick a defender or node"}</span>`}</div>
        ${p && p.synergyGain > 0 ? `<div class="note syn">+${Math.round(p.synergyGain)} from ${esc(p.result.synergies.map((x) => x.name).join(", "))}</div>` : ""}
        ${gaps}
      </div>`;
    }).join("") + `<button class="addfight" type="button" data-act="addFight">+ Add fight</button>`;
    $("exampleNote").hidden = !S.example;
    const b = banned();
    $("banNote").hidden = !b.length;
    $("banNote").textContent = b.length ? `Banned on ${SEASON_TIERS.find(([k]) => k === S.tier)?.[1] || S.tier} this season, left out of picks: ${b.join(", ")}.` : "";
    const lock = S.locked.map((n) => `<span class="chip mine">Always bring ${esc(n)}<button class="x" type="button" data-act="unlock" data-n="${esc(n)}" aria-label="Stop locking ${esc(n)}">×</button></span>`);
    const skip = S.excluded.map((n) => `<span class="chip">Skip ${esc(n)}<button class="x" type="button" data-act="unskip" data-n="${esc(n)}" aria-label="Stop skipping ${esc(n)}">×</button></span>`);
    $("lockChips").innerHTML = lock.concat(skip).join("");
    $("pathNode").innerHTML = nodeOptions(false, "+ Add to every fight");
    $("pathChips").innerHTML = S.pathNodes.map((id, k) => `<span class="chip">${esc(nodeById(id)?.name || id)}<button class="x" type="button" data-act="delPathNode" data-k="${k}" aria-label="Remove ${esc(nodeById(id)?.name || id)} from every fight">×</button></span>`).join("");
  }

  function renderTeams() {
    if (!plan.teams.length) { $("teams").innerHTML = `<div class="empty">Add a defender or node to a fight to get team picks.</div>`; return; }
    $("teams").innerHTML = plan.teams.map((t, ti) => `<div class="team${ti === S.teamSel ? " sel" : ""}" data-team="${ti}" tabindex="0" role="button" aria-pressed="${ti === S.teamSel}">
      <div class="tt"><div class="chips">${t.members.map((m) => `<span class="chip mine">${dot(m.champ)}${esc(m.champ.n)}</span>`).join("")}</div><span class="tot">${Math.round(t.score)}</span></div>
      ${teamSynergies(t)}
      <ul class="assign">${t.assign.map((a) => { const f = plan.valid[a.fight]; const w = Number(f.weight) || 1; // What this fight's pick doesn't answer, spelled out under the row (and who on the team does).
        const gapLines = a.gaps.map((g) => `<div class="gapline">↳ No answer to ${esc(g.label)}${g.others.length ? ` <span class="note">· ${esc(g.others.join(", "))} ${g.others.length === 1 ? "has" : "have"} one</span>` : ""}</div>`).join("");
        return `<li><div class="arow"><span class="al"><span class="fn${w > 1 ? " boss" : ""}" title="Fight ${f._i + 1}${w > 1 ? (w >= 2 ? ", boss" : ", mini-boss") : ""}">${f._i + 1}</span><span class="lbl">${f.defender ? esc(f.defender) : "Node fight"}</span></span><span class="ar"><b>${esc(plan.entries[a.index].champ.n)}</b><span class="s">${Math.round(a.result.score)}</span></span></div>${gapLines}</li>`; }).join("")}</ul>
    </div>`).join("");
  }

  // Synergies on in a team: "Monochrome: Mister Negative gets Slow; counters Evade (with Photon)".
  function teamSynergies(t) {
    if (!t.synergies || !t.synergies.length) return "";
    return `<ul class="syns">${t.synergies.map((x) => `<li><b>${esc(x.name)}</b>: ${esc(x.champion)} gets ${esc(x.grants)} <span class="note">(with ${esc(x.with.join(", "))})</span></li>`).join("")}</ul>`;
  }

  // Slot cards show few lines; lead with why this node suits (or doesn't suit) the defender.
  const nodeFirst = (reasons) => [...reasons.filter((r) => r.kind === "node"), ...reasons.filter((r) => r.kind !== "node")];

  function reasonsHtml(reasons, n = 4) {
    return `<ul class="why">${reasons.slice(0, n).map((r) => `<li><span class="${r.pts >= 0 ? "p" : "m"}">${fmt(r.pts)}</span>${esc(r.text)}</li>`).join("")}</ul>`;
  }

  function renderFight() {
    const f = S.fights[S.sel];
    const c = f && exact(f.defender);
    const pathOnly = f ? S.pathNodes.filter((id) => !f.nodes.includes(id)) : [];
    const nodes = f ? f.nodes.map((id) => nodeById(id)?.name || id).concat(f.grants.map((g) => "+" + g)) : [];
    const pathNames = pathOnly.map((id) => nodeById(id)?.name || id);
    $("fightTitle").textContent = f ? `Fight ${S.sel + 1}${c ? " vs " + c.n : ""}` : "Fight";
    if (!f || (!c && !nodes.length)) { $("fightCounters").innerHTML = ""; $("ranking").innerHTML = `<li class="empty">Pick a defender for this fight.</li>`; return; }
    let head = nodes.length || pathNames.length ? `<p class="note">On: ${esc(nodes.concat(pathNames.map((n) => n + " (every fight)")).join(", "))}</p>` : "";
    if (c) {
      const cb = eng.describe(c).counteredBy;
      head += cb.length
        ? `<p class="note" style="margin-bottom:4px">mcoc.gg counters (bold = in your roster):</p><div class="chips">${cb.map((n) => { const cc = champ(n); return `<span class="chip${rosterEntry(cc) ? " mine" : ""}">${dot(cc)}${esc(n)}</span>`; }).join("")}</div>`
        : `<p class="note">mcoc.gg lists no direct counters for ${esc(c.n)}; ranking uses abilities, immunities and nodes.</p>`;
    }
    $("fightCounters").innerHTML = head;
    const fight = eng.withPathNodes({ defender: c ? c.n : null, nodes: f.nodes, grants: f.grants }, S.pathNodes);
    // Synergies: count the ones each attacker gets from your "Always bring" picks.
    const mates = S.synergies ? S.locked : [];
    const tac = { attackerTactics: S.atkTactic ? [S.atkTactic] : [], defenderTactics: S.defTactic ? [S.defTactic] : [] };
    let list = eng.rankAttackers(S.all ? null : S.roster, fight, { ...tac, teammates: mates });
    const ban = banned();
    if (!S.all) list = list.filter((x) => !S.excluded.includes(x.champion.n) && !ban.includes(x.champion.n));
    list = list.slice(0, 15);
    const max = Math.max(40, ...list.map((x) => x.score));
    $("ranking").innerHTML = list.map((x) => {
      const e = rosterEntry(x.champion);
      const w = Math.max(0, x.score) / max * 100;
      const miss = eng.unanswered(x.champion, fight, mates, tac);
      const on = (x.synergies || []).filter((y) => y.grants);
      const hints = S.synergies ? eng.synergyHints(x.champion, fight, S.roster, tac).filter((h) => !on.some((y) => y.id === h.id)).slice(0, 2) : [];
      const synHtml = (on.length ? `<div class="note syn">With your picks: ${esc(on.map((y) => `${y.name} (${y.grants})`).join("; "))}</div>` : "") +
        hints.map((h) => `<div class="note syn">With ${esc(h.partners.join(" or "))}: +${Math.round(h.gain)} (${esc(h.name)}: ${esc(h.grants)})</div>`).join("");
      return `<li><div class="rline"><span class="rname">${dot(x.champion)}${esc(x.champion.n)} ${badge(e)}</span><span class="score">${Math.round(x.score)}</span>
        <div class="meter"><i style="width:${w.toFixed(1)}%"></i></div></div>
        <span class="tier">${esc(x.tier)}</span>${reasonsHtml(x.reasons)}
        ${synHtml}
        ${miss.length ? `<div class="gaps">Doesn't answer: ${esc(miss.join("; "))}</div>` : ""}
        ${e ? `<div class="acts"><button class="btn small" type="button" data-act="lock" data-n="${esc(x.champion.n)}">Always bring</button><button class="btn small" type="button" data-act="skip" data-n="${esc(x.champion.n)}">Skip</button></div>` : ""}</li>`;
    }).join("");
  }

  function renderAttack() {
    $("warTier").innerHTML = `<option value="">No season map</option>` + SEASON_TIERS.map(([k, l]) => `<option value="${k}"${k === S.tier ? " selected" : ""}>${esc(l)}${hasMap(k) ? "" : " (bans only)"}</option>`).join("");
    $("warTier").closest("label").hidden = !data.season;
    $("seasonNote").innerHTML = data.season && S.tier
      ? `Season ${esc(data.season.season)} map${hasMap(S.tier) ? ": enter each fight's node number to fill in its nodes and possible defenders." : " has no preset defenders on this tier; bans still apply."} <a href="${esc(data.season.url)}" target="_blank" rel="noopener">Kabam's post</a>`
      : "";
    $("teamSize").value = String(S.teamSize);
    $("atkTactic").innerHTML = tacticOptions(S.atkTactic, "attack");
    $("defTactic").innerHTML = tacticOptions(S.defTactic, "defense");
    $("allChamps").checked = !!S.all;
    $("useSynergies").checked = !!S.synergies;
    computePlan();
    renderPath();
    renderTeams();
    renderFight();
  }

  // ---------- season map: which path suits your roster ----------
  let mapCache = { key: "" };
  const GROUP_LABEL = { "Mini Boss Fight Island 1": "Mini-boss island 1", "Mini Boss Fight Island 2": "Mini-boss island 2", "Mini Boss Fight Island 3": "Mini-boss island 3", "Final Boss Fight Side 1": "Final boss, side 1", "Final Boss Fight Side 2": "Final boss, side 2", "Final Boss Node": "Final boss" };
  const effectNames = (r) => r.effects.map((e) => esc(e)).join(", ") || "No node effects";
  const inPath = (n) => S.fights.some((f) => f.mapNode === n) && !S.example;

  function mapData(tier) {
    const excluded = [...S.excluded, ...banned()];
    const tac = { attackerTactics: S.atkTactic ? [S.atkTactic] : [], defenderTactics: S.defTactic ? [S.defTactic] : [] };
    const key = JSON.stringify([tier, S.roster, excluded, tac, S.pathNodes, S.teamSize, S.synergies, S.locked, S.customNodes]);
    if (mapCache.key !== key) {
      const rated = eng.rateMap(data.season, tier, S.roster, { excluded, ...tac, pathNodes: S.pathNodes });
      const paths = eng.rankMapPaths(data.season, tier, S.roster, rated, { teamSize: S.teamSize, excluded, locked: S.locked, ...tac, pathNodes: S.pathNodes, synergies: S.synergies });
      mapCache = { key, rated, paths };
    }
    return mapCache;
  }

  function renderMap() {
    const tiers = SEASON_TIERS.filter(([k]) => hasMap(k));
    const tier = hasMap(S.tier) ? S.tier : "";
    $("mapTier").innerHTML = (tier ? "" : `<option value="">Pick your tier</option>`) + tiers.map(([k, l]) => `<option value="${k}"${k === tier ? " selected" : ""}>${esc(l)}</option>`).join("");
    $("mapTeamSize").value = String(S.teamSize);
    $("mapBody").hidden = !tier;
    if (!data.season || !tiers.length) { $("mapNote").textContent = "No season map is loaded."; return; }
    if (!tier) { $("mapNote").textContent = `Pick your war tier to rate every path on the Season ${data.season.season} map for your roster.`; return; }
    const layout = data.season.paths && data.season.paths[tier];
    $("mapNote").innerHTML = `Season ${esc(data.season.season)}, ${esc(tiers.find(([k]) => k === tier)[1])}: ${layout ? `${layout.length} paths of ${layout[0].length} nodes, then three mini-boss islands and the boss.` : "nodes only."} A battlegroup is up to 10 players, so you'll usually take one path and share the islands and boss. Bans, skipped champions and your tactics apply. <a href="${esc(data.season.url)}" target="_blank" rel="noopener">Kabam's post</a>`;
    const { rated, paths } = mapData(tier);
    const byNode = new Map(rated.map((r) => [r.node, r]));

    // Paths, best fit first
    $("mapPathsLede").textContent = `Each path is planned like the Attack tab with your best team of ${S.teamSize}, against the hardest defender each node can have for you. The score is per fight, so paths with player-placed nodes compare fairly; those nodes depend on your opponent.`;
    $("mapPaths").innerHTML = paths.length ? paths.map((p, rank) => {
      const t = p.team;
      const assigned = new Map();
      if (t) p.fights.filter((f) => f.defender).forEach((f, j) => { const a = t.assign.find((x) => x.fight === j); if (a) assigned.set(f.mapNode, a.result); });
      const fights = p.fights.map((f) => {
        const r = byNode.get(f.mapNode), d = champ(f.defender), res = assigned.get(f.mapNode);
        const others = r.picks.map((x) => x.defender.n).filter((n) => !d || n !== d.n);
        const who = d ? `<div class="who" title="Hardest of: ${esc(r.picks.map((x) => x.defender.n).join(", "))}">${dot(d)}<span>${esc(d.n)}${others.length ? ` <i class="note">or ${esc(others.join(", "))}</i>` : ""}</span></div>`
          : `<div class="who"><span class="note">Placed by your opponent</span></div>`;
        const pick = res ? `<div class="mpick" title="Your pick">${dot(res.champion)}<span>${esc(res.champion.n)}</span><b>${Math.round(res.score)}</b></div>` : "";
        return `<li><span class="fnum">Node ${f.mapNode}</span>${who}${pick}<div class="fx-names">${effectNames(r)}</div></li>`;
      }).join("");
      const team = t ? t.members.map((m) => `<span class="chip">${dot(m.champ)}${esc(m.champ.n)} ${badge(m)}</span>`).join("") : `<span class="note">No team from your roster.</span>`;
      const open = p.open.length ? `<span class="note">${p.open.length === 1 ? "Node" : "Nodes"} ${p.open.join(", ")} ${p.open.length === 1 ? "is" : "are"} placed by your opponent.</span>` : "";
      return `<li class="pathcard${rank === 0 ? " best" : ""}"><div class="phead"><h3>Path ${p.path}</h3><span class="route">${p.nodes.join(" → ")}</span>${rank === 0 ? `<span class="badge">Best fit</span>` : ""}
        <span class="pscore" title="Average fight score with this team">${p.perFight == null ? "–" : Math.round(p.perFight)}</span></div>
        ${t ? `<span class="tier">${esc(eng.tierFor(p.perFight))} · weakest fight ${Math.round(t.weakest)}</span>` : ""}
        <div class="chips">${team}</div><ol class="pfights">${fights}</ol>
        <div class="pacts"><button class="btn small primary" type="button" data-act="planMapPath" data-nodes="${p.nodes.join(",")}">Plan this path</button>${open}</div></li>`;
    }).join("") : `<li class="note">This tier's paths couldn't be read from Kabam's post, so only the nodes below are rated.</li>`;

    // Mini-bosses and boss, by island
    const groups = [];
    for (const r of rated) if (r.group) { let g = groups.find((x) => x.name === r.group); if (!g) groups.push(g = { name: r.group, nodes: [] }); g.nodes.push(r); }
    $("mapBosses").innerHTML = groups.map((g) => `<div class="bossgroup"><h3>${esc(GROUP_LABEL[g.name] || g.name)}</h3><div class="bosscards">${g.nodes.sort((a, b) => a.node - b.node).map((r) => {
      const rows = r.picks.length
        ? r.picks.map((x) => { const b = x.top[0]; return `<span title="${esc(x.defender.n)}">${dot(x.defender)}<em>${esc(x.defender.n)}</em></span><i>→</i><span title="${b ? esc(b.champion.n) : ""}">${b ? dot(b.champion) + `<em>${esc(b.champion.n)}</em>` : "–"}</span><b>${b ? Math.round(b.score) : ""}</b>`; }).join("")
        : "";
      const openHtml = r.picks.length ? "" : `<p class="note">Placed by your opponent. Best for the node's effects alone:</p><div class="chips">${(r.open || []).map((x) => `<span class="chip">${dot(x.champion)}${esc(x.champion.n)}</span>`).join("")}</div>`;
      const on = inPath(r.node);
      return `<div class="nodecard"><div class="row" style="justify-content:space-between"><h3>Node ${r.node}</h3>${r.worst != null ? `<span class="badge" title="Your best answer to the hardest defender here">${esc(r.worstTier)} · ${Math.round(r.worst)}</span>` : ""}</div>
        <p>${effectNames(r)}</p>${rows ? `<div class="vs">${rows}</div>` : openHtml}
        <div class="acts"><button class="btn small" type="button" data-act="addMapNode" data-n="${r.node}"${on ? " disabled" : ""}>${on ? "In your path" : "Add to my path"}</button></div></div>`;
    }).join("")}</div></div>`).join("");
  }

  // ---------- defense ----------
  function renderDefense() {
    $("defTactic2").innerHTML = tacticOptions(S.defTactic, "defense");
    $("slotCount").textContent = `${S.slots.length} node${S.slots.length === 1 ? "" : "s"}`;
    $("slotMinus").disabled = S.slots.length <= 1;
    $("slotPlus").disabled = S.slots.length >= 10;
    const tactics = S.defTactic ? [S.defTactic] : [];
    const res = eng.planDefense(S.roster, { nodes: S.slots.map((s) => s || null), defenderTactics: tactics, excluded: S.defExcluded });
    const nodeOpts = (sel) => `<option value="">Any node</option>` + NODE_GROUPS.map(([label, test]) => {
      const list = lib.nodes.filter(test);
      return list.length ? `<optgroup label="${label}">${list.map((n) => `<option value="${esc(n.id)}"${n.id === sel ? " selected" : ""}>${esc(n.name)}</option>`).join("")}</optgroup>` : "";
    }).join("");
    $("slots").innerHTML = S.slots.map((s, j) => {
      const p = res.placements.find((x) => x.slot === j);
      return `<div class="slot"><div class="fhead"><span class="node">${j + 1}</span><select id="slot-${j}" data-act="slotNode" data-j="${j}" aria-label="Node for defender ${j + 1}">${nodeOpts(s)}</select></div>
        ${p ? `<div class="who">${dot(p.entry.champ)}${esc(p.entry.champ.n)} <span class="score" style="margin-left:auto">${Math.round(p.result.score)}</span></div>${reasonsHtml(s ? nodeFirst(p.result.reasons) : p.result.reasons, 3)}` : `<p class="note">No defender left</p>`}</div>`;
    }).join("");
    $("skipChips").innerHTML = S.defExcluded.map((n) => `<span class="chip">Skip ${esc(n)}<button class="x" type="button" data-act="unskipDef" data-n="${esc(n)}" aria-label="Stop skipping ${esc(n)}">×</button></span>`).join("");
    const list = res.ranking.slice(0, 20);
    const max = Math.max(40, ...list.map((x) => x.result.score));
    $("defRanking").innerHTML = list.map((x) => `<li><div class="rline"><span class="rname">${dot(x.entry.champ)}${esc(x.entry.champ.n)} ${badge(x.entry)}</span><span class="score">${Math.round(x.result.score)}</span><div class="meter"><i style="width:${(Math.max(0, x.result.score) / max * 100).toFixed(1)}%"></i></div></div>
      ${reasonsHtml(x.result.reasons, 5)}<div class="acts"><button class="btn small" type="button" data-act="skipDef" data-n="${esc(x.entry.champ.n)}">Skip (on attack team)</button></div></li>`).join("");
  }

  // ---------- lookup ----------
  // Ability text (data/abilities.json, hosted page only), loaded on first use.
  let ABIL = null, abilLoading = false;
  function loadAbilities() {
    if (ABIL || abilLoading || !ASSETS) return;
    abilLoading = true;
    fetch("data/abilities.json").then((r) => (r.ok ? r.json() : null)).then((j) => { ABIL = j || {}; if (current() === "lookup") renderLookup(); }).catch(() => { ABIL = {}; });
  }
  // The paragraphs a tag links to: [[section title, [paragraphs]]].
  function sourceText(cid, key) {
    const t = ABIL && ABIL[cid];
    if (!t) return [];
    const [kind, id] = key.split(":");
    const links = (t[kind] || {})[id] || [];
    return links.map(([sec, pars]) => [t.s[sec][0], pars.map((n) => t.s[sec][1][n]).filter(Boolean)]);
  }
  function renderLookup() {
    loadAbilities();
    $("lookupInput").value = S.lookup || "";
    const c = exact(S.lookup) || (S.lookup ? champ(S.lookup) : null);
    if (!c) { $("lookupOut").innerHTML = S.lookup ? `<div class="empty">No champion matches “${esc(S.lookup)}”.</div>` : ""; return; }
    const d = eng.describe(c);
    const e = rosterEntry(c);
    const list = (arr) => (arr.length ? arr.map((x) => esc(x)).join(", ") : `<span class="note">None</span>`);
    // Effects as buttons that show the text granting them; "sig" when only the Signature Ability gives it.
    const sg = new Set([...(c.sg || []).map((id) => "a:" + id), ...(c.sgi || []).map((id) => "i:" + id), ...(c.sgx || []).map((id) => "x:" + id)]);
    const keyFor = (name, kind) => {
      if (kind === "i") { const code = c.im.find((x) => eng.db.immunities[x] && eng.db.immunities[x].n === name); return code ? "i:" + code : null; }
      const id = eng.abilityId(name);
      return id == null ? null : `${kind}:${id}`;
    };
    const fxb = (arr, kind = "a") => (arr.length ? arr.map((x) => {
      const k = keyFor(x, kind);
      const has = k && sourceText(c.id, k).length;
      const inner = `${fxIcon(x)}${esc(x)}${k && sg.has(k) ? `<span class="sigtag" title="Only from the Signature Ability">sig</span>` : ""}`;
      return has ? `<button type="button" class="fxn fxb${S.why === k ? " on" : ""}" data-act="why" data-k="${esc(k)}">${inner}</button>` : `<span class="fxn">${inner}</span>`;
    }).join(" ") : `<span class="note">None</span>`);
    const fx = (arr) => fxb(arr, "a");
    const champList = (arr) => (arr.length ? `<div class="chips">${arr.map((n) => { const cc = champ(n); return `<span class="chip${rosterEntry(cc) ? " mine" : ""}">${dot(cc)}${esc(n)}</span>`; }).join("")}</div>` : `<span class="note">None listed</span>`);
    const ab = d.abilities;
    $("lookupOut").innerHTML = `<div class="card">
      <div class="lhead">${ASSETS && c.img ? `<img class="hero r${c.c}" src="assets/portraits/${esc(c.img)}.webp" alt="">` : ""}<div><div class="row"><h2>${ASSETS && c.img ? "" : dot(c)}${esc(c.n)}</h2>${badge(e)}${c.df ? `<span class="badge">War defender</span>` : ""}</div><p class="note">${classIcon(c)} ${esc(d.className)}${c.d ? ` · released ${esc(c.d)}` : ""}</p></div></div>
      <dl class="kv">
        <dt>Basic hits</dt><dd>${d.hits ? esc(hitsText(d.hits)) : `<span class="note">Unknown</span>`}</dd>
        <dt>Style</dt><dd>${list(d.style)}</dd>
        <dt>AW tags</dt><dd>${list(d.awTags.map((t) => t.replace(/^AW: /, "#")))}</dd>
        <dt>Buffs</dt><dd>${fx(ab.buffs)}</dd>
        <dt>Debuffs on opponent</dt><dd>${fx(ab.debuffs)}</dd>
        <dt>Passives (self)</dt><dd>${fx(ab.passiveSelf)}</dd>
        <dt>Passives on opponent</dt><dd>${fx(ab.passiveOpp)}</dd>
        <dt>Other abilities</dt><dd>${fx(ab.other)}</dd>
        <dt>Immune to</dt><dd>${fxb(d.immunities.full, "i")}</dd>
        <dt>Partly resists</dt><dd>${list(d.immunities.partial)}</dd>
        <dt>Purifies</dt><dd>${list(d.immunities.purify)}</dd>
        <dt>Punishes</dt><dd>${list(d.reacts)}</dd>
        <dt>Counters defenders</dt><dd>${champList(d.counters)}</dd>
        <dt>Counters abilities</dt><dd>${fxb(d.countersAbilities, "x")}</dd>
        <dt>Countered by</dt><dd>${champList(d.counteredBy)}</dd>
        <dt>Synergies</dt><dd>${d.synergies.length ? `<ul class="syns">${d.synergies.map((x) => `<li><b>${esc(x.name)}</b>: ${esc(x.grants)} <span class="note">with</span> ${x.partners.map((n) => `<span class="${rosterEntry(champ(n)) ? "in" : ""}">${esc(n)}</span>`).join(" or ")}</li>`).join("")}</ul>` : `<span class="note">None that change matchups</span>`}</dd>
      </dl>
      ${d.stats ? `<details class="kit"><summary>Stats at top rank</summary><table class="stats"><tbody>${d.stats.map((x) => `<tr><th>${esc(x.label)}</th><td>${x.value.toLocaleString("en-US")}</td><td class="note">${x.rank ? `#${esc(String(x.rank).replace(/^T/, ""))}${/^T/.test(x.rank) ? " (tied)" : ""} of ${eng.db.champions.length}` : ""}</td></tr>`).join("")}</tbody></table><p class="note">mcoc.gg's figures at the champion's highest rank; the rank is among all champions.</p></details>` : ""}
      ${whyPanel(c)}
      ${ABIL && ABIL[c.id] ? `<details class="kit"><summary>Full ability text</summary>${ABIL[c.id].s.map(([title, pars]) => `<h4>${esc(title)}</h4>${pars.map((x) => `<p>${esc(x)}</p>`).join("")}`).join("")}</details>`
        : ASSETS ? (ABIL ? "" : `<p class="note">Loading ability text…</p>`) : `<p class="note">Ability text is on the hosted page.</p>`}
      </div>`;
  }
  // The text behind the effect picked in Lookup.
  function whyPanel(c) {
    if (!S.why) return "";
    const src = sourceText(c.id, S.why);
    if (!src.length) return "";
    return `<div class="why-src"><div class="row" style="justify-content:space-between"><b>Where it comes from</b><button class="x" type="button" data-act="why" data-k="" aria-label="Close">×</button></div>${src.map(([title, pars]) => `<p class="note"><b>${esc(title)}</b></p>${pars.map((x) => `<p>${esc(x)}</p>`).join("")}`).join("")}</div>`;
  }

  // ---------- roster ----------
  const addSel = new Set(); // champions ticked in "Add champions" (not saved)
  const classButtons = (sel, act) => `<button type="button" data-act="${act}" data-c="0" aria-pressed="${!sel}">All</button>` +
    [1, 2, 3, 4, 5, 6, 7].map((k) => `<button type="button" data-act="${act}" data-c="${k}" aria-pressed="${sel === k}">${classIcon({ c: k })}${esc(eng.className(k))}</button>`).join("");
  function renderRoster() {
    const v = S.rosterView || (S.rosterView = { q: "", cls: 0, sort: "name", addCls: 0 });
    $("rosterTitle").textContent = `Roster · ${S.roster.length} champions`;
    $("rosterClass").innerHTML = classButtons(v.cls, "rClass");
    $("rosterSort").value = v.sort;
    if ($("rosterFilter").value !== v.q) $("rosterFilter").value = v.q;
    const q = v.q.trim().toLowerCase();
    const rows = S.roster.map((x, i) => ({ ...x, i, c: champ(x.name) }))
      .filter((r) => r.c && (!v.cls || r.c.c === v.cls) && (!q || r.c.n.toLowerCase().includes(q)))
      .map((r) => ({ ...r, pi: eng.prestige(r.c, r) || 0 }));
    rows.sort(v.sort === "pi" ? (a, b) => b.pi - a.pi || a.c.n.localeCompare(b.c.n)
      : v.sort === "class" ? (a, b) => a.c.c - b.c.c || a.c.n.localeCompare(b.c.n)
      : (a, b) => a.c.n.localeCompare(b.c.n));
    $("rosterList").innerHTML = rows.map((r) => `<li class="rcard">${dot(r.c)}<div><b>${esc(r.c.n)}</b><span class="note">${r.pi ? r.pi.toLocaleString("en-US") + " prestige" : (r.c.st || 7) < 7 ? "6★ only" : "Prestige unknown"}</span>
        <div class="ctl"><select id="rr-${r.i}" data-act="rRank" data-i="${r.i}" aria-label="Rank for ${esc(r.c.n)}">${[5, 4, 3, 2, 1].map((x) => `<option value="${x}"${x === r.rank ? " selected" : ""}>R${x}</option>`).join("")}</select>
        <select id="ra-${r.i}" data-act="rAsc" data-i="${r.i}" aria-label="Ascension for ${esc(r.c.n)}"${r.c.asc ? "" : " disabled title=\"Can't ascend\""}>${[0, 1, 2].map((x) => `<option value="${x}"${x === (r.asc || 0) ? " selected" : ""}>${x ? "A" + x : "No asc"}</option>`).join("")}</select></div>
        ${r.c.sg || r.c.sgi || r.c.sgx ? `<label class="awk" title="Effects only the Signature Ability gives: ${esc([...(r.c.sg || []).map((id) => eng.abilityName(id)), ...(r.c.sgi || []).map((x) => eng.db.immunities[x] ? eng.db.immunities[x].n + " immunity" : x)].join(", "))}"><input type="checkbox" data-act="rAwake" data-i="${r.i}"${r.awakened === false ? "" : " checked"}> Awakened</label>` : ""}</div>
        <button class="x" type="button" data-act="rDel" data-i="${r.i}" aria-label="Remove ${esc(r.c.n)}">×</button></li>`).join("") || `<li class="empty">No champions match.</li>`;
    $("rosterJson").value = JSON.stringify(S.roster, null, 1);
    renderAddGrid();
  }
  function renderAddGrid() {
    const v = S.rosterView;
    $("addClass").innerHTML = classButtons(v.addCls, "aClass");
    const q = ($("addFilter").value || "").trim().toLowerCase();
    const pool = eng.db.champions.filter((c) => !rosterEntry(c) && (!v.addCls || c.c === v.addCls) && (!q || c.n.toLowerCase().includes(q) || (c.al || "").toLowerCase().includes(q)))
      .sort((a, b) => a.n.localeCompare(b.n));
    $("addGrid").innerHTML = pool.map((c) => `<li><button type="button" data-act="addToggle" data-id="${c.id}" aria-pressed="${addSel.has(c.id)}" title="${esc(c.n)}">${dot(c)}<span>${esc(c.n)}</span>${(c.st || 7) < 7 ? `<span class="six">6★ only</span>` : ""}</button></li>`).join("") || `<li class="note">Everyone matching is already in your roster.</li>`;
    $("addBtn").textContent = addSel.size ? `Add ${addSel.size} selected` : "Add selected";
    $("addBtn").disabled = !addSel.size;
  }

  // ---------- nodes ----------
  let editing = null;
  const NODE_FIELDS = [["nf-grants", "grants"], ["nf-inflicts", "inflicts"], ["nf-immune", "immune"], ["nf-reacts", "reacts"], ["nf-wants", "wants"], ["nf-punishes", "punishes"], ["nf-likes", "defenderLikes"]];
  const FIELD_LABEL = { grants: "Defender gains", inflicts: "Inflicts on attacker", immune: "Defender immune to", reacts: "Defender punishes", wants: "Helps", punishes: "Shuts down", defenderLikes: "Boosts" };

  // "8 contact physical, 1 projectile energy" (mediums, lights and heavy; mcoc.gg has no special-attack hits).
  const hitsText = (h) => [["contact physical", h.contactPhysical], ["contact energy", h.contactEnergy], ["projectile physical", h.projectilePhysical], ["projectile energy", h.projectileEnergy]]
    .filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ");

  function readNodeText() {
    const text = $("nf-text").value.trim();
    if (!text) { $("nf-readout").textContent = "Paste the node text first."; return; }
    const r = eng.parseNodeText(text);
    for (const [id, k] of NODE_FIELDS) $(id).value = r[k].join(", ");
    if (!$("nf-desc").value.trim()) $("nf-desc").value = text;
    const found = Object.keys(FIELD_LABEL).filter((k) => r[k].length).map((k) => `<li><b>${FIELD_LABEL[k]}:</b> ${esc(r[k].join(", "))}${k === "wants" ? " <span class=\"note\">(answers to what it grants)</span>" : ""}</li>`).join("");
    $("nf-contact").checked = r.contact === "punished";
    const contactLine = r.contact ? "<li><b>Punishes contact:</b> yes (projectile attackers avoid it)</li>" : "";
    const unread = r.unread.length ? `<p style="margin:6px 0 0"><b>Couldn't read</b> (add these by hand if they matter):</p><ul style="margin:2px 0 0">${r.unread.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
    $("nf-readout").innerHTML = (found || contactLine ? `<ul style="margin:0">${found}${contactLine}</ul>` : "<p>No ability names found.</p>") + unread;
  }
  function renderNodes() {
    const line = (label, arr) => (arr && arr.length ? `<p><b>${label}:</b> ${fxList(arr)}</p>` : "");
    const card = (n) => `<div class="nodecard"><div class="row" style="justify-content:space-between"><h3>${nodeIcon(n)}${esc(n.name)}</h3><span class="badge">${KIND_LABEL[n.kind] || "Node type"}</span></div>
      ${n.desc ? `<p>${esc(n.desc)}</p>` : ""}${n.source ? `<p class="src"><a href="${esc(n.source)}" target="_blank" rel="noopener">Source</a>${n.auto ? " · effects read from this text automatically; check them" : ""}</p>` : ""}${n.undescribed ? `<p class="src">No description found yet. Edit it to paste the in-game text.</p>` : ""}${n.stat ? `<p class="src">Stat boost: harder fight, same answers.</p>` : ""}
      ${line("Handled by tag", (n.counterTags || []).map((t) => eng.tagName(t).replace(/^AW: /, "#")))}
      ${line("Defender gains", n.grants)}${line("Inflicts", n.inflicts)}${line("Inflicts (passive)", n.inflictsPassive)}${n.punishesBuffs ? "<p><b>Punishes your buffs</b></p>" : ""}${line("Defender immune to", n.immune)}${line("Defender punishes", n.reacts)}${line("Helps", n.wants)}${line("Shuts down", n.punishes)}${line("Boosts defenders with", n.defenderLikes)}${n.contact === "punished" ? "<p><b>Punishes contact:</b> projectile attackers avoid it</p>" : ""}${n.weight && Number(n.weight) !== 1 ? `<p><b>Weight:</b> ×${esc(n.weight)}</p>` : ""}
      <div class="acts"><button class="btn small" type="button" data-act="editNode" data-id="${esc(n.id)}">Edit</button>${(S.customNodes || []).some((c) => c.id === n.id) ? `<button class="btn small" type="button" data-act="delCustom" data-id="${esc(n.id)}">${data.nodes.nodes.some((b) => b.id === n.id) ? "Revert" : "Delete"}</button>` : ""}</div></div>`;
    $("nodeList").innerHTML = lib.nodes.filter((n) => n.kind !== "season").map(card).join("");
    const q = ($("seasonFilter").value || "").toLowerCase();
    const seasonList = lib.nodes.filter((n) => n.kind === "season" && (!q || n.name.toLowerCase().includes(q) || (n.desc || "").toLowerCase().includes(q)));
    $("seasonCount").textContent = data.season ? `Season ${data.season.season} · ${lib.nodes.filter((n) => n.kind === "season").length} node effects` : "";
    $("seasonNodes").hidden = !data.season;
    $("seasonNodeList").innerHTML = seasonList.map(card).join("") || `<p class="note">No matches.</p>`;
    // Season tactics: mcoc.gg's text, and what the scoring takes from it.
    const tacs = Object.entries(eng.db.tactics || {}).sort((a, b) => Number(b[0].slice(2)) - Number(a[0].slice(2)));
    const T = lib.tactics || {};
    $("tacticList").innerHTML = tacs.map(([tag, t]) => {
      const fx = T[tag] || {};
      const scored = t.side === "defense"
        ? [line("Defender gains", fx.grants), line("Inflicts", fx.inflicts), line("Helps", fx.wants), line("Boosts defenders with", fx.defenderLikes)].join("")
        : [line("Attacker gains", (fx.gains || []).filter(([, w]) => w !== "opponent").map(([a]) => a)), line("Puts on the defender", (fx.gains || []).filter(([, w]) => w === "opponent").map(([a]) => a)), line("Counters", fx.counters)].join("");
      return `<div class="nodecard"><div class="row" style="justify-content:space-between"><h3>${esc(t.n)}</h3><span class="badge">${t.side === "defense" ? "Defense tactic" : "Attack tactic"}</span></div>
        <p>${esc(t.text)}</p>${scored || `<p><b>Scored as:</b> the flat tactic bonus only</p>`}</div>`;
    }).join("");
    $("nf-tag").innerHTML = `<option value="">None</option>` + Object.keys(eng.db.tags).filter((t) => t.startsWith("AW")).map((t) => `<option value="${t}">${esc(eng.tagName(t))}</option>`).join("");
    $("nodesJson").value = JSON.stringify({ nodes: lib.nodes }, null, 1);
  }

  function fillForm(n) {
    editing = n ? n.id : null;
    $("nodeFormTitle").textContent = n ? `Edit ${n.name}` : "Add a node";
    $("nf-name").value = n?.name || "";
    $("nf-tag").value = (n?.counterTags || [])[0] || "";
    $("nf-desc").value = n?.desc || "";
    for (const [id, k] of NODE_FIELDS) $(id).value = (n?.[k] || []).join(", ");
    $("nf-weight").value = String(n?.weight || 1);
    $("nf-contact").checked = n?.contact === "punished";
    $("nf-text").value = "";
    $("nf-readout").innerHTML = "";
    $("nodeMsg").textContent = "";
    $("nodeMsg").classList.remove("ok");
  }

  // ---------- champion picker ----------
  // Suggestions with portraits under inputs marked data-picker. "add" (roster)
  // leaves out champions you already have. Arrows and Enter choose; Escape closes.
  const picker = { box: null, input: null, items: [], idx: -1 };
  function pickerRender() {
    const { box, items, idx } = picker;
    box.innerHTML = items.length
      ? items.map((c, k) => `<li role="option" id="pk-${k}" data-k="${k}" aria-selected="${k === idx}">${dot(c)}<span class="pn">${esc(c.n)}</span><span class="note">${esc(eng.className(c.c))}</span>${badge(rosterEntry(c))}</li>`).join("")
      : `<li class="none">No champion matches</li>`;
    picker.input.setAttribute("aria-activedescendant", idx >= 0 ? `pk-${idx}` : "");
  }
  function pickerOpen(input) {
    const q = input.value.trim();
    if (!q) return pickerClose();
    let items = eng.searchChampions(q, 30);
    if (input.dataset.picker === "add") items = items.filter((c) => !rosterEntry(c));
    picker.input = input; picker.items = items.slice(0, 8); picker.idx = picker.items.length ? 0 : -1;
    if (!picker.box) { picker.box = document.createElement("ul"); picker.box.className = "picker"; picker.box.setAttribute("role", "listbox"); document.body.appendChild(picker.box); }
    const r = input.getBoundingClientRect();
    Object.assign(picker.box.style, { left: `${r.left + window.scrollX}px`, top: `${r.bottom + window.scrollY + 4}px`, width: `${Math.max(r.width, 240)}px`, display: "block" });
    input.setAttribute("aria-expanded", "true");
    pickerRender();
  }
  function pickerClose() {
    if (picker.box) picker.box.style.display = "none";
    if (picker.input) picker.input.setAttribute("aria-expanded", "false");
    picker.input = null; picker.items = []; picker.idx = -1;
  }
  function pickerChoose(k) {
    const c = picker.items[k], input = picker.input;
    if (!c || !input) return;
    input.value = c.n;
    pickerClose();
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function bindPicker() {
    document.addEventListener("input", (ev) => { if (ev.target.matches("[data-picker]")) pickerOpen(ev.target); });
    document.addEventListener("keydown", (ev) => {
      if (!picker.input || ev.target !== picker.input) return;
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        const n = picker.items.length;
        if (n) picker.idx = (picker.idx + (ev.key === "ArrowDown" ? 1 : n - 1)) % n;
        pickerRender();
      } else if (ev.key === "Enter" && picker.idx >= 0) { ev.preventDefault(); pickerChoose(picker.idx); }
      else if (ev.key === "Escape") pickerClose();
    });
    document.addEventListener("mousedown", (ev) => {
      const li = ev.target.closest(".picker li[data-k]");
      if (li) { ev.preventDefault(); pickerChoose(Number(li.dataset.k)); }
    });
    document.addEventListener("focusout", (ev) => { if (ev.target === picker.input) setTimeout(pickerClose, 120); });
    window.addEventListener("resize", pickerClose);
    for (const el of document.querySelectorAll("[data-picker]")) { el.setAttribute("role", "combobox"); el.setAttribute("aria-autocomplete", "list"); el.setAttribute("aria-expanded", "false"); }
  }

  // ---------- shell ----------
  function show(tab) {
    if (!TABS.includes(tab)) tab = "attack";
    for (const t of TABS) $("v-" + t).classList.toggle("on", t === tab);
    for (const a of document.querySelectorAll("nav a")) {
      if (a.dataset.tab === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    }
    ({ attack: renderAttack, map: renderMap, defense: renderDefense, lookup: renderLookup, roster: renderRoster, nodes: renderNodes })[tab]();
  }
  const current = () => location.hash.slice(1).split("?")[0] || "attack";

  // ---------- sharing ----------
  // A path travels in the link: #attack?p=<base64url JSON>. Rosters stay private.
  const b64 = { enc: (str) => btoa(unescape(encodeURIComponent(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    dec: (str) => decodeURIComponent(escape(atob(str.replace(/-/g, "+").replace(/_/g, "/")))) };
  function shareLink() {
    const p = { v: 1, t: S.tier || undefined, ts: S.teamSize, at: S.atkTactic || undefined, dt: S.defTactic || undefined, pn: S.pathNodes.length ? S.pathNodes : undefined,
      f: S.fights.map((f) => ({ d: f.defender || undefined, n: f.nodes.filter((id) => !(f.autoNodes || []).includes(id)), g: f.grants.length ? f.grants : undefined, w: f.weightSet ? f.weight || 1 : undefined, m: f.mapNode || undefined })) };
    return `${location.origin}${location.pathname}#attack?p=${b64.enc(JSON.stringify(p))}`;
  }
  function applySharedPath() {
    const m = /[?&]p=([A-Za-z0-9_-]+)/.exec(location.hash);
    if (!m) return false;
    try {
      const p = JSON.parse(b64.dec(m[1]));
      S.tier = p.t || ""; S.teamSize = p.ts || 3; S.atkTactic = p.at || ""; S.defTactic = p.dt || ""; S.pathNodes = p.pn || [];
      S.fights = (p.f || []).map((f) => ({ defender: f.d || "", nodes: (f.n || []).filter((id) => nodeById(id)), grants: f.g || [], ...(f.w ? { weight: f.w, weightSet: true } : {}), ...(f.m ? { mapNode: f.m } : {}) }));
      if (!S.fights.length) S.fights = [{ defender: "", nodes: [], grants: [] }];
      for (const f of S.fights) applyMapNode(f);
      S.sel = 0; S.teamSel = 0; S.example = false; S.locked = [];
      history.replaceState(null, "", location.pathname + "#attack");
      return true;
    } catch { return false; }
  }
  // The selected team's plan as text for alliance chat.
  function planText() {
    const t = plan.teams[S.teamSel];
    if (!t) return "";
    const lines = [`Team: ${t.members.map((m) => m.champ.n).join(" / ")} (${Math.round(t.score)})`];
    for (const a of t.assign) {
      const f = plan.valid[a.fight];
      const where = f.mapNode ? `node ${f.mapNode}` : `fight ${f._i + 1}`;
      lines.push(`${where}: ${f.defender || "node fight"} -> ${plan.entries[a.index].champ.n} (${Math.round(a.result.score)})${a.gaps.length ? `; no answer to ${a.gaps.map((g) => g.label).join(", ")}` : ""}`);
    }
    if (t.synergies && t.synergies.length) lines.push(`Synergies: ${[...new Set(t.synergies.map((x) => x.name))].join(", ")}`);
    return lines.join("\n");
  }
  const refresh = () => { save(); show(current()); };

  function copyText(text, msgEl, ta, okText = "Copied.") {
    const done = () => { if (msgEl) msgEl.textContent = okText; };
    const fallback = () => { if (ta) ta.select(); else window.prompt("Copy this:", text); if (msgEl) msgEl.textContent = ta ? "Selected; copy it with your keyboard." : ""; };
    try { navigator.clipboard.writeText(text).then(done, fallback); } catch { fallback(); }
  }

  function bind() {
    window.addEventListener("hashchange", () => show(current()));
    bindPicker();

    document.addEventListener("click", (ev) => {
      const t = ev.target.closest("[data-act],[data-fight],[data-team]");
      if (!t) return;
      const act = t.dataset.act;
      const i = Number(t.dataset.i);
      if (!act && t.dataset.team != null) { S.teamSel = Number(t.dataset.team); return refresh(); }
      if (!act && t.dataset.fight != null) {
        if (ev.target.closest("input,select,button")) return;
        if (S.sel !== Number(t.dataset.fight)) { S.sel = Number(t.dataset.fight); refresh(); }
        return;
      }
      if (act === "addFight") { S.fights.push({ defender: "", nodes: [], grants: [] }); S.sel = S.fights.length - 1; S.example = false; refresh(); setTimeout(() => { $("def-" + S.sel)?.focus(); $("def-" + S.sel)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, 0); return; }
      if (act === "delFight") { S.fights.splice(i, 1); if (!S.fights.length) S.fights.push({ defender: "", nodes: [], grants: [] }); S.sel = Math.min(S.sel, S.fights.length - 1); S.example = false; return refresh(); }
      if (act === "delNode") { S.fights[i].nodes.splice(Number(t.dataset.k), 1); return refresh(); }
      if (act === "why") { S.why = S.why === t.dataset.k ? "" : t.dataset.k; return refresh(); }
      if (act === "planMapPath") {
        S.fights = t.dataset.nodes.split(",").map((n) => ({ defender: "", nodes: [], grants: [], mapNode: Number(n) }));
        for (const f of S.fights) applyMapNode(f);
        S.sel = 0; S.teamSel = 0; S.example = false;
        save(); location.hash = "#attack"; return;
      }
      if (act === "addMapNode") {
        const n = Number(t.dataset.n);
        if (S.example) S.fights = [];
        S.fights = S.fights.filter((f) => f.defender || f.nodes.length || f.grants.length || f.mapNode);
        const f = { defender: "", nodes: [], grants: [], mapNode: n };
        applyMapNode(f); S.fights.push(f); S.example = false;
        save(); renderMap();
        $("mapMsg").textContent = `Added node ${n} to your path on the Attack tab.`;
        return;
      }
      if (act === "pickPool") { S.fights[i].defender = t.dataset.n; S.sel = i; S.example = false; return refresh(); }
      if (act === "delGrant") { S.fights[i].grants.splice(Number(t.dataset.k), 1); return refresh(); }
      if (act === "delPathNode") { S.pathNodes.splice(Number(t.dataset.k), 1); return refresh(); }
      if (act === "lock") { const n = t.dataset.n; S.locked = [...new Set([...S.locked, n])].slice(-S.teamSize); S.excluded = S.excluded.filter((x) => x !== n); return refresh(); }
      if (act === "skip") { const n = t.dataset.n; S.excluded = [...new Set([...S.excluded, n])]; S.locked = S.locked.filter((x) => x !== n); return refresh(); }
      if (act === "unlock") { S.locked = S.locked.filter((x) => x !== t.dataset.n); return refresh(); }
      if (act === "unskip") { S.excluded = S.excluded.filter((x) => x !== t.dataset.n); return refresh(); }
      if (act === "skipDef") { S.defExcluded = [...new Set([...S.defExcluded, t.dataset.n])]; return refresh(); }
      if (act === "unskipDef") { S.defExcluded = S.defExcluded.filter((x) => x !== t.dataset.n); return refresh(); }
      if (act === "rDel") { S.roster.splice(i, 1); return refresh(); }
      if (act === "rClass") { S.rosterView.cls = Number(t.dataset.c); return refresh(); }
      if (act === "aClass") { S.rosterView.addCls = Number(t.dataset.c); save(); return renderAddGrid(); }
      if (act === "addToggle") { const id = Number(t.dataset.id); if (addSel.has(id)) addSel.delete(id); else addSel.add(id); t.setAttribute("aria-pressed", String(addSel.has(id))); $("addBtn").textContent = addSel.size ? `Add ${addSel.size} selected` : "Add selected"; $("addBtn").disabled = !addSel.size; return; }
      if (act === "editNode") { fillForm(nodeById(t.dataset.id)); $("nf-name").focus(); return; }
      if (act === "delCustom") { S.customNodes = S.customNodes.filter((c) => c.id !== t.dataset.id); rebuildLibrary(); return refresh(); }
    });

    document.addEventListener("keydown", (ev) => {
      const t = ev.target.closest("[data-team]");
      if (t && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); S.teamSel = Number(t.dataset.team); refresh(); }
    });

    document.addEventListener("change", (ev) => {
      const t = ev.target;
      if (t.matches && t.matches("[data-picker]") && picker.input === t) pickerClose();
      const act = t.dataset.act;
      const i = Number(t.dataset.i);
      if (act === "defender") {
        const c = champ(t.value);
        S.fights[i].defender = c && t.value.trim() ? c.n : t.value.trim();
        S.sel = i; S.example = false; return refresh();
      }
      if (act === "fightWeight") { S.fights[i].weight = Number(t.value); S.fights[i].weightSet = true; if (S.fights[i].weight === 1) delete S.fights[i].weight; S.example = false; return refresh(); }
      if (act === "mapNode") {
        const f = S.fights[i];
        const n = Number(t.value);
        f.mapNode = n >= 1 && n <= 50 ? n : null;
        if (f.pool && f.pool.length && f.pool.includes(f.defender)) f.defender = ""; // the old node's defender
        applyMapNode(f); S.sel = i; S.example = false; return refresh();
      }
      if (t.id === "mapTeamSize") { S.teamSize = Number(t.value); S.locked = S.locked.slice(-S.teamSize); return refresh(); }
      if (t.id === "warTier" || t.id === "mapTier") {
        S.tier = t.value;
        for (const f of S.fights) applyMapNode(f);
        // The season's tactics, if none are picked yet.
        if (data.season && S.tier) {
          const tac = data.season.tactics || {};
          if (!S.defTactic && tac.defense?.tag) S.defTactic = tac.defense.tag;
          if (!S.atkTactic && tac.attack?.tag) S.atkTactic = tac.attack.tag;
        }
        return refresh();
      }
      if (t.id === "pathNode" && t.value) { const id = t.value.replace(/^node:/, ""); if (!S.pathNodes.includes(id)) S.pathNodes.push(id); return refresh(); }
      if (act === "addNode" && t.value) {
        const [kind, val] = t.value.split(/:(.*)/s);
        const f = S.fights[i];
        if (kind === "node" && !f.nodes.includes(val)) f.nodes.push(val);
        if (kind === "grant" && !f.grants.includes(val)) f.grants.push(val);
        S.sel = i; S.example = false; return refresh();
      }
      if (act === "slotNode") { S.slots[Number(t.dataset.j)] = t.value; return refresh(); }
      if (act === "rRank") { S.roster[i].rank = Number(t.value); return refresh(); }
      if (act === "rAsc") { S.roster[i].asc = Number(t.value); return refresh(); }
      if (t.id === "teamSize") { S.teamSize = Number(t.value); S.locked = S.locked.slice(-S.teamSize); return refresh(); }
      if (t.id === "atkTactic") { S.atkTactic = t.value; return refresh(); }
      if (t.id === "defTactic" || t.id === "defTactic2") { S.defTactic = t.value; return refresh(); }
      if (t.id === "allChamps") { S.all = t.checked; return refresh(); }
      if (t.id === "useSynergies") { S.synergies = t.checked; return refresh(); }
      if (t.id === "lookupInput") {
        // Leaving the box fires change too; redrawing then would swallow the tap that caused it.
        if (t.value.trim() === S.lookup) return;
        S.lookup = t.value.trim(); S.why = ""; return refresh();
      }
      if (act === "rAwake") { if (t.checked) delete S.roster[i].awakened; else S.roster[i].awakened = false; return refresh(); }
      if (t.id === "rosterSort") { S.rosterView.sort = t.value; return refresh(); }
    });

    $("copyPlan").addEventListener("click", () => copyText(planText(), $("shareMsg"), null));
    $("shareLink").addEventListener("click", () => copyText(shareLink(), $("shareMsg"), null, "Link copied: it opens this path (not your roster)."));
    $("clearPath").addEventListener("click", () => { S.fights = [{ defender: "", nodes: [], grants: [] }]; S.sel = 0; S.example = false; S.locked = []; refresh(); });
    $("slotPlus").addEventListener("click", () => { if (S.slots.length < 10) S.slots.push(""); refresh(); });
    $("slotMinus").addEventListener("click", () => { if (S.slots.length > 1) S.slots.pop(); refresh(); });
    $("lookupToPath").addEventListener("click", () => {
      const c = exact(S.lookup) || champ(S.lookup);
      if (!c) return;
      const blank = S.fights.findIndex((f) => !f.defender && !f.nodes.length && !f.grants.length);
      if (blank >= 0) S.fights[blank].defender = c.n; else S.fights.push({ defender: c.n, nodes: [], grants: [] });
      S.sel = blank >= 0 ? blank : S.fights.length - 1; S.example = false; save(); location.hash = "attack";
    });

    $("addBtn").addEventListener("click", () => {
      const rank = Number($("addRank").value), asc = Number($("addAsc").value);
      const added = [];
      for (const id of addSel) {
        const c = eng.findChampion(id);
        if (!c || rosterEntry(c)) continue;
        S.roster.push({ name: c.n, stars: 7, rank, asc: c.asc ? asc : 0 });
        added.push(c.n);
      }
      addSel.clear();
      refresh();
      $("addMsg").textContent = added.length ? `Added ${added.length}: ${added.slice(0, 6).join(", ")}${added.length > 6 ? ", …" : ""}` : "";
    });
    $("rosterFilter").addEventListener("input", () => { S.rosterView.q = $("rosterFilter").value; save(); renderRoster(); });
    $("addFilter").addEventListener("input", () => renderAddGrid());
    $("rosterReset").addEventListener("click", () => { S.roster = clone(data.roster.champions); refresh(); });
    $("rosterCopy").addEventListener("click", () => copyText($("rosterJson").value, $("rosterMsg"), $("rosterJson")));
    $("rosterImport").addEventListener("click", () => {
      try {
        let arr = JSON.parse($("rosterJson").value);
        if (!Array.isArray(arr)) arr = arr.champions;
        const bad = [], good = [];
        for (const r of arr) { const c = champ(r.name); if (c) good.push({ name: c.n, stars: r.stars || 7, rank: Number(r.rank) || 4, asc: Number(r.asc) || 0 }); else bad.push(r.name); }
        if (!good.length) throw new Error("no champions");
        S.roster = good; refresh();
        $("rosterMsg").textContent = bad.length ? `Imported ${good.length}; not found: ${bad.join(", ")}` : `Imported ${good.length}.`;
      } catch (e) { $("rosterMsg").textContent = "That isn't roster JSON: " + e.message; }
    });
    $("seasonFilter").addEventListener("input", () => renderNodes());
    $("nodesCopy").addEventListener("click", () => copyText($("nodesJson").value, null, $("nodesJson")));
    $("nf-cancel").addEventListener("click", () => fillForm(null));
    $("nf-read").addEventListener("click", readNodeText);
    $("nodeForm").addEventListener("submit", (ev) => {
      ev.preventDefault();
      const name = $("nf-name").value.trim();
      if (!name) return;
      const unknown = [];
      const list = (id) => $(id).value.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
        const aid = eng.abilityId(s);
        if (aid == null) { unknown.push(s); return s; }
        return eng.abilityName(aid);
      });
      // Immunities and punished effects can be effect names that aren't abilities (Debuffs, Critical Hits).
      const effects = (id) => $(id).value.split(",").map((s) => s.trim()).filter(Boolean).filter((s) => {
        if (eng.effectBase(s)) return true;
        unknown.push(s); return false;
      });
      const node = { id: editing || "custom-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Date.now().toString(36), name, kind: "custom", desc: $("nf-desc").value.trim(),
        counterTags: $("nf-tag").value ? [$("nf-tag").value] : [], grants: list("nf-grants"), inflicts: list("nf-inflicts"), immune: effects("nf-immune"), reacts: effects("nf-reacts"),
        wants: list("nf-wants"), punishes: list("nf-punishes"), defenderLikes: list("nf-likes") };
      if (Number($("nf-weight").value) !== 1) node.weight = Number($("nf-weight").value);
      if ($("nf-contact").checked) node.contact = "punished";
      if (unknown.length) { $("nodeMsg").textContent = `Not mcoc.gg ability or effect names: ${unknown.join(", ")}. Check spelling in the Lookup tab.`; return; }
      const base = data.nodes.nodes.find((n) => n.id === node.id);
      if (base) node.kind = base.kind;
      // Keep fields the form doesn't edit (passive effects, buff punishing, source).
      const prior = editing ? nodeById(editing) : null;
      if (prior) for (const k of ["inflictsPassive", "punishesBuffs", "source"]) if (prior[k] !== undefined) node[k] = prior[k];
      S.customNodes = (S.customNodes || []).filter((c) => c.id !== node.id).concat(node);
      rebuildLibrary(); fillForm(null); refresh();
      $("nodeMsg").textContent = `Saved ${name}.`;
      $("nodeMsg").classList.add("ok");
    });
  }

  async function start() {
    try {
      data = await getData();
    } catch (e) {
      $("meta").textContent = "Couldn't load champion data: " + e.message;
      return;
    }
    lib = { nodes: [], tactics: data.nodes.tactics || {} };
    eng = createEngine(data.db, lib);
    const saved = loadState();
    S = Object.assign({
      roster: clone(data.roster.champions), customNodes: [], fights: clone(EXAMPLE), example: true, sel: 0, teamSel: 0,
      teamSize: 3, atkTactic: "", defTactic: "", all: false, pathNodes: [], synergies: true, tier: "", locked: [], excluded: [], slots: ["", "", "", "", ""], defExcluded: [], lookup: "Dark Phoenix",
    }, saved || {});
    rebuildLibrary();
    // A shared path link replaces the current path (the roster stays yours).
    if (applySharedPath()) save();
    const m = data.db.meta;
    const exported = m.exportedAt ? new Date(m.exportedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
    $("meta").textContent = `mcoc.gg data, ${m.champions} champions through ${m.newest}${exported ? `, pulled ${exported}` : ""}`;
    $("champList").innerHTML = data.db.champions.map((c) => `<option value="${esc(c.n)}"></option>`).join("");
    bind();
    show(current());
  }

  // ---------- offline install (hosted page only) ----------
  function offline() {
    if (window.__AW__ || !("serviceWorker" in navigator) || !window.isSecureContext) return;
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("./sw.js").catch(() => { /* no offline copy; the page still works online */ });
    // A new deploy's worker takes over straight away; the open page keeps its
    // old copy until reloaded. Your roster and path are saved, so reloading is safe.
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController) $("updateBar").hidden = false; });
    $("updateReload").addEventListener("click", () => location.reload());
    let prompt = null;
    window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); prompt = e; $("installBtn").hidden = false; });
    window.addEventListener("appinstalled", () => { $("installBtn").hidden = true; });
    $("installBtn").addEventListener("click", async () => { if (!prompt) return; prompt.prompt(); await prompt.userChoice.catch(() => null); prompt = null; $("installBtn").hidden = true; });
  }

  start();
  offline();
}
