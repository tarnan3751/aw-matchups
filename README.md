# aw-matchups

Alliance War matchup picker for Marvel Contest of Champions, built on champion data from [mcoc.gg](https://mcoc.gg).

**Live:** https://tarnan3751.github.io/aw-matchups/

- **Attack:** enter the defenders and nodes on your path. You get the best team for the whole path and a ranked list of attackers for each fight. Mark fights as boss or mini-boss, add nodes that apply to every fight, and see what each pick doesn't answer.
- **Defense:** assigns your roster to defense nodes.
- **Lookup:** abilities, immunities, counters and who counters a champion.

No dependencies. Requires Node 20+.

```sh
npm run build    # data/champions.json -> web/ and dist/aw-matchups.html
npm test
```

`dist/aw-matchups.html` is a single file that works offline. `web/` is the same page with its data split out, for static hosting.

## CLI

```sh
npm run cli -- attack "Dark Phoenix" --node regen
npm run cli -- path "Hyperion@power-gain" "Dark Phoenix" "Medusa@evade+boss" --team 3 --path-node stun-on-attacker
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
| Defender punishes an effect you use | −6 each |
| Per node: tagged on mcoc.gg (+14), best counter to what it grants (+8 / +12), abilities it calls for (+6 each) | up to +18 per node |
| Node shuts down an ability you have | −6 each |
| Class advantage | ±5 |
| Attacker tactic | +8 |
| R5 / ascension | +6 / +2 per level |

Purify follows mcoc.gg's purify types: a stun-only purify doesn't help with Bleed, a "non-stun" purify or cleanse doesn't help with Stun, and conditional purifies count half. Only debuffs can be purified, so a defender's passives and instant Power Drain, Burn and Steal don't count.

A node counts as one problem: countering both Evade and Miss on an Evade / Miss node is worth the same as countering one, and a node ability the defender already has isn't credited twice.

The path planner caps each fight at 50 and penalizes anything under 25. A mini-boss fight counts 1.5 times and a boss fight twice. It searches every team from the top candidates for each fight, skipping teams that can't beat the ones it already has, so team size 5 on a long path is still fast.

For each fight, the picks list what the attacker doesn't answer:
- the defender's big defensive abilities (Evade, Unstoppable, Regeneration, ...), unless mcoc.gg lists the attacker as a counter for that defender
- each node, answered by its mcoc.gg tag, a counter to what it grants, or an ability it calls for
- each effect a node puts on the attacker, answered by immunity or a purify that clears it

When someone else on the team does answer it, they're named, so you can see when a swap would help.

Defenders score on:
- being on mcoc.gg's war defender list
- how few counters are listed for them
- defensive kit
- what they punish and are immune to
- tactic
- node fit: abilities the node boosts (+5 each), and up to +12 when the node is a separate problem from the defender's usual counters. That's measured by how much the node raises the average of the top 5 attack scores against the defender across every champion. If the defender's best attackers also handle the node, it adds little.

Defense placement maximises the total score across all slots (Hungarian algorithm), so a strong defender isn't spent on one slot when another slot needs them more.

## Data

To refresh, paste `scripts/export-mcoc-gg.js` into the browser console on mcoc.gg, move the download into `raw/`, then run `npm run build:data && npm run build:page`.

| mcoc.gg field | Meaning |
|---|---|
| `ability_type` | `[1 buff/debuff, 2 passive, 0 other]`, `[1 self, 2 opponent]` |
| `immune` | `I1` = Bleed, etc.; suffix `C` conditional, `P` potency, `D` duration |
| `react` | effects the champion punishes |
| `xchampion` / `xability` | defenders and abilities the champion counters |
| `defensive` | on mcoc.gg's war defender list |
| `tags` | `AW` tags used by a node's `counterTags` (`AW1`–`AW5` by default) are node counters; the other `AW` tags are season tactics |

## Nodes and roster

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

Nodes can also be added in the page's Nodes tab. Paste the node's in-game text there and **Fill fields from text** reads it into these fields: it finds mcoc.gg ability and effect names and sorts them by the words around them ("the Defender gains…", "inflicts … on the Attacker", "immune to…", "When the Attacker inflicts…"). Sentences it can't place are listed so you can add them by hand.

`data/roster.json` lists champions with `rank` and `asc`.

Champion data belongs to mcoc.gg.
