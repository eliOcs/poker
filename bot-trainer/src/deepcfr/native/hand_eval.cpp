#include "hand_eval.hpp"

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <optional>

#include "poker.hpp"

namespace fast_trav {
namespace {

struct EvalTables {
  std::array<int32_t, 8192> straight_high{};
  std::array<int32_t, 8192> flush_score{};
  std::array<int32_t, 8192> top5_packed{};
  std::array<int32_t, 10> straight_window_masks{};
};

struct StraightWindow {
  int mask;
  int hi;
};

int highest_straight_rank(int mask, const std::array<StraightWindow, 10>& windows) noexcept {
  for (const auto& sw : windows) {
    if ((mask & sw.mask) == sw.mask) return sw.hi;
  }
  return 0;
}

std::optional<int> pack_top5_ranks(int mask) noexcept {
  int top[5] = {0, 0, 0, 0, 0};
  int cnt = 0;
  for (int r = 12; r >= 0 && cnt < 5; --r) {
    if (((mask >> r) & 1) != 0) top[cnt++] = r;
  }
  if (cnt < 5) return std::nullopt;
  return (top[0] << 16) | (top[1] << 12) | (top[2] << 8) | (top[3] << 4) | top[4];
}

EvalTables build_eval_tables() noexcept {
  EvalTables t;
  std::array<StraightWindow, 10> windows{};
  for (int i = 0; i < 9; ++i) {
    const int hi = 12 - i;
    int m = 0;
    for (int k = 0; k < 5; ++k) m |= (1 << (hi - k));
    windows[i] = {m, hi};
    t.straight_window_masks[i] = m;
  }
  windows[9] = {(1 << 12) | 0b1111, 3};  // wheel A2345
  t.straight_window_masks[9] = (1 << 12) | 0b1111;

  for (int mask = 0; mask < 8192; ++mask) {
    const int sh = highest_straight_rank(mask, windows);
    t.straight_high[mask] = sh;

    if (const auto p5 = pack_top5_ranks(mask)) {
      t.top5_packed[mask] = *p5;
      t.flush_score[mask] = (sh > 0) ? ((CAT_STRAIGHT_FLUSH << 20) | (sh << 16)) : ((CAT_FLUSH << 20) | *p5);
    }
  }
  return t;
}

const EvalTables EVAL_TABLES = build_eval_tables();

template <int N>
class TopRanks {
 public:
  void keep(int r) {
    if (count_ < N) ranks_[count_++] = r;
  }
  int count() const { return count_; }
  int at_or(int i, int fallback) const { return i < count_ ? ranks_[i] : fallback; }

