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
- **Fast solves beat the live flop search too.** On 20 held-out flops, with hands
  that the blueprint brings there and random bet sizes, 240 steps of the `--fast`
  solver (about 13 seconds) lost 3.3 ± 1.1% of the pot less than the live search,
  and less on 18 of the flops. 80 steps lost 1.9 ± 1.7 less. These scores group
  river hands and read too high, so only their differences count. With exact
  rivers and one bet size, on two of the flops, the search lost 6.0% and 3.8%,
  the solves 0.9% and 1.6%.
- **Very deep pots gain nothing yet.** On ten flops with 40 to 76 pots behind, the
  live search and solves of 120 steps scored alike.
- **The live turn search needs iterations more than rivers.** Its 64 iterations
  lose 3.4 ± 1.0% of the pot on 24 held-out turns, 32 lose 5.4%, 128 lose 2.3%
  and 256 lose 2.1%. Sampling four rivers per iteration instead of six takes 30%
  less time and loses no more (-0.1 ± 0.5). Other regret discounts, averaging
  weights and predictive updates change nothing we can measure. Updating both
  players in one pass makes an iteration a third faster, but needs about half as
  many iterations again, so it plays no better for the same time.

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
- **Wrong mixes cost more than wrong actions.** Against the solver's own opponent,
  a copying network gave up only 0.15% of the pot, but a perfect opponent won 1.3%
  more from it than from the solves. Close decisions hide this: any mix of two
  equal actions looks free until the opponent adapts. Extra training weight on how
  often each strength of hand bets did not help. The next idea is to train on
  regret against an opponent who adapts to the network. This was measured with
  every hand equally likely for both players, so it needs repeating with real
  ranges.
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
   `turn-play-verify` compares value networks this way on the same turns, dealt
   from a flop dataset they were not trained on. `turn-river-verify` does it for
   the joint solver. Nothing does it for flop or preflop play yet: `turn-verify`,
   `flop-verify`, `preflop-verify` and the preflop figure from `rebel-train` use
   the network itself, so they show that a solve converged, not that play is
   sound.
2. **Fresh attackers** for whole-game play. Train one per target with equal
   budgets and new seeds, then compare winnings. `rnad-attack` does it for both
   kinds of blueprint in every format; with `--live` it only attacks decisions
   that the live engine does not search. `refine --mode attack` with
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
