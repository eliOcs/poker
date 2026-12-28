#include "hand_rules.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <variant>

#include "hand_eval.hpp"
#include "hand_state.hpp"
#include "poker.hpp"
#include "prize_equity.hpp"
#include "rng.hpp"

namespace fast_trav {
namespace {

constexpr int ALLIN_MC_RUNOUTS = 24;
constexpr int MAX_PREFLOP_OPEN_ALL_IN_BB = 30;

struct LiveSeats {
  int idx[MAX_SEATS]{};
  int count = 0;
};

LiveSeats live_seats(const HandState& st) {
  LiveSeats live;
  for (int i = 0; i < st.num_seats; ++i) {
    if (!is_folded_seat(st.seats[i])) live.idx[live.count++] = i;
  }
  return live;
}

int distinct_bet_levels(const HandState& st, int levels[MAX_SEATS]) {
  int n_lvl = 0;
  for (const int total_bet : st.total_bets) {
    if (total_bet > 0) levels[n_lvl++] = total_bet;
  }
  // Heap sort avoids GCC -O2 -Warray-bounds false positives on std::sort's 16-element threshold.
  std::make_heap(levels, levels + n_lvl);
  std::sort_heap(levels, levels + n_lvl);
  return static_cast<int>(std::unique(levels, levels + n_lvl) - levels);
}

int layer_chips(const HandState& st, int lvl, int prev) {
  int chips = 0;
  for (const int total_bet : st.total_bets) {
    const int contrib = std::min(total_bet, lvl) - prev;
    if (contrib > 0) chips += contrib;
  }
  return chips;
}

void split_odd_chips(int rem, SeatMask win_mask, int32_t button, int num_seats, int winnings[MAX_SEATS]) {
  for (int off = 1; off <= num_seats && rem > 0; ++off) {
    const int s = (button + off) % num_seats;
    if (bit_get(win_mask, s)) {
      winnings[s] += 1;
      --rem;
    }
  }
}

void award_layer(const HandState& st, int32_t button, const int32_t hand_ranks[MAX_SEATS], const LiveSeats& live,
                 int lvl, int chips, int winnings[MAX_SEATS]) {
  int best_rank = -1;
  bool any_eligible = false;
  for (int j = 0; j < live.count; ++j) {
    const int s = live.idx[j];
    if (st.total_bets[s] >= lvl) {
      any_eligible = true;
      best_rank = std::max(hand_ranks[s], best_rank);
    }
  }
  if (!any_eligible) std::abort();
  int n_win = 0;
  SeatMask win_mask = 0;
  for (int j = 0; j < live.count; ++j) {
    const int s = live.idx[j];
    if (st.total_bets[s] >= lvl && hand_ranks[s] == best_rank) {
      n_win++;
      bit_set(win_mask, s);
    }
  }
  const int share = chips / n_win;
  for (int s = 0; s < st.num_seats; ++s) {
    if (bit_get(win_mask, s)) winnings[s] += share;
  }
  split_odd_chips(chips % n_win, win_mask, button, st.num_seats, winnings);
}

void award_side_pots(const HandState& st, int32_t button, const int32_t hand_ranks[MAX_SEATS], const LiveSeats& live,
                     int winnings[MAX_SEATS]) {
  int levels[MAX_SEATS];
  const int n_lvl = distinct_bet_levels(st, levels);
  int prev = 0;
  for (int li = 0; li < n_lvl; ++li) {
    const int chips = layer_chips(st, levels[li], prev);
    if (chips > 0) award_layer(st, button, hand_ranks, live, levels[li], chips, winnings);
    prev = levels[li];
  }
}

void resolve_showdown_with_ranks(const HandState& st, int32_t button, const int32_t hand_ranks[MAX_SEATS],
                                 int32_t payoffs[MAX_SEATS]) {
  const LiveSeats live = live_seats(st);
  int winnings[MAX_SEATS]{};
  if (live.count == 1) {
    int total_pot = 0;
    for (const int total_bet : st.total_bets) total_pot += total_bet;
    winnings[live.idx[0]] = total_pot;
  } else {
    award_side_pots(st, button, hand_ranks, live, winnings);
  }
  for (int i = 0; i < st.num_seats; ++i) payoffs[i] = winnings[i] - st.total_bets[i];
}

void add_rewards(const HandState& st, const DealData& deal, const int32_t hand_ranks[MAX_SEATS],
                 double sum_rewards[MAX_SEATS]) {
  int32_t payoffs[MAX_SEATS]{};
  resolve_showdown_with_ranks(st, deal.button, hand_ranks, payoffs);
  if (!deal.stakes) {
    for (int i = 0; i < st.num_seats; ++i) sum_rewards[i] += static_cast<double>(payoffs[i]);
    return;
  }
  PrizeStakes::Stacks after{};
  for (int i = 0; i < st.num_seats; ++i) after[i] = deal.initial_stacks[i] + payoffs[i];
  const PrizeStakes::Stacks gains = deal.stakes->gains(after);
  for (int i = 0; i < st.num_seats; ++i) sum_rewards[i] += gains[i];
}

inline void finish_hand(HandState& st, const DealData& deal) {
  double rewards[MAX_SEATS]{};
  add_rewards(st, deal, st.river.hand_ranks, rewards);
  TerminalPhase term{};
  for (int i = 0; i < st.num_seats; ++i) term.payoffs_bb[i] = static_cast<float>(rewards[i] / BIG_BLIND);
  st.phase = term;
}

void add_runout_payoffs(const HandState& st, const DealData& deal, const LiveSeats& live, int32_t c7[7],
                        double sum_payoffs[MAX_SEATS]) {
  int32_t run_ranks[MAX_SEATS]{};
  for (int j = 0; j < live.count; ++j) {
    const int s = live.idx[j];
    c7[0] = deal.hole[s][0];
    c7[1] = deal.hole[s][1];
    run_ranks[s] = eval_hand_5to7(c7, 7);
  }
  add_rewards(st, deal, run_ranks, sum_payoffs);
}

int sum_every_river(const HandState& st, const DealData& deal, const LiveSeats& live, double sum_payoffs[MAX_SEATS]) {
  const int32_t* cur_board = deal.board[st.board_idx];
  const int32_t* cur_rem = deal.rem_deck[st.board_idx];
  int32_t c7[7];
  for (int b = 0; b < 4; ++b) c7[2 + b] = cur_board[b];
  int num_runouts = 0;
  for (int r_idx = 4; r_idx < undealt_cards(deal); ++r_idx) {
    c7[6] = cur_rem[r_idx];
    add_runout_payoffs(st, deal, live, c7, sum_payoffs);
    num_runouts++;
  }
  return num_runouts;
}

int sum_sampled_runouts(const HandState& st, const DealData& deal, const LiveSeats& live,
                        double sum_payoffs[MAX_SEATS]) {
  const int vis = visible_board_cards(st.street);
  const int32_t* cur_board = deal.board[st.board_idx];
  const int32_t* cur_rem = deal.rem_deck[st.board_idx];
  const int need = 5 - vis;
  const int pool_n = undealt_cards(deal) - vis;
  int32_t c7[7];
  int32_t pool[MAX_UNDEALT_CARDS];
  for (int b = 0; b < vis; ++b) c7[2 + b] = cur_board[b];
  const uint64_t rb_seed =
      deal.seed ^ (static_cast<uint64_t>(st.pot) * 0x9e3779b97f4a7c15ULL) ^
      (static_cast<uint64_t>(st.hist_count + (vis * 31) + (st.board_idx * 97)) * 0xbf58476d1ce4e5b9ULL);
  Xoshiro256PlusPlus rb_rng(rb_seed);
  int num_runouts = 0;
  for (int ri = 0; ri < ALLIN_MC_RUNOUTS; ++ri) {
    for (int p = 0; p < pool_n; ++p) pool[p] = cur_rem[vis + p];
    for (int k = 0; k < need; ++k) {
      const int j = k + rb_rng.next_int(pool_n - k);
      std::swap(pool[k], pool[j]);
      c7[2 + vis + k] = pool[k];
    }
    add_runout_payoffs(st, deal, live, c7, sum_payoffs);
    num_runouts++;
  }
  return num_runouts;
}

int sum_runouts(const HandState& st, const DealData& deal, const LiveSeats& live, double sum_payoffs[MAX_SEATS]) {
  if (st.street == Street::Turn) return sum_every_river(st, deal, live, sum_payoffs);
  return sum_sampled_runouts(st, deal, live, sum_payoffs);
}

void finish_allin_raoblackwell(HandState& st, const DealData& deal) {
  const LiveSeats live = live_seats(st);
  double sum_payoffs[MAX_SEATS]{};
  const int num_runouts = sum_runouts(st, deal, live, sum_payoffs);
  TerminalPhase term{};
  const double denom = static_cast<double>(num_runouts) * static_cast<double>(BIG_BLIND);
  for (int i = 0; i < st.num_seats; ++i) { term.payoffs_bb[i] = static_cast<float>(sum_payoffs[i] / denom); }
  st.phase = term;
}

inline void advance_street(HandState& st, const DealData& deal) {
  if (st.street == Street::River || count_live(st) <= 1) {
    finish_hand(st, deal);
    return;
  }
  if (count_can_act(st) <= 1) {
    finish_allin_raoblackwell(st, deal);
    return;
  }
  st.street = next_street(st.street);
  for (int i = 0; i < st.num_seats; ++i) {
    st.street_bets[i] = 0;
    st.acted_at_bet[i] = 0;
  }
  st.has_acted_mask = 0;
  st.current_bet = 0;
  st.last_raise_size = BIG_BLIND;
  st.raises_this_street = 0;
  const int nxt = find_next_actor(st, deal.button);
  if (nxt < 0) std::abort();
  st.phase = ActivePhase{static_cast<int8_t>(nxt)};
}

struct RaiseCandidates {
  int amount[NUM_ACTIONS]{};
  bool present[NUM_ACTIONS]{};
};

enum class RaiseSize : uint8_t {
  Small = ACT_RAISE_SMALL,
  Med = ACT_RAISE_MED,
  Large = ACT_RAISE_LARGE,
  Pot = ACT_RAISE_POT,
  Overbet = ACT_RAISE_OVERBET,
};

void add_candidate(RaiseCandidates& c, RaiseSize size, int amount) {
  const int a = static_cast<int>(size);
  c.amount[a] = amount;
  c.present[a] = true;
}

int pot_fraction_raise(const HandState& st, double frac, int pot_after_call) {
  return st.current_bet + static_cast<int>(std::llrint(frac * pot_after_call));
}

RaiseCandidates preflop_raise_candidates(const HandState& st, const DealSizing& sz, int pot_after_call) {
  RaiseCandidates c;
  if (st.raises_this_street == 0) {
    add_candidate(c, RaiseSize::Small, static_cast<int>(std::llrint(sz.pf_open_small_bb * BIG_BLIND)));
    add_candidate(c, RaiseSize::Pot, pot_fraction_raise(st, sz.pf_open_pot_mult, pot_after_call));
  } else if (st.raises_this_street == 1) {
    add_candidate(c, RaiseSize::Small, static_cast<int>(std::llrint(sz.pf_3bet_small_mult * st.current_bet)));
    add_candidate(c, RaiseSize::Large, static_cast<int>(std::llrint(sz.pf_3bet_large_mult * st.current_bet)));
  } else {
    add_candidate(c, RaiseSize::Small, static_cast<int>(std::llrint(sz.pf_4bet_small_mult * st.current_bet)));
  }
  return c;
}

RaiseCandidates raise_candidates(const HandState& st, const DealSizing& sz, int pot_after_call) {
  if (st.street == Street::Preflop) return preflop_raise_candidates(st, sz, pot_after_call);
  RaiseCandidates c;
  if (st.street == Street::Flop) {
    add_candidate(c, RaiseSize::Small, pot_fraction_raise(st, sz.flop_frac[0], pot_after_call));
    add_candidate(c, RaiseSize::Large, pot_fraction_raise(st, sz.flop_frac[1], pot_after_call));
    add_candidate(c, RaiseSize::Overbet, pot_fraction_raise(st, sz.flop_frac[2], pot_after_call));
  } else {
    const double* fr = (st.street == Street::Turn) ? sz.turn_frac : sz.river_frac;
    add_candidate(c, RaiseSize::Med, pot_fraction_raise(st, fr[0], pot_after_call));
    add_candidate(c, RaiseSize::Pot, pot_fraction_raise(st, fr[1], pot_after_call));
    add_candidate(c, RaiseSize::Overbet, pot_fraction_raise(st, fr[2], pot_after_call));
  }
  return c;
}

bool near_accepted_raise(int amt, const int accepted[], int n_acc) {
  for (int j = 0; j < n_acc; ++j) {
    const int prev = accepted[j];
    const int tol = std::max(BIG_BLIND / 2, static_cast<int>(0.12 * prev));
    if (std::abs(amt - prev) <= tol) return true;
  }
  return false;
}

void accept_distinct_raises(const RaiseCandidates& c, int min_raise_to, int all_in_thresh, int all_in_to,
                            uint8_t mask[NUM_ACTIONS], int32_t amounts[NUM_ACTIONS]) {
  int accepted[6];
  int n_acc = 0;
  for (int a = ACT_RAISE_SMALL; a <= ACT_RAISE_OVERBET; ++a) {
    if (!c.present[a]) continue;
    const int amt = std::max(min_raise_to, c.amount[a]);
    if (amt >= all_in_thresh || amt >= all_in_to || near_accepted_raise(amt, accepted, n_acc)) continue;
    mask[a] = 1;
    amounts[a] = amt;
    accepted[n_acc++] = amt;
  }
}

}  // namespace

void compute_legal_actions(const HandState& st, const DealData& deal, uint8_t mask[NUM_ACTIONS],
                           int32_t amounts[NUM_ACTIONS]) {
  std::memset(mask, 0, NUM_ACTIONS);
  std::memset(amounts, 0, sizeof(int32_t) * NUM_ACTIONS);
  if (is_terminal(st)) return;

  const int s = acting_seat(st);
  const int actor_stack = std::get<ActiveSeat>(st.seats[s]).stack;
  const int to_call = std::max(0, st.current_bet - st.street_bets[s]);
  const int all_in_to = st.street_bets[s] + actor_stack;

  const bool can_raise =
      can_reopen(st, s) && (actor_stack > to_call) && (st.raises_this_street < MAX_RAISES_PER_STREET);
  if (to_call > 0) mask[ACT_FOLD] = 1;
  const bool forbid_limp = (!st.allow_non_sb_open_limp && st.street == Street::Preflop && st.raises_this_street == 0 &&
                            to_call > 0 && !st.has_preflop_call && s != st.sb_seat && can_raise);
  if (!forbid_limp) mask[ACT_CHECK_CALL] = 1;

  if (!can_raise) return;

  const int min_inc = std::max(BIG_BLIND, st.last_raise_size);
  const int min_raise_to = (st.current_bet == 0) ? BIG_BLIND : (st.current_bet + min_inc);
  if (all_in_to > min_raise_to) {
    const RaiseCandidates cand = raise_candidates(st, deal.sizing, st.pot + to_call);
    const int all_in_thresh = st.street_bets[s] + static_cast<int>(std::llrint(0.85 * actor_stack));
    accept_distinct_raises(cand, min_raise_to, all_in_thresh, all_in_to, mask, amounts);
  }
  const bool skip_open_all_in = (st.street == Street::Preflop && st.raises_this_street == 0 &&
                                 all_in_to > MAX_PREFLOP_OPEN_ALL_IN_BB * BIG_BLIND);
  if (!skip_open_all_in) {
    mask[ACT_ALL_IN] = 1;
    amounts[ACT_ALL_IN] = all_in_to;
  }
}

namespace {

inline void push_history(HandState& st, const ActionRec& rec) {
  if (st.hist_count == UINT8_MAX) std::abort();
  const int slot = st.hist_count % HIST_SLOTS;
  st.hist[slot] = rec;
  st.hist_count++;
}

void apply_raise_action(HandState& st, int s, ActiveSeat active, AbstractAction act, const int32_t amounts[NUM_ACTIONS],
                        int pot_before) {
  const float bb = static_cast<float>(BIG_BLIND);
  const int max_to = st.street_bets[s] + active.stack;
  int target = max_to;
  if (act != AbstractAction::AllIn) {
    target = amounts[action_index(act)];
    if (target <= 0) std::abort();
  }
  if (target <= st.street_bets[s] || target > max_to) std::abort();

  const int paid = target - st.street_bets[s];
  const int prev_cur = st.current_bet;
  st.seats[s] = deduct_chips(active, paid);
  st.street_bets[s] = target;
  st.total_bets[s] += paid;
  st.pot += paid;
  const bool is_shove = is_all_in_seat(st.seats[s]);
  if (target > prev_cur) {
    st.last_raise_size = std::max(target - prev_cur, st.last_raise_size);
    st.current_bet = target;
    st.raises_this_street += 1;
    st.aggressors = record_raise_aggressor(st.aggressors, st.street, static_cast<int8_t>(s));
  }
  bit_set(st.has_acted_mask, s);
  st.acted_at_bet[s] = st.current_bet;
  push_history(st, {static_cast<int8_t>(s), st.street,
                    RaiseActionRec{paid / bb, paid / static_cast<float>(std::max(pot_before, BIG_BLIND)), is_shove}});
}

}  // namespace

void apply_abstract_action(HandState& st, const DealData& deal, AbstractAction act,
                           const int32_t amounts[NUM_ACTIONS]) {
  const int s = acting_seat(st);
  const ActiveSeat active = std::get<ActiveSeat>(st.seats[s]);
  const int pot_before = st.pot;
  const float bb = static_cast<float>(BIG_BLIND);

  switch (act) {
    case AbstractAction::Fold: {
      st.seats[s] = FoldedSeat{active.stack};
      bit_set(st.has_acted_mask, s);
      st.acted_at_bet[s] = st.current_bet;
      push_history(st, {static_cast<int8_t>(s), st.street, FoldActionRec{}});
      break;
    }
    case AbstractAction::CheckCall: {
      const int to_call = std::max(0, st.current_bet - st.street_bets[s]);
      const int paid = std::min(to_call, active.stack);
      st.seats[s] = deduct_chips(active, paid);
      st.street_bets[s] += paid;
      st.total_bets[s] += paid;
      st.pot += paid;
      if (st.street == Street::Preflop) st.has_preflop_call = true;
      bit_set(st.has_acted_mask, s);
      st.acted_at_bet[s] = st.current_bet;
      push_history(st, {static_cast<int8_t>(s), st.street,
                        CallActionRec{paid / bb, paid / static_cast<float>(std::max(pot_before, BIG_BLIND))}});
      break;
    }
    case AbstractAction::RaiseSmall:
    case AbstractAction::RaiseMed:
    case AbstractAction::RaiseLarge:
    case AbstractAction::RaisePot:
    case AbstractAction::RaiseOverbet:
    case AbstractAction::AllIn: {
      apply_raise_action(st, s, active, act, amounts, pot_before);
      break;
    }
  }

  if (count_live(st) <= 1) {
    finish_hand(st, deal);
    return;
  }
  const int nxt = find_next_actor(st, s);
  if (nxt < 0) advance_street(st, deal);
  else st.phase = ActivePhase{static_cast<int8_t>(nxt)};
}

void init_root_state(HandState& st, const DealData& deal, int deal_idx) {
  st = HandState{};
  st.deal_idx = deal_idx;
  st.num_seats = static_cast<int8_t>(deal.num_seats);
  st.river = deal.rivers[0].primary;
  int active_count = 0;
  for (int i = 0; i < st.num_seats; ++i) {
    if (deal.initial_stacks[i] < 0) std::abort();
    if (deal.initial_stacks[i] == 0) {
      st.seats[i] = SeatState{FoldedSeat{0}};
    } else {
      st.seats[i] = SeatState{ActiveSeat{deal.initial_stacks[i]}};
      active_count++;
    }
  }
  if (active_count < 2) std::abort();
  const int sb_seat = (active_count == 2) ? deal.button : find_next_actor(st, deal.button);
  const int bb_seat = find_next_actor(st, sb_seat);
  if (sb_seat < 0 || bb_seat < 0) std::abort();
  st.sb_seat = static_cast<int8_t>(sb_seat);
  st.has_preflop_call = false;
  st.allow_non_sb_open_limp = deal.allow_non_sb_open_limp;

  const auto* sb = std::get_if<ActiveSeat>(&st.seats[sb_seat]);
  if (sb == nullptr) std::abort();
  const int sb_amt = std::min(SMALL_BLIND, sb->stack);
  st.seats[sb_seat] = deduct_chips(*sb, sb_amt);
  st.street_bets[sb_seat] = sb_amt;
  st.total_bets[sb_seat] = sb_amt;

  const auto* bb = std::get_if<ActiveSeat>(&st.seats[bb_seat]);
  if (bb == nullptr) std::abort();
  const int bb_amt = std::min(BIG_BLIND, bb->stack);
  st.seats[bb_seat] = deduct_chips(*bb, bb_amt);
  st.street_bets[bb_seat] = bb_amt;
  st.total_bets[bb_seat] = bb_amt;

  st.pot = sb_amt + bb_amt;
  st.current_bet = BIG_BLIND;
  st.last_raise_size = BIG_BLIND;
  const int first = find_next_actor(st, bb_seat);
  if (first < 0) finish_allin_raoblackwell(st, deal);
  else st.phase = ActivePhase{static_cast<int8_t>(first)};
}

}  // namespace fast_trav