 private:
  int ranks_[N]{};
  int count_ = 0;
};

struct RankGroups {
  TopRanks<1> quads;
  TopRanks<2> trips;
  TopRanks<2> pairs;
  TopRanks<3> singles;
};

inline RankGroups group_ranks(const int rc[13]) {
  RankGroups g;
  for (int r = 12; r >= 0; --r) {
    switch (rc[r]) {
      case 1: g.singles.keep(r); break;
      case 2: g.pairs.keep(r); break;
      case 3: g.trips.keep(r); break;
      case 4: g.quads.keep(r); break;
      default: break;
    }
  }
  return g;
}

inline int highest_rank_in(int mask) {
  for (int r = 12; r > 0; --r) {
    if (((mask >> r) & 1) != 0) return r;
  }
  return 0;
}

inline int32_t one_pair_score(const RankGroups& g) {
  if (g.pairs.count() == 0) return 0;
  return (CAT_ONE_PAIR << 20) | (g.pairs.at_or(0, 0) << 16) | (g.singles.at_or(0, 0) << 12) |
         (g.singles.at_or(1, 0) << 8) | (g.singles.at_or(2, 0) << 4);
}

inline int32_t two_pair_score(const RankGroups& g, int all_mask) {
  if (g.pairs.count() < 2) return 0;
  const int high = g.pairs.at_or(0, 0);
  const int low = g.pairs.at_or(1, 0);
  const int kicker = highest_rank_in(all_mask & ~((1 << high) | (1 << low)));
  return (CAT_TWO_PAIR << 20) | (high << 16) | (low << 12) | (kicker << 8);
}

inline int32_t trips_score(const RankGroups& g) {
  if (g.trips.count() == 0) return 0;
  return (CAT_THREE_OF_A_KIND << 20) | (g.trips.at_or(0, 0) << 16) | (g.singles.at_or(0, 0) << 12) |
         (g.singles.at_or(1, 0) << 8);
}

inline int32_t full_house_score(const RankGroups& g) {
  const int filler = std::max(g.trips.at_or(1, -1), g.pairs.at_or(0, -1));
  if (g.trips.count() == 0 || filler < 0) return 0;
  return (CAT_FULL_HOUSE << 20) | (g.trips.at_or(0, 0) << 16) | (filler << 12);
}

inline int32_t quads_score(const RankGroups& g, int all_mask) {
  if (g.quads.count() == 0) return 0;
  const int quad = g.quads.at_or(0, 0);
  const int kicker = highest_rank_in(all_mask & ~(1 << quad));
  return (CAT_FOUR_OF_A_KIND << 20) | (quad << 16) | (kicker << 12);
}

inline int32_t straight_score(int all_mask) {
  const int high = EVAL_TABLES.straight_high[all_mask];
  return high > 0 ? ((CAT_STRAIGHT << 20) | (high << 16)) : 0;
}

inline int32_t eval_from_masks(const int suit_masks[4], const int rc[13]) {
  const int fl = std::max(std::max(EVAL_TABLES.flush_score[suit_masks[0]], EVAL_TABLES.flush_score[suit_masks[1]]),
                          std::max(EVAL_TABLES.flush_score[suit_masks[2]], EVAL_TABLES.flush_score[suit_masks[3]]));
  const int all_mask = suit_masks[0] | suit_masks[1] | suit_masks[2] | suit_masks[3];
  const RankGroups g = group_ranks(rc);
  return std::max({(CAT_HIGH_CARD << 20) | EVAL_TABLES.top5_packed[all_mask], one_pair_score(g),
                   two_pair_score(g, all_mask), trips_score(g), straight_score(all_mask), fl, full_house_score(g),
                   quads_score(g, all_mask)});
}

struct UnseenCards {
  int cards[49]{};
  int index_of[52]{};
  int count = 0;
};

UnseenCards list_unseen_cards(const uint8_t on_board[52]) {
  UnseenCards unseen;
  for (int c = 0; c < 52; ++c) {
    if (on_board[c] == 0u) {
      unseen.index_of[c] = unseen.count;
      unseen.cards[unseen.count++] = c;
    } else {
      unseen.index_of[c] = -1;
    }
  }
  return unseen;
}

int score_unseen_pairs(const UnseenCards& unseen, int suit_masks[4], int rc[13], int32_t pair_scores[49][49],
                       int32_t sorted_scores[1176]) {
  int m = 0;
  for (int i = 0; i < unseen.count; ++i) {
    const int a = unseen.cards[i];
    const int ra = a >> 2;
    const int sa = a & 3;
    const int prev_sa = suit_masks[sa];
    suit_masks[sa] |= (1 << ra);
    rc[ra]++;
    for (int j = i + 1; j < unseen.count; ++j) {
      const int b = unseen.cards[j];
      const int rb = b >> 2;
      const int sb = b & 3;
      const int prev_sb = suit_masks[sb];
      suit_masks[sb] |= (1 << rb);
      rc[rb]++;
      const int32_t sc = eval_from_masks(suit_masks, rc);
      pair_scores[i][j] = sc;
      pair_scores[j][i] = sc;
      sorted_scores[m++] = sc;
      suit_masks[sb] = prev_sb;
      rc[rb]--;
    }
    suit_masks[sa] = prev_sa;
    rc[ra]--;
  }
  return m;
}

float seat_hand_strength(int hole_a, int hole_b, int unseen_count, const int32_t pair_scores[49][49],
                         const int32_t* sorted_scores, int m) {
  const int32_t hsc = pair_scores[hole_a][hole_b];
  const int32_t* sorted_end = sorted_scores + m;
  const int32_t* lb = std::lower_bound(sorted_scores, sorted_end, hsc);
  const int32_t* ub = std::upper_bound(lb, sorted_end, hsc);
  int wins = static_cast<int>(lb - sorted_scores);
  int ties = static_cast<int>(ub - lb);
  for (int k = 0; k < unseen_count; ++k) {
    if (k != hole_a) {
      const int32_t sc = pair_scores[hole_a][k];
      if (sc < hsc) wins--;
      else if (sc == hsc) ties--;
    }
    if (k != hole_b && k != hole_a) {
      const int32_t sc = pair_scores[hole_b][k];
      if (sc < hsc) wins--;
      else if (sc == hsc) ties--;
    }
  }
  const int total = (unseen_count - 2) * (unseen_count - 3) / 2;
  return static_cast<float>((wins + (0.5 * ties)) / static_cast<double>(total));
}

}  // namespace

int32_t eval_hand_5to7(const int32_t* cards, int k) {
  int suit_masks[4] = {0, 0, 0, 0};
  int rc[13] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0};
  for (int i = 0; i < k; ++i) {
    const int c = cards[i];
    const int r = c >> 2;
    const int s = c & 3;
    suit_masks[s] |= (1 << r);
    rc[r]++;
  }
  return eval_from_masks(suit_masks, rc);
}

