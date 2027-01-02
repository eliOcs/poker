# Poker bot trainer (`bot-trainer`)

Trains the bot that [Pluton Poker](../src/backend/deepcfr/README.md) serves.
The aim is equilibrium play that is strong enough to learn from. Exploiting
particular opponents is out of scope.

The bot has two trained parts:

- **A blueprint policy** for 2–9 players and 2–200 BB, in cash games and
  tournaments. It answers every decision that live search does not cover.
- **Value networks** for heads-up search. The Node engine solves the current
  street and asks a network what each hand is worth when the street ends.

Production serves the `34682067` RNaD transformer blueprint with the ReBeL v4
value networks.

For the next experiments, start with the [research roadmap](#research-roadmap).

## Quick start

Requires Python 3.12 via `uv`, `g++` for the native C++17/OpenMP traversal
(`--no-native` opts out), `terraform`, and an NVIDIA GPU for training.

```bash
cd bot-trainer
uv sync --extra dev

bash scripts/validate.sh   # all checks; `npm run validate:bot` adds duplication
bash scripts/fix.sh        # autofix lint and formatting

# Check that the algorithms reach exact Nash on Leduc Hold'em
.venv/bin/deepcfr leduc-verify --device cuda
.venv/bin/deepcfr rnad-verify --device cuda
```

`.venv/bin/deepcfr <command> --help` documents each command. For runs that do
not fit the local GPU, see [terraform/README.md](terraform/README.md).

## Training the blueprint

Each stage starts from the one before:

1. **`train`** learns from scratch with
   [Deep CFR](https://arxiv.org/abs/1811.00164).
2. **`equilibrium`** makes it harder to exploit. Each round trains a fresh
   challenger against the current policy, adds it to a league, then trains the
   policy against a mix of itself and the whole league. Heads-up, 3–5-handed and
   6-max have separate leagues.
3. **`rnad-distill`** copies the result into a transformer that reads the action
   sequence, from hands that include odd opponents.
4. **`rnad-train`** refines the transformer by regularized self-play
   ([RNaD](https://arxiv.org/abs/2206.15378)), into a specialist for each kind of
   table.
5. **`rnad-distill`** again, with a `--specialist` for each of those, copies them
   into the one network that plays every table.
6. **`rnad-export`** writes the `.rnad` file that Node serves. `export` does the
   same for a Deep CFR checkpoint, as `.dcp`.
7. **`rnad-distill --only preflop`** and **`--only two-left`** copy the new
   network once more, into two small enough to tell the live search how it plays
   every hand: before the flop, and on the flop and turn between two players.
   Export them over `preflop-range-net.rnad` and `postflop-play-net.rnad` in
   `src/backend/deepcfr` and commit them: the search plans with the wrong hands
   while they describe an older blueprint. `npm run upload:blueprint` refuses a
   model that either copy does not match.

The current preflop copy is 5% of the size of `34682067` and took 40 minutes
on a desktop GPU. On random hands from 3 to 9 players, its flop ranges overlap
96% with those of the full network:

```bash
.venv/bin/deepcfr rnad-distill --only preflop --device cuda \
  --specialist $NET 2-4 3-200 0 --specialist $NET 5-9 5-200 0 \
  --specialist $NET 3-4 5-50 1 --specialist $NET 2-4 2-120 1 \
  --specialist $NET 5-9 2-200 1 --odd-seat-share 0.5 \
  --d-model 64 --nhead 4 --num-layers 2 --lr 3e-3 --min-lr 3e-5 \
  --rounds 1200 --hands-per-round 6000 --steps-per-round 12 \
  --micro-batch-size 4096 --out-dir runs/preflop_copy
```

The flop and turn copy has only one layer, because the search asks it about more
than a thousand hands at a time. It took 12 minutes:

```bash
.venv/bin/deepcfr rnad-distill --only two-left --device cuda \
  --specialist $NET 5-9 50-200 0 --specialist $NET 3-6 50-150 0 \
  --specialist $NET 2-4 5-200 0 --specialist $NET 2-9 5-120 1 \
  --odd-seat-share 0.5 --d-model 128 --nhead 4 --num-layers 1 \
  --lr 3e-3 --min-lr 3e-5 --rounds 1000 --hands-per-round 6000 \
  --steps-per-round 8 --micro-batch-size 4096 --out-dir runs/two_left_copy
```

Checkpoints from an older feature layout are rejected at load time;
`expand-checkpoint` converts them. Keep the exact export of a good run, because
CUDA runs can differ even with the same seed. See
[infrastructure](../doc/infrastructure.md) for uploading and deploying a model.

How the blueprint got here (ranges are 95% intervals):

| Export     | What changed                        | Main evidence                                                            |
| ---------- | ----------------------------------- | ------------------------------------------------------------------------ |
| `7e365461` | Self-play and loose-call refinement | +3.69 BB/100 over Deep CFR v7 (+0.40 to +6.98)                           |
| `e9c3d129` | 8 `equilibrium` rounds              | A fresh 6-max attacker wins 10.70 BB/100 instead of 29.02                |
| `f21d7809` | Separate heads-up league            | A fresh heads-up attacker wins 18.04 BB/100 instead of 572.02            |
| `1ada003d` | Separate 3–5-handed league          | A fresh 3–5-handed attacker wins 55–72% less                             |
| `23b5c715` | Stacks from 5 BB                    | A fresh heads-up attacker at 5–20 BB wins 66% less                       |
| `1fda7e71` | NeuRD updates for 3–6 players       | Fresh attackers win 27–44% less with 2–5 players, slightly more in 6-max |
| `a4e88a42` | Bet-size jitter, NeuRD heads-up     | +2.98 ± 2.35 BB/100 over `1fda7e71` in 6-max                             |
| `0b8d6816` | RNaD transformer                    | +12.65 ± 10.7 BB/100 over `a4e88a42` heads-up; 6-max −5.01 ± 8.5         |
| `34682067` | One copy of four RNaD specialists   | +4.4 ± 2.9 BB/100 over `0b8d6816` at 6-max, +6.3 ± 2.7 at 3-max          |

## Training the value networks

`deepcfr.pbs` follows [ReBeL](https://arxiv.org/abs/2007.13544). A public belief
state is the board, the stacks and both players' ranges. Each network maps one
to a value for every hand.

`rebel-train` plays the search against itself, solves the states it reaches and
retrains the networks. `generate-*-pbs` and `train-*-cfv` run single steps. Two
rules matter:

- **Train from the river up.** Turn labels come from exact river solves, but flop
  labels depend on the turn network and preflop labels on the flop network. When
  a network improves, labels made with the old one are out of date.
  `rebel-train` keeps earlier labels, so start a new network generation with
  freshly labelled data.
- **`--emb-dim` picks the design.** The default, 0, values hands by strength
  cluster. Above 0 adds a per-hand term with card-removal features. Node reads
  both.

## Solving spots for study

`solve-turn` and `solve-flop` answer a question about one heads-up spot: which
hands bet, call or fold, and how far the answer is from perfect. `--after` moves
to a later decision:

```bash
.venv/bin/deepcfr solve-turn --board Qd8s2dQc --pot 10 --stack 40 \
  --oop "22+, A2s+, KTs+, ATo+" --ip "TT+:0.8, A9s+, KQ" --after check bet50
.venv/bin/deepcfr solve-flop --board Qd8s2d --pot 5.5 --stack 97.5 \
  --oop "22+, A2s+, KTs+, ATo+" --ip "TT+:0.8, A9s+, KQ" --after check
```

Both solve the spot together with every card still to come. They use no network:
each later turn and river keeps its own strategy and improves it on every
iteration. They are far too slow for live play, but their answers can be trusted
as far as the reported exploitability, which counts mistakes on every street.
`turn-river-verify` reports that figure for random turns.

That figure only covers opponents who use the bet sizes in the solve. A flop has
49 turns with 48 rivers each, so by default `solve-flop` offers one bet size and
all-in. A single-raised 100 BB pot between wide ranges then takes 5 GB of GPU
memory and two and a half minutes on an RTX 3060 Ti, and ends about 0.6% of the
pot from perfect. More sizes cost far more: half-pot and pot bets with pot-sized
raises need 11 GB at a stack-to-pot ratio of 5 and 36 GB at 20. Passing `--fast`
replaces full 1,081-combo river trees with exact 48-river checkdowns plus
32-bucket river betting premiums (`solve-flop --fast` solves a 100 BB wide-range
flop in ~10 seconds and 1.4 GB VRAM, about 1% of the pot from exact 3-street
equilibrium). The exploitability that `--fast` reports counts only its own river
buckets, so it cannot tell whether a change to the solver helps: new buckets once
cut it from 6.2% to 0.9% on a flop, but gained nothing on turns scored with exact
rivers.

## What we have learned

### Search and value networks

Turn play was tested on 40 held-out turn spots, using the trainer's search with
half-pot, pot and all-in bets. The figure is what a perfect opponent could win
over both streets, with its 95% interval. Networks play solved rivers after their
turn, and the joint solves play their own:

| Turn play                                           | Loss (% of pot) | GPU time |
| --------------------------------------------------- | --------------: | -------: |
| Search with the v4 network (live)                   |     4.46 ± 0.61 |        – |
| Search with a per-hand network                      |     4.40 ± 0.70 |    0.3 s |
| Same, trained with more weight on rarely held hands |     3.95 ± 0.58 |    0.3 s |
| Turn and river solved together, 64 iterations       |     5.11 ± 1.26 |    1.6 s |
| Turn and river solved together, 250 iterations      | **0.64 ± 0.21** |      6 s |

- **Network accuracy is not strength.** The per-hand turn network has half the
  error of v4 (3.0% of the pot against 6.0%), yet its play is as easy to exploit.
  Per-hand turn and flop networks together tied v4 over 3,006 mirrored pairs
  (−1.3 ± 30.5 BB/100).
- **The search method is the main limit.** Solving turn and river together fixes
  what better networks did not, given enough iterations: 64 are too few, above
  all with deep stacks. On 12 of these spots v4 lost 4.2% of the pot. Freshly
  solved rivers in place of the network cut that to 2.9%, and the joint solve to
  0.5%. The likely reason is that the search values each river afresh on every
  iteration, so its values jump around, while a joint solve keeps improving one
  river strategy.
- **More iterations do not fix the search.** Going from 80 to 320 made play more
  exploitable (+0.71 ± 0.65).
- **Weight rarely held hands in training.** They barely count in the usual error
  measure, but a perfect opponent looks for them. Giving all hands half of the
  loss weight cut their error from 4.2% to 3.6% on the turn and from 2.5% to 2.2%
  on the flop, with overall error unchanged. Turn play became slightly harder to
  exploit (by 0.45 ± 0.38 on the same spots).
- **More data helps more than a bigger network.** Error fell from 3.5% to 2.7%
  between 1,500 and 6,200 samples. Going from 128 to 192 hidden units changed
  nothing on the turn, and little on the flop.
- **The joint solve is too slow for live play.** We estimate 25 seconds of CPU
  time per decision in Node. It can check play and label training data.
- **The flop loses the most.** With solved turns and rivers after it, v4's flop
  play lost 4.8% of the pot on 10 held-out flops with one bet size, and flop play
  from the joint solve 0.4% when scored the same way (4.4 ± 1.3 better, and
  better on every flop). With half-pot and pot bets and pot-sized raises, on 5 of
  those flops, v4 lost 7.1% and the joint solve 1.0%.
- **Fast solves beat the live flop search too.** On 40 held-out flops, with hands
  that the blueprint brings there and random bet sizes, 240 steps of the `--fast`
  solver (about 13 seconds) lost 3.3 ± 0.6% of the pot less than the live search,
  and less on 39 of the flops. These scores group river hands and read too high, so
  only their differences count. With exact rivers, on four of the flops, the search
  lost 2.3% to 6.2% and the solves 1.2% to 2.2%.
- **Very deep pots gain nothing yet.** On ten flops with 40 to 76 pots behind, the
  live search and solves of 120 steps scored alike.
- **The live turn search needs iterations more than rivers.** Its 64 iterations
  lose 3.4 ± 1.0% of the pot on 24 held-out turns, 32 lose 5.4%, 128 lose 2.3%
  and 256 lose 2.1%. Sampling four rivers per iteration instead of six takes 30%
  less time and loses no more (-0.1 ± 0.5). Other regret discounts, averaging
  weights and predictive updates change nothing we can measure. Updating both
  players in one pass makes an iteration a third faster, but needs about half as
  many iterations again, so it plays no better for the same time.
- **Charging for bets does not fix betting too often.** Trained challengers beat
  the live engine mostly by checking and calling. So every bet and raise in the
  flop and turn searches had to win 2%, 4% or 8% of the pot more than the other
  actions. At 4% the search bet an unbet flop 49% of the time instead of 66%, and
  fresh challengers won 15 BB/100 from a copy of it instead of 20. But a perfect
  opponent won as much or more (+0.18 ± 0.14% of the pot on 72 turns,
  +0.45 ± 0.57 on 24 flops), and a first match won by 5.2 ± 4.4 BB/100 did not
  repeat on 6,000 new deals (-1.2 ± 3.4). 8% made the turn clearly worse, and 2%
  won no match. One known weakness closes and others open, so look for better
  values or more iterations, not for a push towards checking.

### Copying solved play

A joint solve is too slow to run during a hand, so we trained networks to give
its strategy in one pass. Losses are in % of the pot, to a perfect opponent, on
spots no training step saw, with one bet size plus all-in on the flop:

| Test      | Search with v4 | Copying network | Network better by |
| --------- | -------------: | --------------: | ----------------: |
| 120 turns |           4.75 |        **3.29** |       1.45 ± 0.38 |
| 20 flops  |           4.87 |        **3.31** |       1.56 ± 1.09 |

- **Copying beats searching with value networks**, but is still far from the
  solves it copies. On the turn the gain comes from deep stacks: 2.9% of the pot
  from 15 pots behind upwards, and only 0.4% below.
- **Cheap labels replace some solved flops.** First copying v4's own fast search
  on 9,591 flops takes under two minutes of labelling. On 15 validation flops,
  where v4 lost 6.2%:

  | Solved flops | Copying only them | After copying the search |
  | -----------: | ----------------: | -----------------------: |
  |            0 |                 – |                      5.9 |
  |          135 |               5.8 |                      4.5 |
  |          270 |               4.6 |                      4.5 |

- **More solved flops may not help.** Both columns stop near 4.5%, where the
  solves score 1.5%, and doubling the flops in the second one gained 0.0 ± 0.6.
  The networks fit their training flops far better than new ones, so the next
  idea is to let a search start from their play and correct it for the flop at
  hand.
- **Ten flops are too few to compare networks.** The network without the first
  stage tied v4 on 10 test flops (-0.2 ± 2.2), yet beat it by 1.6 ± 0.9 on the
  15 validation flops.
- **Choose networks by their loss to a perfect opponent**, on validation spots.
  The loss estimated in training is too low, because its opponent does not adapt,
  and it promised gains from the first stage and from more flops that were not
  there.
- **Copying flops needs many different flops.** A network copied from 800 solved
  flops is close to the solves on flops it trained on (9.3% against 8.7%, live
  search 11.9%), but not on 40 new ones: 8.1% against 4.3%, live search 7.6%. More
  than one point of that average comes from a single flop, a paired board in a
  re-raised pot, where it overbets and loses 52%. Few training flops were like it,
  so rare pots need extra examples. Training on past the best validation score
  costs almost two points.
- **Regret against an adapting opponent helps a flop, not yet a network.** Moving
  one flop's play in small steps by its regret against an opponent who learns to
  exploit it cut the loss from 12.5% to 8.9% (the solve loses 8.2%). Large steps
  make it far worse. Four rounds of this on 100 flops did not carry over to new
  flops: +0.03 ± 0.25 against a network with the same extra training and no regret.
- **Keep a small chance of every action when scoring play.** The later streets are
  solved for the hands that reach them. After a bet that is almost never made those
  are a few odd hands, and one good solve seemed to lose 21% of the pot instead of
  9%. Mixing in 1% of every action corrects it.
- **Look at the hands before solving.** One night of solves was lost because every
  hand was equally likely in both ranges. `NLHEState.clone` shares the hole cards
  with the original, so trying another hand on a clone changes them all. After a
  raise and a call, aces and seven-deuce must not be equally likely.
- **Not ready for live play.** These networks know fewer bet sizes than the live
  bot uses, and do not run in Node.

The flop figures, the copying networks and the live turn scores come from
prototypes that no command repeats yet.

### Blueprint

- **Beating the previous version proves little.** A policy trained against one
  attacker beat it, then lost 49 BB/100 to a fresh one. A growing league fixed
  that.
- **Copying a policy only on hands it plays loses its defenses.** `rnad-distill`
  used to watch the blueprint play only itself, so the copy never saw how it
  answers wild opponents. At 6-max 100 BB, a live attacker wins 40 ± 4 BB/100
  from such a copy, and still 13 ± 2 from `0b8d6816`, which refined one by
  self-play. A copy trained with `--odd-seat-share`, where a seat or two plays a
  distorted style, loses as little as `a4e88a42` itself: neither attack on them
  won anything.
- **Self-play learns to exploit whoever it plays.** Odd seats in self-play, and
  frozen attackers in a quarter of the hands, were meant to toughen the network.
  After 1,000 more rounds with them, an attacker won 41 ± 3 BB/100 from it at
  full ring instead of 17 ± 3. Opponents in self-play therefore always play the
  policy being trained, and only `rnad-distill` has `--odd-seat-share`.
- **Explore with one seat at a time.** V-trace corrects for a seat's own random
  moves, not for those of its opponents. When every seat explored in 4% of its
  decisions, random re-raises from the players behind made opening look bad:
  under the gun, raising the hands that the network folded gained 32 ± 4 BB/100
  over folding them, but nothing against opponents who explored too. Attackers
  won 13 ± 1 and 18 ± 1 BB/100 from two such networks at 6-max 20 BB tournament
  tables, one of them by raising 96% of its hands. Now only one
  seat explores, and nobody else learns from those hands.
- **Weigh a hand by its stacks.** One explorer alone was not enough: over stacks
  of 2 to 200 BB, rare big pots drowned out the small edges of short stacks, and
  an attacker won 57 ± 3 BB/100 at 6-max 100 BB and 74 ± 3 at full ring. Dividing
  each hand's rewards by the square root of its depth, at a third of the learning
  rate, and starting again from the network before that run, gave one that three
  attackers each could not beat at either table.
- **Attack every table size and depth.** That same network loses 49 ± 7 BB/100
  three-handed and 58 ± 8 four-handed. Training it further on tournaments of 5 to
  60 BB made it hold there, but cost it 95 ± 7 at the 6-max cash tables.
- **Train a specialist per kind of table.** Every attempt at one network for all
  games lost at one table what it gained at another. Four networks, for cash and
  tournaments with up to four players and with more, beat `0b8d6816` in all ten
  formats tried, by 1 to 9 BB/100. Live attackers win at most about 7 BB/100
  from them up to 100 BB deep, except 12 ± 5 and 2 ± 3 in two attacks on
  three-handed tournaments of 50 to 100 BB. At 200 BB, cash games lose 6 to 10
  with 3, 4 or 9 players and nothing with 6.
- **Then copy the specialists into one network.** Each teaches at its own tables,
  so they do not pull against each other. A network the size of one specialist
  differs from them in 2 to 3% of its play, breaks even with them in all eleven
  formats tried, and lost to attackers only where they do: 8 ± 4 three-handed at
  200 BB. Four times the weights copied no better.
- **Do not refine the copy on every table.** 700 rounds of self-play won 3 BB/100
  from the specialists, but attackers then won 15 to 20 at 6-max cash, and 61 ± 5
  at full ring from the network with four times the weights.
- **Stop when it holds.** 500 to 600 more rounds on their weakest tables made two
  specialists worse: 71 ± 6 at 6-max cash, and 19 ± 5 instead of 2 to 7
  four-handed. Attack every saved network and keep the best, not the last.
- **Copy or self-play a table size, never both.** They pull towards different
  policies, and the network ends up with neither. When four-handed tables had
  both, an attacker won 127 ± 9 BB/100 from the network, against 18 ± 3 when they
  were only copied (counting spots that the live engine searches).
- **Attack only what the bot plays.** Before `rnad-attack --live`, the attacks
  also beat the blueprint heads-up after the flop, where the live engine searches
  instead. They won 164 ± 10 BB/100 from `0b8d6816`, twelve times what it loses
  live, and ranked networks wrongly.
- **One failed attack proves nothing.** An attacker won nothing from `a4e88a42`
  (-0.6 ± 2.6) in all its decisions, but one trained against another network
  later won 82 ± 16 from it.
- **Bigger is not better.** Wider networks, larger buffers and more iterations of
  plain Deep CFR tied with the smaller model and kept folding the big blind too
  often. RNaD at 2,000 rounds did not improve on 1,000. Progress came from better
  algorithms.

## Measuring strength

Use the first of these that can answer the question:

1. **Exact exploitability** of a spot or street. Score the opponent's best
   response with exact values, never with the network under test.
   `turn-play-verify` compares value networks and the live turn search this way on
   the same turns, dealt from a flop dataset they were not trained on.
   `turn-river-verify` does it for the joint solver. Nothing does it for flop or
   preflop play yet: `turn-verify`,
   `flop-verify`, `preflop-verify` and the preflop figure from `rebel-train` use
   the network itself, so they show that a solve converged, not that play is
   sound.
2. **Fresh attackers** for whole-game play. Train one per target with equal
   budgets and new seeds, then compare winnings. `rnad-attack` does it for both
   kinds of blueprint. With `--live` the attacker can change only decisions
   that the live engine leaves to the blueprint. Both sides still use the
   target blueprint where Node would search, so this cannot test search or a
   heads-up cash match. `refine --mode attack` with
   `eval-offtree` attacks Deep CFR blueprints. The older `response` mode lets the
   target choose the attacker's later actions, so it misses weaknesses across
   streets.
3. **Mirrored matches** to catch large regressions. 3,000 heads-up pairs at
   100 BB still leave about ±30 BB/100. In tournaments, compare with what a
   network scores against itself, not with zero: chips risked at one table are
   worth money to the others. A specialist loses 2.6 ± 0.6 to itself with three or
   four players at 5 to 50 BB.
4. **Slumbot** as an outside sanity check. The engine scored +7.9 ± 23.4 bb/100
   over 16,000 hands, adjusted for luck: about even, not a proven win.
5. **Pluribus** for six players at 100 BB, the only outside check with more than
   two. `npm run benchmark:pluribus` replays its 10,000 published hands and
   compares its decisions with what the live engine would do. It gives no win
   rate, and a difference is not always a mistake: look for spots where the
   frequencies are far apart, then measure what they cost.

Hold out seeds and spots that no training step has seen. None of these prove
that play is an equilibrium.

## Research roadmap

The goal is to beat expert players across 2–9 seats, 2–200 BB, cash games,
Sit & Go and multi-table tournaments. Keep one universal blueprint and a
CPU-only Node engine that shares the [production machine](../doc/infrastructure.md)
with the game server. Spend GPU time offline where one solve can teach many
future decisions. The [bot table](../src/backend/bot-table.js) currently starts
six players at 100 BB. Test the other formats through the engine protocol.

### How to take one task

Start with **2b**. **1e** waits for an ARM64 test machine. Each bold ID below is a
separate task. For the first GPU experiment, take **2b → 2c → 2d**. Use **3** to
decide whether the learned strategy belongs in Node. Treat all budgets and
thresholds below as proposed starting points. Record any changes before
looking at test results.

> Implement only task 1c in the bot-trainer research roadmap. Read its linked
> code and tests first. Keep current serving behavior and model files unchanged.
> Add the smallest repeatable experiment and a deterministic test. Run the
> test and a small example. Report the exact commands, result, limitations and
> next task. If the example needs an unavailable model or GPU, name it and
> report what the CPU fixture established.

Replace `1c` with the chosen ID. Split a task again if it needs several
changes of behavior. The commands below run from `bot-trainer/` unless stated
otherwise. The [Node engine](../src/backend/deepcfr/README.md)
has its own [tests](../test/backend/deepcfr/). New experiments below still
need implementing. Check existing commands with `.venv/bin/deepcfr --help`.

### Evidence to keep for every experiment

- Write a short run report under ignored `runs/<experiment>/<run>/`. Include
  the question, baseline, git revision, exact commands, device, model and
  data hashes, seeds, split IDs, elapsed time, peak memory and failed spots.
  Keep per-deal or per-spot scores so comparisons can be recomputed. Add the
  repeatable command and durable findings to this README when established.
  Local prototypes in `runs/` may be missing on another checkout.
- Separate training, validation and final test before generating labels. Keep
  suit-equivalent boards and descendants of the same deal together. Select
  checkpoints on validation. Use fresh test spots after changing a method in
  response to test results. Never silently drop failures or out-of-memory cases.
- Run both policies on the same deals or spots. Report counts, means and
  paired 95% intervals, resampling whole deals, board groups or tournaments.
  For spot loss, report baseline minus candidate in percentage points of the
  pot. For matches, report candidate minus baseline in BB/100 or prize money.
  For attacks, report how much less a challenger wins from the candidate.
  Show results by format and depth. A wide interval crossing zero leaves the
  direction uncertain. Set a maximum acceptable regression before testing
  whether a faster version preserves strength.
- Run the closest tests first, then `npm run validate:bot` from the repository
  root for trainer changes and `npm run validate` for changes spanning Node
  and Python. Keep generated datasets and candidate weights out of production
  paths. A research result and a rollout are separate changes.

### 1. Measure the engine that actually plays

**1a. Replay and time one fixed set of hands.** Done: with `--time <file>`,
[`benchmark-pluribus.js`](../scripts/benchmark-pluribus.js) replays every tenth
hand on one thread, in order across streets, and writes each decision with its
street, source, time and strategy or error to a `.jsonl` file. The engine has
no randomness, so two of these files show both how much faster a candidate is
and which decisions it changed. Run it on an otherwise idle machine, from the
repository root. Set `HANDS` to the Pluribus directory of the
[PHH dataset](https://github.com/uoftcprg/phh-dataset) and `NET` to the local
export named in [deploy.yml](../config/deploy.yml). These example paths refer
to optional local artifacts.

```bash
HANDS=bot-trainer/runs/pluribus/hands
NET=bot-trainer/runs/one_net/rnad-v2-one-net-34682067.rnad
RUN=bot-trainer/runs/engine_replay/baseline && mkdir -p "$RUN"
npm run benchmark:pluribus -- --hands "$HANDS" --blueprint "$NET" --time "$RUN/decisions.jsonl"
```

Baseline on a Ryzen 7600 for 1,000 hands (1,482 decisions, none failed, 273 MB
at the peak). Turn searches take 59% of the time:

| Decisions         | Count | Median | p95      | p99      | Total   |
| ----------------- | ----- | ------ | -------- | -------- | ------- |
| Flop search       | 181   | 195 ms | 255 ms   | 269 ms   | 35.2 s  |
| Turn search       | 131   | 878 ms | 1,144 ms | 1,174 ms | 108.7 s |
| River search      | 104   | 385 ms | 533 ms   | 606 ms   | 38.1 s  |
| All, with preflop | 1,482 | 1.4 ms | 851 ms   | 1,118 ms | 184.6 s |

**1b. Play duplicate deals through Node.** Done: `engine-match` plays two live
engines against each other at tables of two to nine players, for chips or for
prizes. It replays each deal with the challenger in every occupied seat and
stops at the first failed request. All replays of a deal draw the same random
numbers, so an engine scores exactly zero against itself. In tournaments it
scores prizes won over what the baseline wins in the same seat, because chips
lost at one table also help players at the others.

Heads-up for chips, the live engine searches every decision and never asks the
blueprint, so such a match compares engine code, not blueprints. Point
`--baseline-engine` at the `serve.js` of another checkout:

```bash
mkdir /tmp/old-engine
git -C .. archive da0af6dc src package.json | tar -x -C /tmp/old-engine
NET=runs/one_net/rnad-v2-one-net-34682067.rnad
.venv/bin/deepcfr engine-match --challenger "$NET" --baseline "$NET" \
  --baseline-engine /tmp/old-engine/src/backend/deepcfr/serve.js \
  --max-players 2 --min-stack-bb 100 --max-stack-bb 100 \
  --deals 1500 --workers 6 --out runs/engine_match/hands.jsonl
```

This takes 13 minutes on a Ryzen 7600. Compare blueprints with
`--min-players 3` or more, or with `--tournament-share 1`.

The challenger can also be an RNaD `.pt` checkpoint. It then plays alone, without
any search.

**1c. Attack the full policy.** Keep [`rnad-attack --live`](src/deepcfr/rnad/attack.py)
as a cheap screen. Fixed changes to the play of Node are done: `scan-deviations`
lets the live engine play itself, searched streets included. At every decision on
one street it tries one other action, and plays both hands on with the same cards
and luck taken out. A kind of change that wins over many deals is a weakness.
[Tests](tests/test_deviation_scan.py) check that any bet profits against players
who always fold.

```bash
.venv/bin/deepcfr scan-deviations --blueprint "$NET" --street river --deals 9000 \
  --min-players 6 --min-stack-bb 100 --max-stack-bb 100 --out runs/deviations/river.jsonl
```

With six players at 100 BB, no kind of change beat the engine on the flop, turn
or river in two runs of 9,000 deals each. The limits are about 1 to 13 BB/100 per
kind, widest for all-ins. Two kinds stood out, as chance alone would make one or
two of 63 do. Tried on new deals at every decision they fit, neither won: a
half-pot turn bet instead of the engine's own size made +0.4 ± 2.4 BB/100, and
calling instead of raising on the flop lost 3.4 ± 2.7. So confirm a find on new
deals before acting on it. Preflop is too noisy to judge this way; use
`scan-raises` there. The scan changes one action at a time, so it cannot show what
an opponent wins by changing a whole plan.

Whole plans are done too, in three steps. Node is too slow to train against, so
[`engine-copy`](src/deepcfr/engine_copy.py) records it playing itself and teaches a
network to play like it, searches included. `rnad-attack` trains a challenger that
may change any decision, with the copy frozen. `engine-match` then scores the
challenger, a network without search, against Node itself:

```bash
TRAINED=runs/one_net/small_copy/clean.rnad_nlhe.pt  # the trained form of $NET
SIX=(--min-players 6 --max-players 6 --min-stack-bb 100 --max-stack-bb 100)
.venv/bin/deepcfr engine-copy --blueprint "$NET" --start "$TRAINED" "${SIX[@]}" \
  --workers 11 --out-dir runs/challengers/copy
.venv/bin/deepcfr rnad-attack --start runs/challengers/copy/rnad_nlhe.pt \
  --opponent runs/challengers/copy/rnad_nlhe.pt "${SIX[@]}" --rounds 400 --seed 1 \
  --out-dir runs/challengers/seed1
.venv/bin/deepcfr engine-match --challenger runs/challengers/seed1/rnad_nlhe.pt \
  --baseline "$NET" "${SIX[@]}" --deals 1500 --seed 7 --workers 11 \
  --out runs/challengers/seed1.jsonl
```

Odd actions are mixed into the recorded hands, or the copy would never see how Node
answers unusual play. Train at least three challengers with different seeds and
score them on new deals: give `engine-match` another seed than `engine-copy`.
Against players who always fold, a challenger wins the most possible within ten
rounds.

With six players at 100 BB, three challengers won +12.8 ± 12.3, +17.0 ± 10.7 and
+14.2 ± 12.5 BB/100 from Node over 1,500 deals each. The network alone, before any
attack, won +1.1 ± 9.8. Two repeats of 2,200 deals with the three in turns gave
+14.5 ± 11.9 and +5.6 ± 11.5. So whole plans find what single changes did not:

- Most of it comes after the flop with two players left. The challengers check and
  call, because Node bets too often there: first to act on an unbet flop it bets
  58% of the time, the challengers 14%.
- No single street explains it. Changing only the flop, turn or river won little.
- A second round, with the copy also taught from hands against the first
  challengers, found nothing stronger: +9.8 ± 12.3. One round is enough.

The copy takes about 20% of its play elsewhere on the flop and turn and 27% on the
river, so winnings against it only rank challengers. Trust the score against Node.

Tournaments (`--tournament-share 1`) with three to nine players at 5 to 50 BB, and
cash games with nine players at 100 BB, got the same treatment. The control is the
network before any attack, which learned from self-play alone. In BB/100:

| Format             | Against the copy |                        Against Node | Control against Node |
| ------------------ | ---------------: | ----------------------------------: | -------------------: |
| Tournaments        | +2.0, +2.0, −0.0 |  +0.5 ± 2.0, −1.1 ± 2.5, +0.4 ± 1.9 |           −0.6 ± 1.5 |
| Nine players, cash | +8.0, +9.5, +9.2 | +7.8 ± 10.2, +4.6 ± 8.6, +5.5 ± 9.4 |           +6.1 ± 8.6 |

Winnings against the copy are good to about ± 1 in tournaments and ± 2.5 in cash.
All matches of a format share their deals, so compare each row's three challengers
together with the control: they won 0.5 ± 2.0 more in tournaments and 0.1 ± 9.0 less
with nine players. So tournaments show no sign of a leak like the one with six
players. The nine-player matches show none either, but are too short to exclude one.
Fix six-player cash first.

**1d. Reduce match variance.** Done, after [AIVAT](https://arxiv.org/abs/1612.06915):
`engine-match` compares every card and action with the average of what could
have come instead, using the probabilities that the engines played with, and
takes the difference out of the score. It values a position by what each
player gets if nobody bets again. [Tests](tests/test_luck.py) check over every
river and action of a small game that the average result stays the same. The
score with luck left in is printed too.

Heads-up, 1,500 deals gave ± 22.4 BB/100 instead of ± 33.3, so a match needs
2.2 times fewer deals (95% interval 1.7 to 3.0), and ± 10 takes about 7,600.
200 deals with three to six players gave ± 19.8 instead of ± 25.9. Fitting the
value of a position to 400 recorded deals was no better than this simple guess.

**1e. Check server capacity.** Replay one, two and four concurrent tables
through [the child process client](../src/backend/bot-engine.js) on an
ARM64 test machine matching the t4g.micro. Include bot and learner requests.
Measure end-to-end p95, queue time, timeouts, restarts, peak RSS and sustained
CPU use after warm-up. Save the workload and compare candidates at the same
arrival rate. Keep this load test off the running game server.

### 2. Teach a network to play the turn

**2a. Compare turn play independently.** Done: `turn-play-verify` scores the
trainer's search with a value network, the live Node search (`--live-iters`) and
joint solves (`--joint-iters`) on the same turns, hands and bets. It freezes each
turn strategy, solves every river it reaches afresh with the same budget, and
reports what a perfect opponent wins over both streets. [`play-turns.js`](../scripts/play-turns.js) runs the live
[turn search](../src/backend/deepcfr/turn-river-pay115.js) on the trainer's tree.
The [trainer](src/deepcfr/pbs/live_turn.py) matches its answers by history of
actions and by the two cards of a hand, and rejects any that do not fit.
[Tests](tests/test_live_turn.py) send a known strategy through another program and
back.

```bash
TURN=../src/backend/deepcfr/turn-cfv-net.bin
.venv/bin/deepcfr generate-flop-pbs --out runs/turn_play/flops.npz --turn-net "$TURN" \
  --samples 400 --iters 40 --spots-per-board 1 --seed 20270102
.venv/bin/deepcfr turn-play-verify --turn-net "$TURN" --flop-spots runs/turn_play/flops.npz \
  --batch 40 --live-iters 64 128 --joint-iters 250
```

On 40 turns this took about ten minutes on an RTX 3060 Ti. What a perfect opponent wins:

| Turn play                                      | Loss (% of pot) |
| ---------------------------------------------- | --------------: |
| Trainer's search with the value network        |     2.58 ± 0.74 |
| Live search, 64 iterations (in production)     |     1.63 ± 0.41 |
| Live search, 128 iterations                    |     1.25 ± 0.30 |
| Turn and river solved together, 250 iterations | **0.24 ± 0.07** |

Solving the rivers twice as long lowered every score on ten of them by 0.04 to 0.06
and kept the order. So the joint solve is worth copying: a network that matched its
turn play would lose about a seventh of what the live search loses.

The score covers only half-pot, pot and all-in bets with pot-sized raises, and
ranges that the dataset makes up. It includes what the river solves leave unsolved.
Test the live bet sizes and hand guesses in full hands with **1b**.

**2b. Generate realistic teaching examples.** Replay hands from the current
engine that reach the turn with two players and chips behind. Save the board,
pot, effective stack, both ranges in acting order, legal tree and source deal.
Start with cash and the teacher's half-pot, pot and all-in menu with pot-sized
raises. Keep a separate set of hands with actual Node sizes for later tests.
Use [`solve_turn_river`](src/deepcfr/pbs/turn_river_solver.py) at 250 iterations
to label every decision with its average strategy and record solve quality.
Start with four spots. Time them before scheduling a pilot of 256 training,
64 validation and 128 test spots. Include limped, raised and re-raised pots,
both positions and stack-to-pot ratios (SPR) below 5, 5–15, 15–30 and above 30.

Test legal probabilities summing to one, finite weights, board blockers,
compatible opposing hands and reproducible splits. Check a known raise/call
line where aces and seven-deuce have different reach. Copy the hole-card
list before changing a clone. Keep the actual deal unchanged.

**2c. Establish a copying baseline.** Feed board features, SPR, both ranges
and the available sizes to a small network. Predict masked action probabilities
for every decision and all 1,128 turn hands. Reuse
[`street_play.py`](src/deepcfr/pbs/street_play.py) for reach propagation.
First overfit four examples, then train with cross-entropy against the
solver's mixed strategies. Record reach weighting and include rarely reached
actions. Choose the checkpoint with the lowest validation loss to a best
response. Check that the input features are affordable to compute in Node.

**2d. Test whether adaptive opponents improve the copy.** First measure the
gap between a fixed solver opponent and a fresh best response on real ranges.
If the gap persists, compare these variants on identical data, architecture,
seeds and total training budgets.

| Variant | What changes                                                                  |
| ------- | ----------------------------------------------------------------------------- |
| A       | Continue ordinary copying for the full budget.                                |
| B       | Add the expected loss of choosing inferior actions against the fixed teacher. |
| C       | Combine copying with updates against a best response to the current copy.     |
| D       | Start from A's intermediate checkpoint and switch to best-response updates.   |

For C and D, freeze the current policy, compute an opponent response using
only information available to that player, then update the student's
expected payoff against the frozen response. Repeat for both positions and
refresh the response after updates. See [exploitability descent](https://arxiv.org/abs/1903.05614).
Test on a tiny game where a wrong mixture loses to an adapting opponent.
Select on validation, compare the winner with A and Node on untouched turns.
If copying wins, use A for **3**. If all copies generalize poorly, inspect
errors by reach, SPR and bet size before buying more labels.

### 3. Spend fewer CPU cycles per decision

**3a. Export and time the copy.** Follow the existing
[cross-runtime fixture](../test/backend/deepcfr/combo-cfv-parity.json)
to compare masked probabilities in Python and Node. Include a short stack
where two sizes collapse to the same amount. Benchmark one forward pass for
all hands, including input features. If this alone takes half the current
turn budget, shrink the network before trying the 2× speed target.

**3b. Warm-start turn search.** Use the best copy from **2** to initialize
the strategy in [`river-search.js`](../src/backend/deepcfr/river-search.js)
for turn experiments only. Start with a simple heuristic. Seed positive
regrets proportional to the legal prior, leave average-strategy sums empty
and tune the scale on validation. Verify zero scale reproduces cold search.
Keep warm-up shorter than the solve so even eight iterations contribute to
the average. Compare with [strategy-based CFR warm starting](https://www.cs.cmu.edu/~sandholm/warmStart.aaai16.withAppendixAndTypoFix.pdf)
if the initial advantage disappears quickly.

Compare network alone, cold and warm starts at 8, 16, 32 and 64 iterations.
Try a decaying penalty for leaving the prior only if short searches help
and longer ones regress. Measure total time including feature construction
and inference. Aim for **at least 2× faster turns** with the upper 95% bound
on added loss below 0.25 percentage points of the pot versus current Node.
If inconclusive, collect more independent spots or keep the current search.

**3c. Repeat on flops.** Build a repeatable scorer using
[`flop_joint_solver.py`](src/deepcfr/pbs/flop_joint_solver.py) and
[`flop_pay115_solver.py`](src/deepcfr/pbs/flop_pay115_solver.py).
Freeze flop play, relearn later streets for the resulting ranges and score
both positions. Screen with grouped rivers and confirm on exact combinations
where memory permits. On 17 exploratory flops below SPR 30, 80 and 240
joint steps improved on the search approximation by 3.22 and 3.74 percentage
points. The 80-step solve lost ground on all three deeper flops. Retest
both budgets on fresh boards before choosing a cheaper teacher.

Repeat **2b–3b** with 1,176 flop hands. Compare direct copying with cheap
pretraining on search decisions followed by joint-solve labels. Aim for
**30% lower relative flop loss** at equal or lower CPU time. Keep current
search for unsupported sizes or depths. Check that later streets remember
the policy actually played via [`own-play.js`](../src/backend/deepcfr/own-play.js).

### 4. Find and repair weaknesses against unusual bets

**4a. Reproduce one small-blind steal.** Done: `steal-check` folds to the small
blind and raises only the hands it would fold. It asks the live engine about
all 169 classes of hands at every decision, then weighs random full deals by
the chance that everyone folds so far, so it counts the cards that the folded
hands remove.

```bash
.venv/bin/deepcfr steal-check --blueprint "$NET" --players 9 --raise-bb 6.5
```

A raise to 6.5 BB breaks even at 80% folds. Nine-handed at 100 BB the big blind
folds 81.5 ± 0.2%, so raising wins at least 0.11 BB each time, or 0.07 BB/100
over all hands. Six-handed it folds 62.3 ± 0.2%, and the raise loses.

The cause is wider than this raise. Players who folded first change nothing but
the cards left, so the big blind should defend alike at every table size. Yet
against a raise to 2.5 BB it folds 19% of all hands six-handed, 38%
three-handed and 43% nine-handed, while how often each position opens hardly
depends on the table. The network has learned this rarely reached decision
poorly. A cheap repair to try in **4c**: ask it, or teach it, as if the players
who folded had never sat down.

**4b. Expand the scanner.** Done: `scan-raises` follows every line that comes up
often enough, for equal or mixed stacks, and tries raises from the smallest to
all-in on every hand the engine folds. One half of the deals picks the size and
the other scores it, so a size cannot win by luck.

```bash
.venv/bin/deepcfr scan-raises --blueprint "$NET" --players 6 --min-chance 0.002 \
  --out runs/raise_scan/six-max.jsonl
```

The bot folds too much when it raised first and gets re-raised. An opponent who
only bluffs with hands it would fold, and gives up once called, won at least
0.4 BB/100 with 20 BB stacks six-handed, 6.0 with 50 BB and more with 100 BB.
At 100 BB with equal stacks, before and after the repairs below:

| Players | Before | Big blind's re-raises solved, seats moved | Every lone re-raise solved |
| ------- | ------ | ----------------------------------------- | -------------------------- |
| 3       | 0.0    | 0.0                                       | 0.0                        |
| 4       | 0.7    | 1.0                                       | 0.8                        |
| 5       | 12.2   | 3.6                                       | 0.6                        |
| 6       | 7.4    | 5.1                                       | 0.4                        |
| 7       | 10.3   | 7.3                                       | 0.0                        |
| 8       | 12.3   | 7.6                                       | 0.6                        |
| 9       | 12.6   | 9.2                                       | 0.8                        |

What is left are re-raises after a raise and a call, and small steals.
In full hands through `engine-match`, playing on after a call, the opponent won
14.0 ± 11.6 nine-handed before the repairs.

The network also cares where the empty seats are, which should not matter. The
scan leaves them just before the button. Depending on their place, the opponent
won between 3 and 18 BB/100 five-handed. The engine now always moves them to
right after the big blind, the best single place over four, five, seven and
eight players.

**4c. Repair the affected specialist.** Done by solving. Training was tried once
and rejected: 400 more rounds of self-play for the cash specialist, where one seat in half the hands raised to
random sizes, against the same training with the usual sizes. Both folded less to
big re-raises five- and six-handed, so the sizes did not cause that. Under the
gun nine-handed, folds to 7.5 BB rose from 46% to 69% with the usual sizes and
90% with random ones.

Training does not correct these folds because our own bot re-raises almost only
strong hands, so folding to it is about right, and nobody bluffs. Against the
button nine-handed it is a plain mistake: the button folds 71% to 7.5 BB with
hands that win 47% against our re-raises, when a call needs 32%, not counting
later bets.

Solving works better than training here. Once all but the raiser and the
re-raiser have folded, two players are left, so the live engine now
[solves the rest of preflop](../src/backend/deepcfr/README.md) from the hands that
both would have brought there. In 1,500 full hands where the button raised
nine-handed, a big blind bluffing to 16.25 BB won 1.7 ± 0.3 BB per hand from the
network and lost 0.7 ± 0.6 to the solve, which did as well against our own big
blind (0.0 ± 0.3). Solving the big blind's re-raise too won nothing
(-0.4 ± 0.5).

The solve treats a re-raiser with players still behind it as if they had already
folded, so it expects more bluffs than such a player should make. That turned out
cheap. Under the gun raises six-handed, or the same seat nine-handed, and the
re-raiser goes to 10.5 BB, over 1,500 full hands each:

| Re-raiser               | Bluff against the network | Against the solve | Solve against our own re-raises |
| ----------------------- | ------------------------- | ----------------- | ------------------------------- |
| Next seat, six-handed   | +0.6 ± 0.5                | -2.0 ± 0.7        | +0.3 ± 0.9                      |
| Button, six-handed      | -0.4 ± 0.4                | -2.2 ± 0.7        | +0.6 ± 0.9                      |
| Small blind, six-handed | -2.6 ± 0.9                | -3.8 ± 0.9        | -0.2 ± 0.8                      |
| Two seats on, nine      | +0.8 ± 0.4                | -1.7 ± 0.6        | -1.1 ± 1.0                      |
| Button, nine-handed     | -0.1 ± 0.4                | -1.6 ± 0.6        | -0.1 ± 1.0                      |

All in BB per re-raised hand; folding costs the re-raiser nothing, or 0.5 in the
small blind. Nine-handed with six players behind, the solve probably calls
strong re-raises too often. We re-raise few hands there, while nearly any hand
could bluff.

Tournaments had the same weakness: near the money, bluffs won 5 to 33 BB/100 in
prizes. Solving there needs the prizes themselves, and it must start from the
raiser's own raise. Started from the re-raise, it took the re-raiser's hands from
the blueprint, which are nearly random at sizes that the blueprint never uses, and
moved all-in with seven-deuce. In 1,000 full hands each, none of eight re-raises
and two big small-blind raises that beat the blueprint wins any more.
Against the version before, the engine won 0.6 ± 1.8 BB/100 over 8,000 deals of 3
to 9 players, half of them played before the last repair, so defending costs
nothing that we can measure.

Not covered yet: a raiser with a caller still in the hand, and small opening
raises with any hand near the money, which win 0.2 to 0.4 BB each time.

### 5. Let preflop training account for later search

**5a. Measure the effect first.** Pick marginal big-blind calls in six-max
100 BB cash. Replay fold and call branches on paired deals. Compare continuing
with the blueprint against switching both players to Node when search starts.
Use **1b** to check whether the preferred action changes consistently for
held-out hand classes. Preserve hidden information and average over unseen
cards. A range's average payoff cannot label every individual hand.

**5b. Train one specialist if the difference matters.** At the first
eligible heads-up street, substitute a sampled continuation from the frozen
search copy for the remaining blueprint rollout. Pay each seat once, including
chips already committed. Check fold, all-in and side-pot accounting against
complete hands. Compare with unchanged self-play from the same checkpoint.
Require gains against fresh challengers and confirm with actual Node play
before widening the training distribution or copying the specialists again.

### 6. Measure tournament strength in prizes

**6a. Simulate whole tournaments.** Start with one Sit & Go. Reuse the
[blind and payout rules](../src/shared/tournament.js). Carry stacks, button,
eliminations and blind levels forward. Then include multi-table balancing,
outside stacks and final tables. Test chip and prize conservation, tied
eliminations and winner-take-all payouts. Compare mean prizes per entry on
paired tournament seeds with rotated seats. Keep full tournaments together
when splitting data and computing intervals.

**6b. Improve short-stack decisions.** Compare the existing
[`sample_tables`](src/deepcfr/games/tables.py) distribution with snapshots
from **6a**. Oversample bubbles, pay jumps and uneven stacks only in training.
First solve two active players' shove/call decisions at 2–15 BB using
[`icm.py`](src/deepcfr/games/icm.py) for fold, win, loss and split outcomes.
Check against enumeration. Add reshoves next. Test the resulting specialist
in unrestricted games, where smaller raises and calls remain available.

**6c. Try prize-aware river search.** Precompute both players' prize changes
for each distinct terminal stack outcome. Include outside players, who can
gain when the two contestants clash. Do not assume the two payoffs sum to
zero. Verify cash-equivalent play heads-up for the title. Measure unilateral
gains in prize equity near the bubble and whole-tournament winnings in **6a**.
Only extend to earlier streets if benefits survive the extra CPU cost.

### 7. Explore three-player turns offline

**7a. Build a small reference game.** Start with equal stacks, one bet size
plus all-in and three players entering the turn. Check legal deals, card
removal, folds, split pots and the transition to heads-up against enumeration
on a small fixture. Add unequal stacks and side pots before generalizing.

**7b. Compare continuation strategies.** Give each remaining player a choice
at the search boundary between the blueprint and versions biased toward
folding, calling or raising, following [Pluribus](https://ai.meta.com/blog/pluribus-first-ai-to-beat-pros-in-6-player-poker/).
Compare against the blueprint and a single continuation at equal compute.
Measure what each seat can gain by deviating alone and cross-play against
independent lineups. Multiplayer self-play convergence gives no guarantee of
safe improvement. Try distilling successful decisions before adding live work.

### Before promoting a candidate

1. Recheck all affected formats plus heads-up, short-handed, six-max and
   full-ring controls. Include shallow, deep and mixed stacks, cash, bubbles
   and final tables. Report the worst regressions as well as the average.
2. Verify Python/Node strategy parity on identical inputs, off-menu bets,
   short all-ins, zero reach and cold versus cached decisions. For a changed
   blueprint, regenerate [both range copies](#training-the-blueprint).
3. Repeat **1a–1c** and **1e** on the exact exported files. Compare throughput, queue
   latency, memory and strength with the incumbent. Keep the previous export
   and matching copies available for rollback.
4. Reserve claims of superhuman play for independently evaluated matches
   against expert humans in the formats actually tested. Report opponents,
   rules, sample size and uncertainty. Agreement with published hands and
   wins over earlier versions serve as diagnostics.

## Design decisions

- **No card bucketing, variable stacks native.** Canonical suit-isomorphic card
  embeddings plus lossless hand/board structure, stack/SPR, and continuous
  betting-history features let a single neural network generalize across
  arbitrary stack depths and exact human bet sizes without a shadow tree.
- **Compact action tree & no non-SB open-limping.** Keeping a small Pluribus-style
  set of raise sizes per street (plus all-in, omitting unopened preflop
  open-shoves above 30 BB while keeping short-stack push/fold and all 3-bet+ or
  postflop jams) cuts branching factor sharply while preserving small,
  medium/large, and overbet leverage. Disallowing
  open-limps from non-SB seats (while keeping SB limping and over-limping vs a
  limper legal) avoids zero-rake open-limp equilibrium traps, speeds traversal,
  and improves preflop GTO alignment and big-blind defense. Training optionally
  mixes in open-limp deals and continuous bet-size jitter so the model stays
  in-distribution against limping and off-tree human sizings without bloating
  the inference tree.
- **Traversal variance reduction.** All-in runouts before the river use
  Rao-Blackwellized payoffs averaged over unseen boards. Multi-branch
  preflop→flop and turn→river chance averaging cuts regret variance, while
  reusing each deal across all six traverser seats amortizes evaluation and
  gives antithetic cross-seat variance reduction.
- **GPU-CFR for verification, Deep CFR for 6-max.** Compiling finite games into
  static depth-level GPU arrays with CUDA Graph Replay
  ([GPU-CFR](https://arxiv.org/abs/2609.11923)) verifies exact Nash convergence
  on Leduc Hold'em; full 6-max NLHE uses batched external-sampling Deep CFR with
  GPU-resident reservoir buffers, iteration weighting, optional SD-CFR snapshot
  distillation, and CUDA-graphed BF16 updates. The advantage network is freshly
  re-initialized each iteration: warm-starting it degraded exact exploitability
  on Leduc.
- **League training must revive dropped actions.** Once a softmax policy stops
  using an action, its gradient vanishes and the action never returns. Defense
  rounds therefore use NeuRD updates, a floor on the anchor policy and rollouts
  without tail pruning, so rare actions still get explored. Frozen opponents keep
  the pruning that production uses. The opponent mix shifts back to self-play
  once old challengers stop winning, so the policy does not over-adapt to them.
- **Scale-invariant advantage normalization & stratified weighted reservoirs.**
  Dividing regrets by a deterministic pot-and-effective-stack infoset scale is
  unbiased under regret matching while preventing deep-stack preflop gradients
  from vanishing across wide stack ranges. Infoset-stratified Horvitz-Thompson
  weighted reservoirs give rare preflop and multiway postflop spots protected
  capacity and minibatch share while evicting noisy early iterations
  proportionally to cumulative weight.
- **Inference-time tail pruning.** Neural softmax strategy heads carry
  low-probability noise tails on dominated actions; both the Python and Node.js
  servers prune sub-threshold tail actions from blueprint strategies and
  renormalize surviving legal choices in lockstep.
- **Full ring extends six-max instead of replacing it.** Tables of up to six
  players keep a six-seat ring, and only larger ones use nine seats. Network
  inputs for the three extra seats come after all the others and are zero at
  smaller tables. A six-max checkpoint therefore gets zero weights for them on
  load, plays exactly as before, and can train on at full ring. Deep CFR stays
  six-max.
- **Prize money is a reward and two inputs per seat.** With
  `--tournament-share`, some tables play for prize equity (ICM) instead of
  chips, so losing a stack near the money costs more than doubling it wins.
  Rewards stay in big blinds: equity gains are scaled so that a chip of average
  value counts as one chip, which makes heads-up and winner-take-all play
  identical to a cash game. The network does not read the payouts or the stacks
  at other tables. It reads what they amount to for each seat: how much more or
  less than face value its chips are worth when lost and when won. Both are zero
  in cash games, so one network covers every format.
- **Native C++ traversal & cross-runtime parity.** Pure Python tree stepping and
  feature encoding left the GPU idle; compiling the identical state machine and
  encoder into a C++17/OpenMP shared library saturates GPU inference batches
  while keeping Python as the reference for evaluator and feature parity tests.
  `rnad-train` and `rnad-distill` collect their rollouts on the same
  engine; `rnad-distill` lets RNaD start from a blueprint, not uniform play.
  Both fit values by squared error on returns scaled down from big blinds, which
  self-play scales by the stacks too:
  payoffs are skewed, and a robust loss or tightly clipped advantages would
  pull rare big losses toward the median and favor losing actions.
  `rnad-train --exploration-eps` keeps rarely chosen actions sampled, by one seat
  at a time. V-trace corrects by the mixed policy that acted, but opponents are
  paid the KL of the unmixed policy: only that cancels its penalty and keeps the regularized game
  zero-sum. Those payments are fixed at rollout time, so targets and advantages
  are computed once, from the rollout-time policy, and every `--update-epochs`
  step fits them; recomputing the penalty alone would break the cancellation.
  The Python, C++, and production Node.js encoders share one feature-layout
  contract verified by cross-runtime serving parity tests. Production Node.js
  `.dcp` inference and real-time river/turn subgame refinement live in
  [`src/backend/deepcfr/README.md`](../src/backend/deepcfr/README.md).
- **No preflop chart target.** Acevedo's _Modern Poker Theory_ charts assume
  rake. Our home games have none, and rake-free equilibrium play is looser. A
  hybrid that played those charts preflop did no better than the blueprint over
  300,000 paired deals, so charts help find odd spots but are not a target.

## Validation & Testing

`bot-trainer` meets the same static-analysis and coverage bar as the web app
(`bash scripts/validate.sh`, or `npm run validate:bot` from the repo root to
include `jscpd` duplication checks and Prettier formatting on Markdown docs):

- **Python**: Ruff (formatting, linting, complexity), Basedpyright (type
  checking), Vulture and deptry (dead code and unused dependencies),
  import-linter (exhaustive layer boundaries), orphan-module checks, and
  file-length limits.
- **C++**: `clang-format`, `clang-tidy`, strict C++17 warnings (`-Werror`), and
  native tests under AddressSanitizer and UndefinedBehaviorSanitizer.
- **Shell & Terraform**: `shellcheck` on helper and worker scripts, and
  `terraform fmt -check` and `terraform validate` on `terraform/`.
- **Coverage**: `pytest --cov` enforces 100% Python line and branch coverage
  (including subprocesses via `patch = ["subprocess"]`), and `gcov` enforces
  100% C++ line and function coverage on `src/deepcfr/native/`. On CPU-only
  hosts without CUDA (such as CI), `scripts/validate.sh` excludes only
  `# cuda-only` blocks while holding 100% coverage on every CPU-reachable path.
