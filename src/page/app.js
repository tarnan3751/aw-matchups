import { createEngine, NODE_TAGS } from "./engine.js";

{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const KEY = "awm.v1";
  const TABS = ["attack", "defense", "lookup", "roster", "nodes"];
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
    const [db, nodes, roster] = await Promise.all([get("data/champions.json"), get("data/nodes.json"), get("data/roster.json")]);
    return { db, nodes, roster };
  }

  // ---------- helpers ----------
  const champ = (name) => (name ? eng.findChampion(name) : null);
  const exact = (name) => { const c = champ(name); return c && c.n.toLowerCase() === String(name).trim().toLowerCase() ? c : null; };
  const rosterEntry = (c) => c && S.roster.find((r) => champ(r.name)?.id === c.id);
  const badge = (e) => (e ? `<span class="badge">R${e.rank}${e.asc ? " A" + e.asc : ""}</span>` : "");
  const dot = (c) => (c ? `<span class="dot c${c.c}" title="${esc(eng.className(c.c))}"></span>` : "");
  const tacticLabel = (t) => "#" + eng.tagName(t).replace(/^AW: /, "");
  const nodeById = (id) => lib.nodes.find((n) => n.id === id);
  const fmt = (n) => (n > 0 ? "+" : "") + Math.round(n);

  function rebuildLibrary() {
    const custom = S.customNodes || [];
    const base = data.nodes.nodes.map((n) => custom.find((c) => c.id === n.id) || n);
    lib.nodes.splice(0, lib.nodes.length, ...base, ...custom.filter((c) => !data.nodes.nodes.some((n) => n.id === c.id)));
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
  const NODE_GROUPS = [["War nodes", (n) => n.kind === "war"], ["AW node tags", (n) => n.kind === "aw"], ["Node types", (n) => n.kind === "type"], ["Your nodes", (n) => n.kind === "custom"]];
  const KIND_LABEL = { war: "War node", aw: "AW node tag", custom: "Yours", type: "Node type" };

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
      ? eng.planPath(S.roster, fights, { teamSize: S.teamSize, attackerTactics: S.atkTactic ? [S.atkTactic] : [], defenderTactics: S.defTactic ? [S.defTactic] : [], locked: S.locked, excluded: S.excluded, pathNodes: S.pathNodes, synergies: S.synergies, limit: 5 })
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
      const chips = f.nodes.map((id, k) => `<span class="chip">${esc(nodeById(id)?.name || id)}<button class="x" type="button" data-act="delNode" data-i="${i}" data-k="${k}" aria-label="Remove node">×</button></span>`).join("") +
        f.grants.map((g, k) => `<span class="chip grant" title="Defender gains ${esc(g)}">+${esc(g)}<button class="x" type="button" data-act="delGrant" data-i="${i}" data-k="${k}" aria-label="Remove effect">×</button></span>`).join("");
      const p = pickFor(i);
      const pc = p && plan.entries[p.index].champ;
      const w = Number(f.weight) || 1;
      const gaps = p && p.gaps && p.gaps.length ? `<div class="gaps">Doesn't answer: ${p.gaps.map((g) => esc(g.label) + (g.others.length ? ` <span class="note">(${esc(g.others.join(", "))} does)</span>` : "")).join("; ")}</div>` : "";
      return `<div class="fight${i === S.sel ? " sel" : ""}${w > 1 ? " boss" : ""}" data-fight="${i}">
        <div class="fhead"><span class="node">${i + 1}</span><select id="fw-${i}" class="fw" data-act="fightWeight" data-i="${i}" aria-label="How much fight ${i + 1} matters">${FIGHT_WEIGHTS.map(([v, l]) => `<option value="${v}"${v === w ? " selected" : ""}>${l}</option>`).join("")}</select><span class="cls">${c ? dot(c) + " " + esc(eng.className(c.c)) : ""}</span><button class="x" type="button" data-act="delFight" data-i="${i}" aria-label="Remove fight ${i + 1}">×</button></div>
        <input id="def-${i}" list="champList" placeholder="Defender" autocomplete="off" value="${esc(f.defender)}" data-act="defender" data-i="${i}" aria-label="Defender for fight ${i + 1}"${bad ? ' aria-invalid="true" style="border-color:var(--red)"' : ""}>
        ${chips ? `<div class="chips">${chips}</div>` : ""}
        <select id="addnode-${i}" class="add" data-act="addNode" data-i="${i}" aria-label="Add a node to fight ${i + 1}">${opts}</select>
        <div class="pick">${pc ? `${dot(pc)}<b>${esc(pc.n)}</b><span class="sc">${Math.round(p.result.score)}</span>` : `<span class="note">${bad ? "Defender not found" : "Pick a defender or node"}</span>`}</div>
        ${p && p.synergyGain > 0 ? `<div class="note syn">+${Math.round(p.synergyGain)} from ${esc(p.result.synergies.map((x) => x.name).join(", "))}</div>` : ""}
        ${gaps}
      </div>`;
    }).join("") + `<button class="addfight" type="button" data-act="addFight">+ Add fight</button>`;
    $("exampleNote").hidden = !S.example;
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
    if (!S.all) list = list.filter((x) => !S.excluded.includes(x.champion.n));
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
  function renderLookup() {
    $("lookupInput").value = S.lookup || "";
    const c = exact(S.lookup) || (S.lookup ? champ(S.lookup) : null);
    if (!c) { $("lookupOut").innerHTML = S.lookup ? `<div class="empty">No champion matches “${esc(S.lookup)}”.</div>` : ""; return; }
    const d = eng.describe(c);
    const e = rosterEntry(c);
    const list = (arr) => (arr.length ? arr.map((x) => esc(x)).join(", ") : `<span class="note">None</span>`);
    const champList = (arr) => (arr.length ? `<div class="chips">${arr.map((n) => { const cc = champ(n); return `<span class="chip${rosterEntry(cc) ? " mine" : ""}">${dot(cc)}${esc(n)}</span>`; }).join("")}</div>` : `<span class="note">None listed</span>`);
    const ab = d.abilities;
    $("lookupOut").innerHTML = `<div class="card">
      <div class="row"><h2>${dot(c)} ${esc(c.n)}</h2>${badge(e)}${c.df ? `<span class="badge">War defender</span>` : ""}</div>
      <dl class="kv">
        <dt>Class</dt><dd>${esc(d.className)}${c.d ? ` · released ${esc(c.d)}` : ""}</dd>
        <dt>Basic hits</dt><dd>${d.hits ? esc(hitsText(d.hits)) : `<span class="note">Unknown</span>`}</dd>
        <dt>Style</dt><dd>${list(d.style)}</dd>
        <dt>AW tags</dt><dd>${list(d.awTags.map((t) => t.replace(/^AW: /, "#")))}</dd>
        <dt>Buffs</dt><dd>${list(ab.buffs)}</dd>
        <dt>Debuffs on opponent</dt><dd>${list(ab.debuffs)}</dd>
        <dt>Passives (self)</dt><dd>${list(ab.passiveSelf)}</dd>
        <dt>Passives on opponent</dt><dd>${list(ab.passiveOpp)}</dd>
        <dt>Other abilities</dt><dd>${list(ab.other)}</dd>
        <dt>Immune to</dt><dd>${list(d.immunities.full)}</dd>
        <dt>Partly resists</dt><dd>${list(d.immunities.partial)}</dd>
        <dt>Purifies</dt><dd>${list(d.immunities.purify)}</dd>
        <dt>Punishes</dt><dd>${list(d.reacts)}</dd>
        <dt>Counters defenders</dt><dd>${champList(d.counters)}</dd>
        <dt>Counters abilities</dt><dd>${list(d.countersAbilities)}</dd>
        <dt>Countered by</dt><dd>${champList(d.counteredBy)}</dd>
        <dt>Synergies</dt><dd>${d.synergies.length ? `<ul class="syns">${d.synergies.map((x) => `<li><b>${esc(x.name)}</b>: ${esc(x.grants)} <span class="note">with</span> ${x.partners.map((n) => `<span class="${rosterEntry(champ(n)) ? "in" : ""}">${esc(n)}</span>`).join(" or ")}</li>`).join("")}</ul>` : `<span class="note">None that change matchups</span>`}</dd>
      </dl></div>`;
  }

  // ---------- roster ----------
  function renderRoster() {
    $("rosterTitle").textContent = `Roster · ${S.roster.length} champions`;
    const groups = [5, 4, 3, 2, 1].map((r) => [r, S.roster.map((x, i) => ({ ...x, i })).filter((x) => x.rank === r).sort((a, b) => a.name.localeCompare(b.name))]).filter(([, l]) => l.length);
    $("rosterList").innerHTML = groups.map(([r, l]) => `<div class="rgroup"><h3>Rank ${r}</h3><span class="note">${l.length} champion${l.length === 1 ? "" : "s"}</span></div><ul class="rlist">${l.map((x) => {
      const c = champ(x.name);
      return `<li>${dot(c)}<span class="n">${esc(x.name)}</span>
        <select id="rr-${x.i}" data-act="rRank" data-i="${x.i}" aria-label="Rank for ${esc(x.name)}">${[5, 4, 3, 2, 1].map((v) => `<option${v === x.rank ? " selected" : ""}>${v}</option>`).join("")}</select>
        <select id="ra-${x.i}" data-act="rAsc" data-i="${x.i}" aria-label="Ascension for ${esc(x.name)}">${[0, 1, 2].map((v) => `<option value="${v}"${v === (x.asc || 0) ? " selected" : ""}>${v ? "A" + v : "—"}</option>`).join("")}</select>
        <button class="x" type="button" data-act="rDel" data-i="${x.i}" aria-label="Remove ${esc(x.name)}">×</button></li>`;
    }).join("")}</ul>`).join("");
    $("rosterJson").value = JSON.stringify(S.roster, null, 1);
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
    const line = (label, arr) => (arr && arr.length ? `<p><b>${label}:</b> ${esc(arr.join(", "))}</p>` : "");
    $("nodeList").innerHTML = lib.nodes.map((n) => `<div class="nodecard"><div class="row" style="justify-content:space-between"><h3>${esc(n.name)}</h3><span class="badge">${KIND_LABEL[n.kind] || "Node type"}</span></div>
      ${n.desc ? `<p>${esc(n.desc)}</p>` : ""}${n.source ? `<p class="src"><a href="${esc(n.source)}" target="_blank" rel="noopener">Source</a></p>` : ""}
      ${line("Handled by tag", (n.counterTags || []).map((t) => eng.tagName(t).replace(/^AW: /, "#")))}
      ${line("Defender gains", n.grants)}${line("Inflicts", n.inflicts)}${line("Inflicts (passive)", n.inflictsPassive)}${n.punishesBuffs ? "<p><b>Punishes your buffs</b></p>" : ""}${line("Defender immune to", n.immune)}${line("Defender punishes", n.reacts)}${line("Helps", n.wants)}${line("Shuts down", n.punishes)}${line("Boosts defenders with", n.defenderLikes)}${n.contact === "punished" ? "<p><b>Punishes contact:</b> projectile attackers avoid it</p>" : ""}${n.weight && Number(n.weight) !== 1 ? `<p><b>Weight:</b> ×${esc(n.weight)}</p>` : ""}
      <div class="acts"><button class="btn small" type="button" data-act="editNode" data-id="${esc(n.id)}">Edit</button>${(S.customNodes || []).some((c) => c.id === n.id) ? `<button class="btn small" type="button" data-act="delCustom" data-id="${esc(n.id)}">${data.nodes.nodes.some((b) => b.id === n.id) ? "Revert" : "Delete"}</button>` : ""}</div></div>`).join("");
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

  // ---------- shell ----------
  function show(tab) {
    if (!TABS.includes(tab)) tab = "attack";
    for (const t of TABS) $("v-" + t).classList.toggle("on", t === tab);
    for (const a of document.querySelectorAll("nav a")) {
      if (a.dataset.tab === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    }
    ({ attack: renderAttack, defense: renderDefense, lookup: renderLookup, roster: renderRoster, nodes: renderNodes })[tab]();
  }
  const current = () => location.hash.slice(1) || "attack";
  const refresh = () => { save(); show(current()); };

  function copyText(text, msgEl, ta) {
    const done = () => { if (msgEl) msgEl.textContent = "Copied."; };
    try {
      navigator.clipboard.writeText(text).then(done, () => { ta.select(); if (msgEl) msgEl.textContent = "Selected; copy it with your keyboard."; });
    } catch { ta.select(); }
  }

  function bind() {
    window.addEventListener("hashchange", () => show(current()));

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
      if (act === "delGrant") { S.fights[i].grants.splice(Number(t.dataset.k), 1); return refresh(); }
      if (act === "delPathNode") { S.pathNodes.splice(Number(t.dataset.k), 1); return refresh(); }
      if (act === "lock") { const n = t.dataset.n; S.locked = [...new Set([...S.locked, n])].slice(-S.teamSize); S.excluded = S.excluded.filter((x) => x !== n); return refresh(); }
      if (act === "skip") { const n = t.dataset.n; S.excluded = [...new Set([...S.excluded, n])]; S.locked = S.locked.filter((x) => x !== n); return refresh(); }
      if (act === "unlock") { S.locked = S.locked.filter((x) => x !== t.dataset.n); return refresh(); }
      if (act === "unskip") { S.excluded = S.excluded.filter((x) => x !== t.dataset.n); return refresh(); }
      if (act === "skipDef") { S.defExcluded = [...new Set([...S.defExcluded, t.dataset.n])]; return refresh(); }
      if (act === "unskipDef") { S.defExcluded = S.defExcluded.filter((x) => x !== t.dataset.n); return refresh(); }
      if (act === "rDel") { S.roster.splice(i, 1); return refresh(); }
      if (act === "editNode") { fillForm(nodeById(t.dataset.id)); $("nf-name").focus(); return; }
      if (act === "delCustom") { S.customNodes = S.customNodes.filter((c) => c.id !== t.dataset.id); rebuildLibrary(); return refresh(); }
    });

    document.addEventListener("keydown", (ev) => {
      const t = ev.target.closest("[data-team]");
      if (t && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); S.teamSel = Number(t.dataset.team); refresh(); }
    });

    document.addEventListener("change", (ev) => {
      const t = ev.target;
      const act = t.dataset.act;
      const i = Number(t.dataset.i);
      if (act === "defender") {
        const c = champ(t.value);
        S.fights[i].defender = c && t.value.trim() ? c.n : t.value.trim();
        S.sel = i; S.example = false; return refresh();
      }
      if (act === "fightWeight") { S.fights[i].weight = Number(t.value); if (S.fights[i].weight === 1) delete S.fights[i].weight; S.example = false; return refresh(); }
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
      if (t.id === "lookupInput") { S.lookup = t.value.trim(); return refresh(); }
    });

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
      const c = champ($("addName").value);
      if (!c || !$("addName").value.trim()) { $("addMsg").textContent = "No champion with that name."; return; }
      if (rosterEntry(c)) { $("addMsg").textContent = `${c.n} is already in your roster.`; return; }
      S.roster.push({ name: c.n, stars: 7, rank: Number($("addRank").value), asc: Number($("addAsc").value) });
      $("addMsg").textContent = ""; $("addName").value = ""; refresh();
    });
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
      teamSize: 3, atkTactic: "", defTactic: "", all: false, pathNodes: [], synergies: true, locked: [], excluded: [], slots: ["", "", "", "", ""], defExcluded: [], lookup: "Dark Phoenix",
    }, saved || {});
    rebuildLibrary();
    const m = data.db.meta;
    const exported = m.exportedAt ? new Date(m.exportedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
    $("meta").textContent = `mcoc.gg data, ${m.champions} champions through ${m.newest}${exported ? `, pulled ${exported}` : ""}`;
    $("champList").innerHTML = data.db.champions.map((c) => `<option value="${esc(c.n)}"></option>`).join("");
    bind();
    show(current());
  }

  start();
}