float compute_single_hand_strength_pct(int32_t c0, int32_t c1, const int32_t* vis_board, int vis) {
  int suit_masks[4] = {0, 0, 0, 0};
  int rc[13] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0};
  uint8_t used[52] = {0};
  used[c0] = 1;
  used[c1] = 1;
  for (int i = 0; i < vis; ++i) {
    const int c = vis_board[i];
    used[c] = 1;
    suit_masks[c & 3] |= (1 << (c >> 2));
    rc[c >> 2]++;
  }
  int rem[52];
  int n_rem = 0;
  for (int c = 0; c < 52; ++c) {
    if (used[c] == 0u) rem[n_rem++] = c;
  }

  const int r0 = c0 >> 2;
  const int s0 = c0 & 3;
  const int r1 = c1 >> 2;
  const int s1 = c1 & 3;
  const int bs0 = suit_masks[s0];
  const int bs1 = suit_masks[s1];
  suit_masks[s0] |= (1 << r0);
  rc[r0]++;
  suit_masks[s1] |= (1 << r1);
  rc[r1]++;
  const int32_t hero_sc = eval_from_masks(suit_masks, rc);
  suit_masks[s0] = bs0;
  suit_masks[s1] = bs1;
  rc[r0]--;
  rc[r1]--;

  int wins = 0;
  int ties = 0;
  int total = 0;
  for (int i = 0; i < n_rem; ++i) {
    const int a = rem[i];
    const int ra = a >> 2;
    const int sa = a & 3;
    const int prev_sa = suit_masks[sa];
    suit_masks[sa] |= (1 << ra);
    rc[ra]++;
    for (int j = i + 1; j < n_rem; ++j) {
      const int b = rem[j];
      const int rb = b >> 2;
      const int sb = b & 3;
      const int prev_sb = suit_masks[sb];
      suit_masks[sb] |= (1 << rb);
      rc[rb]++;
      const int32_t opp_sc = eval_from_masks(suit_masks, rc);
      if (hero_sc > opp_sc) wins++;
      else if (hero_sc == opp_sc) ties++;
      total++;
      suit_masks[sb] = prev_sb;
      rc[rb]--;
    }
    suit_masks[sa] = prev_sa;
    rc[ra]--;
  }
  return static_cast<float>((wins + (0.5 * ties)) / static_cast<double>(total));
}

void compute_board_hs_all_seats(const int32_t hole[MAX_SEATS][2], int num_seats, const int32_t* vis_board, int vis,
                                float out_hs[MAX_SEATS]) {
  int suit_masks[4] = {0, 0, 0, 0};
  int rc[13] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0};
  uint8_t on_board[52] = {0};
  for (int i = 0; i < vis; ++i) {
    const int c = vis_board[i];
    on_board[c] = 1;
    suit_masks[c & 3] |= (1 << (c >> 2));
    rc[c >> 2]++;
  }

  const UnseenCards unseen = list_unseen_cards(on_board);
  int32_t pair_scores[49][49];
  int32_t sorted_scores[1176];
  const int m = score_unseen_pairs(unseen, suit_masks, rc, pair_scores, sorted_scores);
  std::sort(sorted_scores, sorted_scores + m);
  for (int s = 0; s < num_seats; ++s) {
    out_hs[s] = seat_hand_strength(unseen.index_of[hole[s][0]], unseen.index_of[hole[s][1]], unseen.count, pair_scores,
                                   sorted_scores, m);
  }
}

int straight_high_rank(int rank_mask) { return EVAL_TABLES.straight_high[rank_mask]; }

int longest_straight_window(int rank_mask) {
  int max_win = 0;
  for (const int w : EVAL_TABLES.straight_window_masks) {
    const int cnt = __builtin_popcount(static_cast<unsigned int>(rank_mask & w));
    max_win = std::max(cnt, max_win);
  }
  return max_win;
}

extern "C" {

void eval_7cards_c(const int32_t* cards, int32_t n, int32_t* out_scores) {
#pragma omp parallel for schedule(static) if (n > 256)
  for (int32_t i = 0; i < n; ++i) { out_scores[i] = eval_hand_5to7(cards + (static_cast<ptrdiff_t>(i) * 7), 7); }
}

float hand_strength_pct_c(int32_t c0, int32_t c1, const int32_t* vis_board, int32_t vis) {
  if (vis_board == nullptr || vis < 3 || vis > 5 || c0 < 0 || c0 >= 52 || c1 < 0 || c1 >= 52) { std::abort(); }
  uint8_t seen[52] = {0};
  seen[c0] = 1;
  if (seen[c1] != 0u) std::abort();
  seen[c1] = 1;
  for (int32_t i = 0; i < vis; ++i) {
    const int32_t bc = vis_board[i];
    if (bc < 0 || bc >= 52 || (seen[bc] != 0u)) std::abort();
    seen[bc] = 1;
  }
  return compute_single_hand_strength_pct(c0, c1, vis_board, vis);
}

}  // extern "C"

}  // namespace fast_trav
