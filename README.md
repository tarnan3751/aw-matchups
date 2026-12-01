# aw-matchups

Alliance War matchup picker for Marvel Contest of Champions, built on champion data from [mcoc.gg](https://mcoc.gg).

**Live:** https://tarnan3751.github.io/aw-matchups/

- **Attack:** enter the defenders and nodes on your path. You get the best team for the whole path and a ranked list of attackers for each fight. Mark fights as boss or mini-boss, add nodes that apply to every fight, and see what each pick doesn't answer. Teams count the synergies their members give each other.
- **Defense:** assigns your roster to defense nodes.
- **Lookup:** abilities, immunities, counters and who counters a champion.

No dependencies. Requires Node 20+.

```sh
npm run build    # data/champions.json -> web/ and dist/aw-matchups.html
npm test
```

`dist/aw-matchups.html` is a single file that works offline (no portraits or ability text). `web/` is the same page with its data split out, for static hosting.

**Install it / use it offline.** The hosted page keeps an offline copy of itself, its data and every portrait and icon (about 6 MB) after the first visit, so it works in war with no signal. On Android or desktop Chrome, use "Install app" in the header (or the browser menu); on iPhone, Share → Add to Home Screen. When a new version is deployed it's downloaded in the background and a bar offers to reload; your roster and path are kept. `scripts/build-page.mjs` writes `web/sw.js` with a hash of every file, so each deploy replaces the old copy.

## CLI

```sh
npm run cli -- attack "Dark Phoenix" --node regen --tactic AW19 --def-tactic AW18
npm run cli -- path "Hyperion@power-gain" "Dark Phoenix" "Medusa@evade+boss" --team 3 --path-node stun-on-attacker
npm run cli -- map heroic --team 3
npm run cli -- defense --count 5
npm run cli -- lookup "Hit-Monkey"
```

## Scoring

Weights are in `WEIGHTS` in `src/engine.js`.

| Signal | Points |
|---|---|
| Listed counter on mcoc.gg | +30 |
| Counters a defender ability (Evade, Unstoppable, Auto-Block, ...) | +8 / +12 each, up to +24 |
| Handles what the defender or node puts on you: immune (+4 damage / +3 control each), can purify it (¾ of that), partly immune (½) | up to +14 |
| Defender immune to your damage effects | up to −10 |
| Defender punishes something you do: a specific effect, any debuff, any damaging effect, or an ability like Unblockable | −6 each, up to −12 |
| Per node: tagged on mcoc.gg (+14), best counter to what it grants (+8 / +12), abilities it calls for (+6 each) | up to +18 per node |
| Node shuts down an ability you have | −6 each |
| Node punishes contact (Thorns): share of your basic hits that are projectiles | up to +12, within the node's +18 |
| Class advantage | ±10 (calibrated, see below) |
| Defender's physical / energy resistance against your basic hits (mcoc.gg stats and hit types): reduction R / (\|R\| + 3000), negative resistance is a weakness | up to −6 / +6 (Yellowjacket vs energy hits ≈ −3.8) |
| Attacker tactic (champion has the tag) | +8, plus the tactic's effects |
| Roster strength: the champion's prestige at its rank and ascension (mcoc.gg), against a typical 7★ R4 | R4 A2 ≈ +4, R5 ≈ +5, R5 A2 ≈ +10, 6★-only ≈ −12 |

**Calibration.** `node scripts/calibrate.mjs` checks how well the scoring finds mcoc.gg's listed counters when the +30 listed-counter bonus is switched off. For each of the 71 defenders with at least two listed counters, every champion is scored against them, and the benchmark reports the AUC (the chance a listed counter outranks a random other champion) and how many listed counters land in the top 10. Raising class advantage from ±5 to ±10 took it from 0.84 to 0.87 and from 28% to 31%; no other single weight moved it much, so the rest stayed as they were. Resistances nudge it down slightly (0.873 to 0.872), since mcoc.gg's lists don't weigh them; they're kept small because they're real in the game. `--tune` searches weight multipliers on half the defenders and checks them on the other half. Its result isn't applied: mcoc.gg's lists lean on class and on the same ability data the scoring uses, so chasing the number would copy the list's habits rather than the game. A test keeps the benchmark from slipping below 0.86 / 29%.

Immunity and purify follow mcoc.gg's own immunity rules (the ones its immunity filter uses), exported with the data. For each effect they say which codes count as full immunity, partial (conditional, potency or duration), or a purify that clears it. So conditional Debuff immunity and Tranquilize count as partial immunity to Bleed, a non-DOT or non-stun purify doesn't clear a Stun, and a Bleed-only purify only clears Bleed. Conditional purifies count half. Only debuffs can be purified, so a defender's passives don't count, and mcoc.gg lists no purify for Power Drain, Burn or Steal.

A node counts as one problem: countering both Evade and Miss on an Evade / Miss node is worth the same as countering one, and a node ability the defender already has isn't credited twice.

The path planner counts each fight's score in full up to 40, and on a log curve above that: `40 + 10 × ln(1 + (score − 40) / 10)`. So 50 counts as 46.9, 60 as 51, 80 as 56.1 and 100 as 57.9. A safer answer still beats one that's barely good enough, but one huge fight can't make up for a weak one. Anything under 25 is penalised by the shortfall again. The weights are `fightKnee`, `fightCurve` and `fightFloor`. A mini-boss fight counts 1.5 times and a boss fight twice. It searches every team from the top candidates for each fight, skipping teams that can't beat the ones it already has, so team size 5 on a long path is still fast.

For each fight, the picks list what the attacker doesn't answer:
- the defender's big defensive abilities (Evade, Unstoppable, Regeneration, ...), unless mcoc.gg lists the attacker as a counter for that defender
- each node, answered by its mcoc.gg tag, a counter to what it grants, or an ability it calls for
- each effect a node puts on the attacker, answered by immunity or a purify that clears it

When someone else on the team does answer it, they're named, so you can see when a swap would help.

Synergies count when they change a matchup: the abilities, immunities and counters mcoc.gg tags a synergy as giving (434 synergies). Others, like +155 Critical Rating, don't. A champion gets a synergy when they own it on mcoc.gg and one of its listed partners is on the team, or when they're a listed partner and the owner is on the team.
- **Best teams:** each team is scored with the synergies its members switch on for each other. The planner's bound assumes each champion has every synergy the roster could give them, so the search stays exact. Each team lists its synergies, and a pick shows how much they added.
- **Per-fight ranking:** it doesn't know the team, so it counts synergies from your "Always bring" picks and suggests others your roster could unlock ("With Photon: +12").
- **Turning them off:** untick "Count synergies" on the page, or pass `--no-synergies` in the CLI.

Defenders score on:
- being on mcoc.gg's war defender list
- how few counters are listed for them
- defensive kit
- what they punish and are immune to
- tactic
- node fit: abilities the node boosts (+5 each), and up to +12 when the node is a separate problem from the defender's usual counters. That's measured by how much the node raises the average of the top 5 attack scores against the defender across every champion. If the defender's best attackers also handle the node, it adds little.

Defense placement maximises the total score across all slots (Hungarian algorithm), so a strong defender isn't spent on one slot when another slot needs them more.

## Data

**Automatic refresh.** `.github/workflows/refresh.yml` runs every Wednesday (and on demand from the Actions tab). It:
1. exports mcoc.gg's data with a headless browser (`scripts/export-mcoc-gg.mjs`);
2. downloads portraits and icons for new champions, and everyone's ability text again when mcoc.gg's site version changes;
3. downloads Kabam's newest Alliance War season post (or the current one again, for newer wiki node text);
4. rebuilds, and commits only when something besides a timestamp changed (`scripts/data-changed.mjs`) and the tests pass;
5. redeploys the page.

Champion data and the season map are committed separately, so a new season whose post doesn't parse (the tests fail) doesn't hold back new champions. A failed run means the new post needs a look.

**By hand:** paste `scripts/export-mcoc-gg.js` into the browser console on mcoc.gg and move the download into `raw/`, or run `node scripts/export-mcoc-gg.mjs` with Playwright installed. Then run `npm run build:data && npm run build:page`.

| mcoc.gg field | Meaning |
|---|---|
| `ability_type` | `[1 buff/debuff, 2 passive, 3 both, 0 other]`, `[1 self, 2 opponent]` |
| `immune` | `I1` = Bleed, etc.; suffix `C` conditional, `P` potency, `D` duration, `CP` conditional potency. `P1`–`P9` and `C1`–`C2` are purify and cleanse types (with notes like "non-stun"), `T1` is Tranquilize |
| `react` | what the champion punishes: an effect (`I1` Bleed), any debuff (`I45C`), damaging effects (`I39P`), or an ability through the `R` "reaction" codes (`I64R` Unblockable) |
| `hits` | per basic attack, Contact or Projectile × Physical or Energy; kept as counts. mcoc.gg has none for special attacks |
| `xchampion` / `xability` | defenders and abilities the champion counters |
| `synergy` / `synergy_map` | each synergy the champion owns, with its group of possible partners |
| `synergy_ability` / `synergy_immune` / `synergy_xability` | abilities, immunities and counters a synergy gives the champion, with the synergy id. Kept as `sa` / `si` / `sx` and `synergies` |
| `defensive` | on mcoc.gg's war defender list |
| immunity filter (site code) | which immunity codes count as full, partial or purify coverage of each effect; saved as `immunity_rules_js` by the export script and parsed into `immunityRules` |
| `tags` | `AW` tags used by a node's `counterTags` (`AW1`–`AW5` by default) are node counters; the other `AW` tags are season tactics |
| content sections | each season tactic's side (attack or defense) and effect text, e.g. "Defense: Wrath"; matched to the `AW` tags and kept as `tactics` |

Not used, on purpose:
- Synergies with no ability, immunity or counter tagged on mcoc.gg (792 of its 1,226), including flat stat bonuses: there's nothing for the scoring to use.
- Stats, PI, relics, runes, rarity and raid roles: these don't affect matchups here.
- `ability_map` and the other `*_map` fields: they point into each champion's ability text, which isn't part of the export.
- `xnode`: mcoc.gg doesn't use it itself, and doesn't say what its values mean.

## Season map

`data/season.json` is the current Alliance War season, built from Kabam's season post. For Season 71 that's the [Alliance War Season 71](https://playcontestofchampions.com/news/alliance-war-season-71/) post.
- **Maps:** for each tier (Easy/Normal, Intermediate, Heroic, Challenger), every node's boosts, node effects and the defenders that can be there. Heroic and Challenger have 20 player-placed slots.
- **Bans:** banned champions per tier. These are left out of picks.
- **Tactics:** the season's tactics.

On the Attack tab, pick the war tier and type each fight's node number. The fight fills in its nodes, a mini-boss or boss weight, and the possible defenders to tap.

Node effects come from three places:
- **Hand-checked war nodes** from `data/nodes.json` where one matches.
- **The [MCOC wiki](https://marvel-contestofchampions.fandom.com/wiki/Node)'s description,** read by a strict reader that only scores unambiguous phrasings, marked as read automatically.
- **Nothing,** for newer nodes the wiki doesn't describe yet. Edit those in the Nodes tab to paste the in-game text.

Kabam's post has a few quirks, handled and noted in the file: the Easy/Normal list isn't labelled, two of its nodes are numbered out of path order, and the Heroic list is missing its "Node 1" heading.

**Map tab.** A battlegroup is up to 10 players on one map of 50 nodes. Kabam's post lists the nodes path by path, so the paths are read from that order: Easy/Normal has 6 paths of 6 nodes (1, 7, 13, 19, 25, 31, then 2, 8, ...); Intermediate, Heroic and Challenger have 9 paths of 4 (1, 10, 19, 28, then 2, 11, ...). Then come the three mini-boss islands (37–45), the two final boss sides (46–49) and the boss (50). The Map tab helps you pick which path to ask your battlegroup for:
- **Paths:** each is planned like the Attack tab, with your best team, against the hardest defender each node can have for your roster (the one your best answer scores lowest against). They're ranked by average fight score, since some paths have player-placed nodes, which depend on your opponent and aren't scored. "Plan this path" loads it on the Attack tab, where you tap the defender you actually face.
- **Mini-bosses and boss:** your best pick for each defender each node can have, or for player-placed nodes, the best answers to the node's effects. "Add to my path" adds one to your Attack path.

To update for a new season:

```sh
python3 scripts/fetch-season.py --latest     # or a slug, e.g. alliance-war-season-72
node scripts/build-season.mjs                # the newest raw/kabam-aw-season-N.json
```

The weekly refresh does this on its own.

## Roster, ability text and sharing

- **Roster:** a portrait grid with search, class filters and sorting.
  - **Adding:** tick champions in "Add champions" and add them all at one rank and ascension.
  - **Strength:** each champion counts by its prestige at that rank and ascension.
  - **Awakened:** untick it for a champion you haven't awakened, and the effects only their Signature Ability gives (marked "sig" in Lookup) stop counting.
- **Lookup:** tap any effect to see the paragraph of the champion's kit that grants it, or open the full ability text. The text comes from each champion's mcoc.gg page (`scripts/fetch-abilities.py`, then `npm run build:data`). Only the hosted page has it; the single offline file leaves it out.
- **Sharing:**
  - "Share path link" copies a link that opens your path: defenders, nodes, node numbers, war tier, tactics and team size, but not your roster.
  - "Copy plan" copies the selected team's fight-by-fight picks as text for alliance chat.
- **Page tests:** `test/page.test.js` drives the page in a headless browser when Playwright is installed, and is skipped otherwise.

## Images

Champion portraits, effect icons and class icons are Kabam's art, copied from mcoc.gg into `assets/` and credited on the page. Refresh them after a data export:
- `python3 scripts/fetch-images.py` downloads them politely and shrinks portraits to 128px. It needs Pillow.
- `node scripts/shrink-icons.mjs` turns the few very large traced SVG icons into small PNGs. It needs Playwright.

The hosted page uses them. The single offline file leaves them out and shows class colours instead.

## Season tactics

The Attack and Defense tabs take the season's tactics. Their sides and text come from mcoc.gg; what the scoring takes from each is in `tactics` in `data/nodes.json`, with a note on why.
- **Defense tactic:** scored as a node on every defender with its tag. For example, Wrath gives Unstoppable, House of Mirrors Auto-Block and Evade, and Stone Inexorable. It also shows up in "doesn't answer" when the pick has no answer to it.
- **Attack tactic:** adds its effects to attackers with its tag. For example, Forbearance ignores Unstoppable, Clarity shuts off Auto-Block and Evade, and Water strips Inexorable. So a tactic attacker gets credit for answering the matching defense tactic, on top of the flat +8.
- **Left out:** effects mcoc.gg has no ability name for, such as Wrath's Rage, Dinosaur's placebo buffs and Water's Splash. Enfilade and Defilade have no description on mcoc.gg, so they keep only the flat bonus.

The Nodes tab lists every tactic with mcoc.gg's text and what's scored.

## Nodes and roster

The library has:
- **20 war nodes:** Alliance War nodes as Kabam and community sources describe them, each linked to its source. Values vary by tier and season, so check them against the game.
  - Hazard Shift, in all 8 pairings
  - Blood in the Water, Schadenfreude
  - Supercharge, Improved Power Gain, Power Efficiency, Power Snack, Power Thief – Miss
  - Limber, Arrogance, Biohazard, Particle Protector, Power of Will
- **5 AW node tags:** mcoc.gg's own node tags.
- **26 node types for common effects.**

Not included:
- **Power Focus and Enhanced Abilities:** they change how the defender builds power or triggers abilities in general, which doesn't change who answers them.
- **Power Thief – Power Efficiency:** I couldn't find its effect described.

Add other nodes in the Nodes tab by pasting their in-game text.

`data/nodes.json` defines nodes by mcoc.gg ability name. Fields:
- `grants`: abilities the defender gains
- `inflicts`: effects put on the attacker
- `immune`: effects the defender is immune to (ability or immunity names, e.g. `Bleed`, `Debuffs`)
- `reacts`: effects the defender punishes the attacker for inflicting
- `wants`: attacker abilities that help
- `punishes`: attacker abilities that get shut down
- `defenderLikes`: defender abilities the node boosts
- `counterTags`: mcoc.gg tag ids
- `weight`: how much answering the node matters, 0.25–3 (default 1)
- `contact`: `"punished"` when making contact hurts the attacker (Thorns and similar); projectile hits avoid it
- `inflictsPassive`: passive effects put on the attacker, like Arrogance's Falter. Immunity helps; purify doesn't.
- `punishesBuffs`: the node punishes the attacker's own buffs (Power Snack): −2 per buff, up to −8
- `source`: where the node's effect is described

Nodes can also be added in the page's Nodes tab. Paste the node's in-game text there and **Fill fields from text** reads it into these fields: it finds mcoc.gg ability and effect names and sorts them by the words around them ("the Defender gains…", "inflicts … on the Attacker", "immune to…", "When the Attacker inflicts…"). Sentences it can't place are listed so you can add them by hand.

`data/roster.json` lists champions with `rank` and `asc`.

Champion data belongs to mcoc.gg.
