#include "deal.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

#include "hand_eval.hpp"
#include "hand_state.hpp"
#include "poker.hpp"
#include "prize_equity.hpp"
#include "rng.hpp"

namespace fast_trav {
namespace {

// Five board cards and the alternate river.
constexpr int MAX_BOARD_CARDS = 6;

void populate_river_runout(const DealData& d, const int32_t board4[4], int32_t river_card, RiverRunout& out) {
  int32_t b5[5] = {board4[0], board4[1], board4[2], board4[3], river_card};
  out.card = river_card;
  for (int s = 0; s < d.num_seats; ++s) {
    int32_t c7[7] = {d.hole[s][0], d.hole[s][1], b5[0], b5[1], b5[2], b5[3], b5[4]};
    out.hand_ranks[s] = eval_hand_5to7(c7, 7);
  }
  out.board_score = eval_hand_5to7(b5, 5);
  compute_board_hs_all_seats(d.hole, d.num_seats, b5, 5, out.hs);
}

void populate_deal_board(DealData& d, int b_idx, const int32_t undealt[MAX_UNDEALT_CARDS], uint8_t num_rivers) {
  for (int b = 0; b < 5; ++b) d.board[b_idx][b] = undealt[b];
  for (int r_i = 0; r_i < undealt_cards(d); ++r_i) d.rem_deck[b_idx][r_i] = undealt[r_i];
  float hs_tmp[MAX_SEATS];
  compute_board_hs_all_seats(d.hole, d.num_seats, d.board[b_idx], 3, hs_tmp);
  for (int s = 0; s < d.num_seats; ++s) d.hs_flop_turn[b_idx][s][0] = hs_tmp[s];
  compute_board_hs_all_seats(d.hole, d.num_seats, d.board[b_idx], 4, hs_tmp);
  for (int s = 0; s < d.num_seats; ++s) d.hs_flop_turn[b_idx][s][1] = hs_tmp[s];
  populate_river_runout(d, d.board[b_idx], undealt[4], d.rivers[b_idx].primary);
  if (num_rivers > 1) {
    RiverRunout alt{};
    populate_river_runout(d, d.board[b_idx], undealt[5], alt);
    d.rivers[b_idx].alternate = alt;
  } else {
    d.rivers[b_idx].alternate.reset();
  }
}

void shuffle_deal_cards(int (&deck)[52], int num_dealt, Xoshiro256PlusPlus& rng) {
  for (int c = 0; c < 52; ++c) deck[c] = c;
  for (int k = 0; k < num_dealt; ++k) {
    const int j = k + rng.next_int(52 - k);
    std::swap(deck[k], deck[j]);
  }
}

void deal_boards(DealData& d, const int (&deck)[52], Xoshiro256PlusPlus& rng, int32_t chance_branches,
                 uint8_t num_rivers) {
  const int hole_cards = 2 * d.num_seats;
  const int undealt = undealt_cards(d);
  int32_t rem0[MAX_UNDEALT_CARDS];
  std::copy_n(deck + hole_cards, undealt, rem0);
  populate_deal_board(d, 0, rem0, num_rivers);
  for (int b_idx = 1; b_idx < chance_branches; ++b_idx) {
    int32_t rem_alt[MAX_UNDEALT_CARDS];
    std::copy_n(deck + hole_cards, undealt, rem_alt);
    for (int k = 0; k < 6; ++k) {
      const int j = k + rng.next_int(undealt - k);
      std::swap(rem_alt[k], rem_alt[j]);
    }
    populate_deal_board(d, b_idx, rem_alt, num_rivers);
  }
}

void deal_cards(DealData& d, Xoshiro256PlusPlus& rng, int32_t chance_branches, uint8_t num_rivers) {
  int deck[52];
  shuffle_deal_cards(deck, (2 * d.num_seats) + MAX_BOARD_CARDS, rng);
  for (int s = 0; s < d.num_seats; ++s) {
    d.hole[s][0] = deck[2 * static_cast<size_t>(s)];
    d.hole[s][1] = deck[(2 * static_cast<size_t>(s)) + 1];
  }
  deal_boards(d, deck, rng, chance_branches, num_rivers);
}

int sample_stack_chips(Xoshiro256PlusPlus& rng, double log_min, double log_max) {
  const double depth = std::exp(log_min + (rng.next_f64() * (log_max - log_min)));
  return std::max(2 * BIG_BLIND, static_cast<int>(std::llround(depth * BIG_BLIND / 50.0) * 50));
}

void sample_initial_stacks(DealData& d, Xoshiro256PlusPlus& rng, StackMode stack_mode, double log_min, double log_max) {
  int32_t* const stacks = d.initial_stacks;
  if (stack_mode == StackMode::Fixed) {
    std::fill_n(stacks, d.num_seats, 100 * BIG_BLIND);
    return;
  }
  const double r = rng.next_f64();
  const double log_standard = std::log(100.0F);
  if (r < 0.25 && log_min <= log_standard && log_standard <= log_max) {
    std::fill_n(stacks, d.num_seats, 100 * BIG_BLIND);
  } else if (r < 0.50) {
    std::fill_n(stacks, d.num_seats, sample_stack_chips(rng, log_min, log_max));
  } else {
    for (int s = 0; s < d.num_seats; ++s) stacks[s] = sample_stack_chips(rng, log_min, log_max);
  }
}

float log_uniform(Xoshiro256PlusPlus& rng, double lo, double hi) {
  return static_cast<float>(std::exp(std::log(lo) + (rng.next_f64() * (std::log(hi) - std::log(lo)))));
}

DealSizing jittered_sizing(Xoshiro256PlusPlus& rng) {
  DealSizing sz;
  sz.pf_open_small_bb = static_cast<float>(2.0 + (rng.next_f64() * 0.8));
  sz.pf_open_pot_mult = log_uniform(rng, 0.9, 2.2);
  sz.pf_3bet_small_mult = log_uniform(rng, 2.0, 3.2);
  sz.pf_3bet_large_mult = log_uniform(rng, 3.6, 5.5);
  sz.pf_4bet_small_mult = log_uniform(rng, 2.0, 2.8);
  for (double* fr : {sz.flop_frac, sz.turn_frac, sz.river_frac}) {
    fr[0] = log_uniform(rng, 0.08, 0.42);
    fr[1] = log_uniform(rng, 0.50, 1.10);
    fr[2] = log_uniform(rng, 1.25, 2.50);
  }
  return sz;
}

void restrict_active_seats(DealData& d, int target_seats, Xoshiro256PlusPlus& rng) {
  int offsets[MAX_SEATS - 1] = {1, 2, 3, 4, 5, 6, 7, 8};
  const int to_drop = d.num_seats - target_seats;
  for (int j = 0; j < to_drop; ++j) {
    const int k = j + rng.next_int(d.num_seats - 1 - j);
    std::swap(offsets[j], offsets[k]);
    d.initial_stacks[(d.button + offsets[j]) % d.num_seats] = 0;
  }
}

int sample_table_size(const TableMix& mix, uint64_t deal_seed) {
  const int bucket = static_cast<int>((deal_seed >> 16) % 100);
  if (bucket < mix.hu_pct) return 2;
  if (bucket < mix.hu_pct + mix.shorthanded_pct) return 3 + static_cast<int>((deal_seed >> 24) % 3);
  return SIX_MAX_SEATS;
}

uint64_t seed_of_deal(uint64_t seed, int32_t deal) {
  return seed ^ (static_cast<uint64_t>(deal + 1) * 0x9e3779b97f4a7c15ULL);
}

}  // namespace

void deal_and_evaluate_batch(std::vector<DealData>& deals, int32_t num_deals, int32_t deal_offset,
                             int32_t chance_branches, int32_t turn_chance_branches, int32_t open_limp_pct,
                             int32_t sizing_jitter_pct, const TableMix& mix, uint64_t seed, StackMode stack_mode,
                             double log_min, double log_max) {
  const uint8_t num_rivers = static_cast<uint8_t>(turn_chance_branches);
#pragma omp parallel for schedule(static)
  for (int32_t i = 0; i < num_deals; ++i) {
    const uint64_t deal_seed = seed_of_deal(seed, deal_offset + i);
    Xoshiro256PlusPlus rng(deal_seed);
    DealData& d = deals[i];
    d.num_seats = SIX_MAX_SEATS;
    d.seed = deal_seed;
    const int pct_bucket = (deal_offset + i) % 100;
    d.allow_non_sb_open_limp = pct_bucket < open_limp_pct;
    deal_cards(d, rng, chance_branches, num_rivers);
    d.button = rng.next_int(d.num_seats);
    sample_initial_stacks(d, rng, stack_mode, log_min, log_max);
    restrict_active_seats(d, sample_table_size(mix, deal_seed), rng);
    d.sizing = (pct_bucket < sizing_jitter_pct) ? jittered_sizing(rng) : DealSizing{};
  }
}

void deal_at_tables(std::vector<DealData>& deals, const Tables& tables, uint64_t seed) {
#pragma omp parallel for schedule(static)
  for (size_t i = 0; i < deals.size(); ++i) {
    DealData& d = deals[i];
    d.num_seats = tables.num_seats[i];
    d.button = tables.buttons[i];
    std::copy_n(tables.stacks + (i * MAX_SEATS), MAX_SEATS, d.initial_stacks);
    const double* prizes = tables.prizes + (i * MAX_PAID_PLACES);
    if (prizes[0] > 0.0) d.stakes.emplace(prizes, tables.others + (i * MAX_OTHER_PLAYERS), d.initial_stacks);
    d.seed = seed_of_deal(seed, static_cast<int32_t>(i));
    Xoshiro256PlusPlus rng(d.seed);
    deal_cards(d, rng, 1, 1);
  }
}

}  // namespace fast_trav
