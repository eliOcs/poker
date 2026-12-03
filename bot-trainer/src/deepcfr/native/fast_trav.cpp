#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <optional>
#include <variant>
#include <vector>

namespace {

constexpr int NUM_SEATS = 6;
constexpr int NUM_ACTIONS = 8;
constexpr int ACT_FOLD = 0;
constexpr int ACT_CHECK_CALL = 1;
constexpr int ACT_RAISE_SMALL = 2;
constexpr int ACT_RAISE_MED = 3;
constexpr int ACT_RAISE_LARGE = 4;
constexpr int ACT_RAISE_POT = 5;
constexpr int ACT_RAISE_OVERBET = 6;
constexpr int ACT_ALL_IN = 7;

enum class AbstractAction : uint8_t {
  Fold = ACT_FOLD,
  CheckCall = ACT_CHECK_CALL,
  RaiseSmall = ACT_RAISE_SMALL,
  RaiseMed = ACT_RAISE_MED,
  RaiseLarge = ACT_RAISE_LARGE,
  RaisePot = ACT_RAISE_POT,
  RaiseOverbet = ACT_RAISE_OVERBET,
  AllIn = ACT_ALL_IN,
};

constexpr std::array<AbstractAction, NUM_ACTIONS> ALL_ABSTRACT_ACTIONS = {
    AbstractAction::Fold,       AbstractAction::CheckCall, AbstractAction::RaiseSmall,   AbstractAction::RaiseMed,
    AbstractAction::RaiseLarge, AbstractAction::RaisePot,  AbstractAction::RaiseOverbet, AbstractAction::AllIn,
};

inline int action_index(AbstractAction act) {
  switch (act) {
    case AbstractAction::Fold: return ACT_FOLD;
    case AbstractAction::CheckCall: return ACT_CHECK_CALL;
    case AbstractAction::RaiseSmall: return ACT_RAISE_SMALL;
    case AbstractAction::RaiseMed: return ACT_RAISE_MED;
    case AbstractAction::RaiseLarge: return ACT_RAISE_LARGE;
    case AbstractAction::RaisePot: return ACT_RAISE_POT;
    case AbstractAction::RaiseOverbet: return ACT_RAISE_OVERBET;
    case AbstractAction::AllIn: return ACT_ALL_IN;
  }
  std::abort();
}

constexpr int SMALL_BLIND = 50;
constexpr int BIG_BLIND = 100;
constexpr int MAX_RAISES_PER_STREET = 4;
constexpr int ABSENT_CARD = 52;

constexpr int HIST_SLOTS = 16;
constexpr int HIST_FEAT_DIM = 7;
constexpr int POSTFLOP_EXTRA_OFFSET = 7 + 25 + 46 + (NUM_ACTIONS * 2) + (HIST_SLOTS * HIST_FEAT_DIM);
constexpr int POSTFLOP_EXTRA_DIM = 9;
constexpr int V6_EXTRA_OFFSET = POSTFLOP_EXTRA_OFFSET + POSTFLOP_EXTRA_DIM;
constexpr int V6_EXTRA_DIM = 5;
constexpr int FEATURE_DIM = V6_EXTRA_OFFSET + V6_EXTRA_DIM;
constexpr float LOG_SCALE = 5.0f;
constexpr int ALLIN_MC_RUNOUTS = 24;

constexpr float PREFLOP_EQUITY_HU[169] = {
    0.5026f, 0.3228f, 0.3328f, 0.3440f, 0.3410f, 0.3469f, 0.3689f, 0.3928f, 0.4163f, 0.4453f, 0.4708f, 0.5032f, 0.5476f,
    0.3584f, 0.5372f, 0.3525f, 0.3617f, 0.3628f, 0.3675f, 0.3760f, 0.4003f, 0.4262f, 0.4547f, 0.4820f, 0.5138f, 0.5584f,
    0.3693f, 0.3868f, 0.5707f, 0.3820f, 0.3795f, 0.3850f, 0.3934f, 0.4070f, 0.4350f, 0.4610f, 0.4895f, 0.5255f, 0.5682f,
    0.3784f, 0.3977f, 0.4161f, 0.6043f, 0.3989f, 0.4066f, 0.4143f, 0.4261f, 0.4430f, 0.4708f, 0.5004f, 0.5323f, 0.5741f,
    0.3771f, 0.3962f, 0.4142f, 0.4296f, 0.6321f, 0.4263f, 0.4321f, 0.4461f, 0.4614f, 0.4771f, 0.5120f, 0.5402f, 0.5760f,
    0.3822f, 0.4006f, 0.4189f, 0.4367f, 0.4539f, 0.6615f, 0.4498f, 0.4628f, 0.4801f, 0.4993f, 0.5193f, 0.5502f, 0.5891f,
    0.4025f, 0.4095f, 0.4288f, 0.4444f, 0.4645f, 0.4789f, 0.6929f, 0.4832f, 0.4977f, 0.5164f, 0.5357f, 0.5617f, 0.5966f,
    0.4253f, 0.4352f, 0.4392f, 0.4563f, 0.4757f, 0.4920f, 0.5065f, 0.7214f, 0.5159f, 0.5337f, 0.5552f, 0.5791f, 0.6088f,
    0.4479f, 0.4544f, 0.4664f, 0.4718f, 0.4873f, 0.5066f, 0.5246f, 0.5433f, 0.7484f, 0.5530f, 0.5750f, 0.5969f, 0.6264f,
    0.4727f, 0.4809f, 0.4894f, 0.5027f, 0.5068f, 0.5250f, 0.5404f, 0.5554f, 0.5730f, 0.7757f, 0.5816f, 0.6076f, 0.6365f,
    0.5017f, 0.5106f, 0.5169f, 0.5263f, 0.5336f, 0.5421f, 0.5600f, 0.5777f, 0.5926f, 0.6030f, 0.7984f, 0.6143f, 0.6420f,
    0.5323f, 0.5408f, 0.5454f, 0.5576f, 0.5681f, 0.5746f, 0.5800f, 0.5972f, 0.6190f, 0.6277f, 0.6310f, 0.8246f, 0.6532f,
    0.5723f, 0.5839f, 0.5898f, 0.5990f, 0.5989f, 0.6085f, 0.6225f, 0.6296f, 0.6457f, 0.6533f, 0.6609f, 0.6709f, 0.8524f,
};

constexpr float PREFLOP_EQUITY_6MAX[169] = {
    0.1536f, 0.0893f, 0.0947f, 0.1007f, 0.0905f, 0.0862f, 0.0904f, 0.0980f, 0.1057f, 0.1148f, 0.1234f, 0.1378f, 0.1609f,
    0.1301f, 0.1622f, 0.1062f, 0.1132f, 0.1061f, 0.0990f, 0.0954f, 0.1018f, 0.1096f, 0.1191f, 0.1301f, 0.1413f, 0.1700f,
    0.1366f, 0.1469f, 0.1726f, 0.1268f, 0.1206f, 0.1136f, 0.1089f, 0.1057f, 0.1136f, 0.1217f, 0.1335f, 0.1487f, 0.1735f,
    0.1407f, 0.1552f, 0.1652f, 0.1844f, 0.1319f, 0.1300f, 0.1219f, 0.1193f, 0.1188f, 0.1268f, 0.1395f, 0.1525f, 0.1802f,
    0.1309f, 0.1443f, 0.1600f, 0.1703f, 0.2008f, 0.1430f, 0.1395f, 0.1351f, 0.1339f, 0.1323f, 0.1446f, 0.1594f, 0.1745f,
    0.1259f, 0.1404f, 0.1536f, 0.1686f, 0.1803f, 0.2195f, 0.1517f, 0.1520f, 0.1512f, 0.1478f, 0.1505f, 0.1637f, 0.1802f,
    0.1343f, 0.1369f, 0.1501f, 0.1633f, 0.1775f, 0.1896f, 0.2389f, 0.1665f, 0.1687f, 0.1670f, 0.1684f, 0.1745f, 0.1925f,
    0.1395f, 0.1443f, 0.1455f, 0.1584f, 0.1746f, 0.1879f, 0.2016f, 0.2674f, 0.1894f, 0.1891f, 0.1897f, 0.1948f, 0.2033f,
    0.1479f, 0.1521f, 0.1571f, 0.1609f, 0.1733f, 0.1882f, 0.2053f, 0.2250f, 0.2985f, 0.2150f, 0.2171f, 0.2238f, 0.2293f,
    0.1544f, 0.1606f, 0.1642f, 0.1701f, 0.1730f, 0.1867f, 0.2048f, 0.2233f, 0.2488f, 0.3349f, 0.2291f, 0.2354f, 0.2458f,
    0.1677f, 0.1716f, 0.1755f, 0.1788f, 0.1835f, 0.1908f, 0.2084f, 0.2281f, 0.2501f, 0.2628f, 0.3797f, 0.2514f, 0.2587f,
    0.1828f, 0.1858f, 0.1879f, 0.1951f, 0.2012f, 0.2087f, 0.2127f, 0.2317f, 0.2597f, 0.2695f, 0.2818f, 0.4291f, 0.2779f,
    0.2058f, 0.2134f, 0.2170f, 0.2230f, 0.2173f, 0.2244f, 0.2343f, 0.2407f, 0.2662f, 0.2771f, 0.2920f, 0.3102f, 0.4894f,
};

constexpr int CAT_HIGH_CARD = 0;
constexpr int CAT_ONE_PAIR = 1;
constexpr int CAT_TWO_PAIR = 2;
constexpr int CAT_THREE_OF_A_KIND = 3;
constexpr int CAT_STRAIGHT = 4;
constexpr int CAT_FLUSH = 5;
constexpr int CAT_FULL_HOUSE = 6;
constexpr int CAT_FOUR_OF_A_KIND = 7;
constexpr int CAT_STRAIGHT_FLUSH = 8;

struct EvalTables {
  std::array<int32_t, 8192> straight_high{};
  std::array<int32_t, 8192> flush_score{};
  std::array<int32_t, 8192> top5_packed{};
  std::array<int32_t, 10> straight_window_masks{};
};

EvalTables build_eval_tables() noexcept {
  EvalTables t;
  struct SM {
    int mask;
    int hi;
  };
  SM sms[10];
  for (int i = 0; i < 9; ++i) {
    const int hi = 12 - i;
    int m = 0;
    for (int k = 0; k < 5; ++k) m |= (1 << (hi - k));
    sms[i] = {m, hi};
    t.straight_window_masks[i] = m;
  }
  sms[9] = {(1 << 12) | 0b1111, 3};  // wheel A2345
  t.straight_window_masks[9] = (1 << 12) | 0b1111;

  for (int mask = 0; mask < 8192; ++mask) {
    int sh = 0;
    for (const auto& sm : sms) {
      if ((mask & sm.mask) == sm.mask) {
        sh = sm.hi;
        break;
      }
    }
    t.straight_high[mask] = sh;

    int top[5] = {0, 0, 0, 0, 0};
    int cnt = 0;
    for (int r = 12; r >= 0 && cnt < 5; --r) {
      if (((mask >> r) & 1) != 0) top[cnt++] = r;
    }
    if (cnt >= 5) {
      const int p5 = (top[0] << 16) | (top[1] << 12) | (top[2] << 8) | (top[3] << 4) | top[4];
      t.top5_packed[mask] = p5;
      if (sh > 0) {
        t.flush_score[mask] = (CAT_STRAIGHT_FLUSH << 20) | (sh << 16);
      } else {
        t.flush_score[mask] = (CAT_FLUSH << 20) | p5;
      }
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
  for (int r = 12; r >= 0; --r) {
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

inline int32_t eval_hand_5to7(const int32_t* cards, int k) {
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

void compute_board_hs_all_seats(const int32_t hole[NUM_SEATS][2], const int32_t* vis_board, int vis,
                                float out_hs[NUM_SEATS]) {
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
  for (int s = 0; s < NUM_SEATS; ++s) {
    out_hs[s] = seat_hand_strength(unseen.index_of[hole[s][0]], unseen.index_of[hole[s][1]], unseen.count, pair_scores,
                                   sorted_scores, m);
  }
}

struct Xoshiro256PlusPlus {
  uint64_t s[4]{};
  explicit Xoshiro256PlusPlus(uint64_t seed) {
    const auto splitmix64_next = [&](uint64_t& x) {
      x += 0x9e3779b97f4a7c15ULL;
      uint64_t z = x;
      z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
      z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
      return z ^ (z >> 31);
    };
    uint64_t x = seed;
    s[0] = splitmix64_next(x);
    s[1] = splitmix64_next(x);
    s[2] = splitmix64_next(x);
    s[3] = splitmix64_next(x);
  }
  static inline uint64_t rotl(uint64_t x, int k) { return (x << k) | (x >> (64 - k)); }
  inline uint64_t next_u64() {
    const uint64_t res = rotl(s[0] + s[3], 23) + s[0];
    const uint64_t t = s[1] << 17;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 45);
    return res;
  }
  inline double next_f64() { return (next_u64() >> 11) * (1.0 / 9007199254740992.0); }
  inline int next_int(int bound) { return static_cast<int>(next_u64() % static_cast<uint64_t>(bound)); }
};

enum class Street : uint8_t {
  Preflop = 0,
  Flop = 1,
  Turn = 2,
  River = 3,
};

inline int street_index(Street s) {
  switch (s) {
    case Street::Preflop: return 0;
    case Street::Flop: return 1;
    case Street::Turn: return 2;
    case Street::River: return 3;
  }
  std::abort();
}

inline Street next_street(Street s) {
  switch (s) {
    case Street::Preflop: return Street::Flop;
    case Street::Flop: return Street::Turn;
    case Street::Turn: return Street::River;
    case Street::River: std::abort();
  }
  std::abort();
}

constexpr std::array<int, 4> VISIBLE_BOARD_CARDS = {0, 3, 4, 5};

inline int visible_board_cards(Street s) { return VISIBLE_BOARD_CARDS[street_index(s)]; }

inline int highest_unseen_card_of_suit(const uint8_t on_board[52], int suit) {
  for (int r = 12; r >= 0; --r) {
    const int cid = (r << 2) | suit;
    if (on_board[cid] == 0u) return cid;
  }
  std::abort();
}

struct FoldActionRec {};

struct CallActionRec {
  float amount_bb;
  float pot_ratio;
};

struct RaiseActionRec {
  float amount_bb;
  float pot_ratio;
  bool is_all_in;
};

using ActionPayload = std::variant<FoldActionRec, CallActionRec, RaiseActionRec>;

struct ActionRec {
  int8_t seat = 0;
  Street street = Street::Preflop;
  ActionPayload payload = FoldActionRec{};
};

constexpr int MAX_BOARDS = 2;

struct DealSizing {
  float pf_open_small_bb = 2.5f;
  float pf_open_pot_mult = 1.0f;
  float pf_3bet_small_mult = 3.0f;
  float pf_3bet_large_mult = 4.2f;
  float pf_4bet_small_mult = 2.4f;
  float flop_frac[3] = {0.33f, 0.75f, 1.50f};
  float turn_frac[3] = {0.40f, 0.85f, 1.50f};
  float river_frac[3] = {0.40f, 0.85f, 1.50f};
};

struct RiverRunout {
  int32_t card = 0;
  int32_t hand_ranks[NUM_SEATS] = {0, 0, 0, 0, 0, 0};
  int32_t board_score = 0;
  float hs[NUM_SEATS] = {0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f};
};

struct BoardRunouts {
  RiverRunout primary{};
  std::optional<RiverRunout> alternate;
};

struct DealData {
  int32_t hole[NUM_SEATS][2]{};
  int32_t board[MAX_BOARDS][5]{};
  int32_t rem_deck[MAX_BOARDS][40]{};
  float hs_flop_turn[MAX_BOARDS][NUM_SEATS][2]{};
  BoardRunouts rivers[MAX_BOARDS];
  int32_t initial_stacks[NUM_SEATS]{};
  int32_t button{};
  uint64_t seed{};
  bool allow_non_sb_open_limp{};
  DealSizing sizing;
};

struct ActivePhase {
  int8_t acting_seat = 0;
};

struct TerminalPhase {
  float payoffs_bb[NUM_SEATS] = {0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f};
};

using HandPhase = std::variant<ActivePhase, TerminalPhase>;

struct ActiveSeat {
  int32_t stack;
  explicit ActiveSeat(int32_t chips) : stack(chips) {
    if (chips <= 0) std::abort();
  }
};

struct AllInSeat {};

struct FoldedSeat {
  int32_t stack;
  explicit FoldedSeat(int32_t chips = 0) : stack(chips) {
    if (chips < 0) std::abort();
  }
};

using SeatState = std::variant<ActiveSeat, AllInSeat, FoldedSeat>;

inline int32_t seat_stack(const SeatState& seat) {
  if (const auto* active = std::get_if<ActiveSeat>(&seat)) return active->stack;
  if (const auto* folded = std::get_if<FoldedSeat>(&seat)) return folded->stack;
  return 0;
}

inline bool is_active_seat(const SeatState& seat) { return std::holds_alternative<ActiveSeat>(seat); }

inline bool is_all_in_seat(const SeatState& seat) { return std::holds_alternative<AllInSeat>(seat); }

inline bool is_folded_seat(const SeatState& seat) { return std::holds_alternative<FoldedSeat>(seat); }

inline SeatState deduct_chips(const ActiveSeat& seat, int32_t paid) {
  if (paid < 0 || paid > seat.stack) std::abort();
  const int32_t rem = seat.stack - paid;
  if (rem == 0) return AllInSeat{};
  return ActiveSeat{rem};
}

struct NoAggressor {};

struct PostflopOnlyAggressor {
  int8_t last;
};

struct WithPreflopAggressor {
  int8_t preflop;
  int8_t last;
};

using AggressorState = std::variant<NoAggressor, PostflopOnlyAggressor, WithPreflopAggressor>;

inline AggressorState record_raise_aggressor(const AggressorState& aggressors, Street street, int8_t seat) {
  if (street == Street::Preflop) return WithPreflopAggressor{seat, seat};
  if (const auto* wp = std::get_if<WithPreflopAggressor>(&aggressors)) {
    return WithPreflopAggressor{wp->preflop, seat};
  }
  return PostflopOnlyAggressor{seat};
}

struct HandState {
  int32_t deal_idx{};
  uint8_t board_idx = 0;
  RiverRunout river{};
  SeatState seats[NUM_SEATS] = {
      FoldedSeat{0}, FoldedSeat{0}, FoldedSeat{0}, FoldedSeat{0}, FoldedSeat{0}, FoldedSeat{0},
  };
  int32_t street_bets[NUM_SEATS]{};
  int32_t total_bets[NUM_SEATS]{};
  int32_t acted_at_bet[NUM_SEATS]{};
  uint8_t has_acted_mask{};
  Street street = Street::Preflop;
  int8_t raises_this_street{};
  int32_t pot{};
  int32_t current_bet{};
  int32_t last_raise_size{};
  HandPhase phase;
  ActionRec hist[HIST_SLOTS];
  uint8_t hist_count{};
  AggressorState aggressors = NoAggressor{};
  int8_t sb_seat = 1;
  bool has_preflop_call = false;
  bool allow_non_sb_open_limp = false;
};

inline bool is_terminal(const HandState& st) { return std::holds_alternative<TerminalPhase>(st.phase); }

inline int acting_seat(const HandState& st) { return std::get<ActivePhase>(st.phase).acting_seat; }

inline const TerminalPhase& terminal_phase(const HandState& st) { return std::get<TerminalPhase>(st.phase); }

inline bool bit_get(uint8_t m, int i) { return ((m >> i) & 1) != 0; }
inline void bit_set(uint8_t& m, int i) { m |= static_cast<uint8_t>(1u << i); }

inline bool can_reopen(const HandState& st, int s) {
  if (!bit_get(st.has_acted_mask, s)) return true;
  return (st.current_bet - st.acted_at_bet[s]) >= BIG_BLIND && (st.current_bet > st.acted_at_bet[s]);
}

inline int count_live(const HandState& st) {
  int c = 0;
  for (const auto& seat : st.seats)
    if (!is_folded_seat(seat)) ++c;
  return c;
}

inline int count_can_act(const HandState& st) {
  int c = 0;
  for (const auto& seat : st.seats) {
    if (is_active_seat(seat)) ++c;
  }
  return c;
}

inline int find_next_actor(const HandState& st, int after_seat) {
  for (int off = 1; off <= NUM_SEATS; ++off) {
    const int s = (after_seat + off) % NUM_SEATS;
    if (!is_active_seat(st.seats[s])) continue;
    if (!bit_get(st.has_acted_mask, s) || st.street_bets[s] < st.current_bet) return s;
  }
  return -1;
}

struct LiveSeats {
  int idx[NUM_SEATS]{};
  int count = 0;
};

LiveSeats live_seats(const HandState& st) {
  LiveSeats live;
  for (int i = 0; i < NUM_SEATS; ++i) {
    if (!is_folded_seat(st.seats[i])) live.idx[live.count++] = i;
  }
  return live;
}

int distinct_bet_levels(const HandState& st, int levels[NUM_SEATS]) {
  int n_lvl = 0;
  for (const int total_bet : st.total_bets) {
    if (total_bet > 0) levels[n_lvl++] = total_bet;
  }
  std::sort(levels, levels + n_lvl);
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

void split_odd_chips(int rem, uint8_t win_mask, int32_t button, int winnings[NUM_SEATS]) {
  for (int off = 1; off <= NUM_SEATS && rem > 0; ++off) {
    const int s = (button + off) % NUM_SEATS;
    if (bit_get(win_mask, s)) {
      winnings[s] += 1;
      --rem;
    }
  }
}

void award_layer(const HandState& st, int32_t button, const int32_t hand_ranks[NUM_SEATS], const LiveSeats& live,
                 int lvl, int chips, int winnings[NUM_SEATS]) {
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
  uint8_t win_mask = 0;
  for (int j = 0; j < live.count; ++j) {
    const int s = live.idx[j];
    if (st.total_bets[s] >= lvl && hand_ranks[s] == best_rank) {
      n_win++;
      bit_set(win_mask, s);
    }
  }
  const int share = chips / n_win;
  for (int s = 0; s < NUM_SEATS; ++s) {
    if (bit_get(win_mask, s)) winnings[s] += share;
  }
  split_odd_chips(chips % n_win, win_mask, button, winnings);
}

void award_side_pots(const HandState& st, int32_t button, const int32_t hand_ranks[NUM_SEATS], const LiveSeats& live,
                     int winnings[NUM_SEATS]) {
  int levels[NUM_SEATS];
  const int n_lvl = distinct_bet_levels(st, levels);
  int prev = 0;
  for (int li = 0; li < n_lvl; ++li) {
    const int chips = layer_chips(st, levels[li], prev);
    if (chips > 0) award_layer(st, button, hand_ranks, live, levels[li], chips, winnings);
    prev = levels[li];
  }
}

void resolve_showdown_with_ranks(const HandState& st, int32_t button, const int32_t hand_ranks[NUM_SEATS],
                                 int32_t payoffs[NUM_SEATS]) {
  const LiveSeats live = live_seats(st);
  int winnings[NUM_SEATS] = {0, 0, 0, 0, 0, 0};
  if (live.count == 1) {
    int total_pot = 0;
    for (const int total_bet : st.total_bets) total_pot += total_bet;
    winnings[live.idx[0]] = total_pot;
  } else {
    award_side_pots(st, button, hand_ranks, live, winnings);
  }
  for (int i = 0; i < NUM_SEATS; ++i) payoffs[i] = winnings[i] - st.total_bets[i];
}

inline void finish_hand(HandState& st, const DealData& deal) {
  int32_t chip_payoffs[NUM_SEATS] = {0, 0, 0, 0, 0, 0};
  resolve_showdown_with_ranks(st, deal.button, st.river.hand_ranks, chip_payoffs);
  TerminalPhase term{};
  for (int i = 0; i < NUM_SEATS; ++i) {
    term.payoffs_bb[i] = static_cast<float>(chip_payoffs[i]) / static_cast<float>(BIG_BLIND);
  }
  st.phase = term;
}

void add_runout_payoffs(const HandState& st, const DealData& deal, const LiveSeats& live, int32_t c7[7],
                        double sum_payoffs[NUM_SEATS]) {
  int32_t run_ranks[NUM_SEATS] = {0, 0, 0, 0, 0, 0};
  int32_t run_payoffs[NUM_SEATS] = {0, 0, 0, 0, 0, 0};
  for (int j = 0; j < live.count; ++j) {
    const int s = live.idx[j];
    c7[0] = deal.hole[s][0];
    c7[1] = deal.hole[s][1];
    run_ranks[s] = eval_hand_5to7(c7, 7);
  }
  resolve_showdown_with_ranks(st, deal.button, run_ranks, run_payoffs);
  for (int i = 0; i < NUM_SEATS; ++i) sum_payoffs[i] += static_cast<double>(run_payoffs[i]);
}

int sum_every_river(const HandState& st, const DealData& deal, const LiveSeats& live, double sum_payoffs[NUM_SEATS]) {
  const int32_t* cur_board = deal.board[st.board_idx];
  const int32_t* cur_rem = deal.rem_deck[st.board_idx];
  int32_t c7[7];
  for (int b = 0; b < 4; ++b) c7[2 + b] = cur_board[b];
  int num_runouts = 0;
  for (int r_idx = 4; r_idx < 40; ++r_idx) {
    c7[6] = cur_rem[r_idx];
    add_runout_payoffs(st, deal, live, c7, sum_payoffs);
    num_runouts++;
  }
  return num_runouts;
}

int sum_sampled_runouts(const HandState& st, const DealData& deal, const LiveSeats& live,
                        double sum_payoffs[NUM_SEATS]) {
  const int vis = visible_board_cards(st.street);
  const int32_t* cur_board = deal.board[st.board_idx];
  const int32_t* cur_rem = deal.rem_deck[st.board_idx];
  const int need = 5 - vis;
  const int pool_n = 40 - vis;
  int32_t c7[7];
  int32_t pool[40];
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

int sum_runouts(const HandState& st, const DealData& deal, const LiveSeats& live, double sum_payoffs[NUM_SEATS]) {
  switch (st.street) {
    case Street::Preflop:
    case Street::Flop: return sum_sampled_runouts(st, deal, live, sum_payoffs);
    case Street::Turn: return sum_every_river(st, deal, live, sum_payoffs);
    case Street::River: break;
  }
  std::abort();
}

void finish_allin_raoblackwell(HandState& st, const DealData& deal) {
  const LiveSeats live = live_seats(st);
  if (live.count <= 1 || st.street == Street::River) {
    finish_hand(st, deal);
    return;
  }

  double sum_payoffs[NUM_SEATS] = {0.0, 0.0, 0.0, 0.0, 0.0, 0.0};
  const int num_runouts = sum_runouts(st, deal, live, sum_payoffs);
  TerminalPhase term{};
  const double denom = static_cast<double>(num_runouts) * static_cast<double>(BIG_BLIND);
  for (int i = 0; i < NUM_SEATS; ++i) { term.payoffs_bb[i] = static_cast<float>(sum_payoffs[i] / denom); }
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
  for (int i = 0; i < NUM_SEATS; ++i) {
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

int pot_fraction_raise(const HandState& st, float frac, int pot_after_call) {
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
    const float* fr = (st.street == Street::Turn) ? sz.turn_frac : sz.river_frac;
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
  mask[ACT_ALL_IN] = 1;
  amounts[ACT_ALL_IN] = all_in_to;
}

inline void push_history(HandState& st, const ActionRec& rec) {
  if (st.hist_count == UINT8_MAX) std::abort();
  const int slot = st.hist_count % HIST_SLOTS;
  st.hist[slot] = rec;
  st.hist_count++;
}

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
      const int max_to = st.street_bets[s] + active.stack;
      int target = 0;
      if (act == AbstractAction::AllIn) {
        target = max_to;
      } else {
        const int idx = action_index(act);
        if (amounts[idx] <= 0) std::abort();
        target = amounts[idx];
      }
      if (target <= st.street_bets[s] || target > max_to) std::abort();
      const int actual_to = target;
      const int paid = actual_to - st.street_bets[s];
      const int prev_cur = st.current_bet;
      st.seats[s] = deduct_chips(active, paid);
      st.street_bets[s] = actual_to;
      st.total_bets[s] += paid;
      st.pot += paid;
      const bool is_shove = is_all_in_seat(st.seats[s]);
      if (actual_to > prev_cur) {
        const int inc = actual_to - prev_cur;
        st.last_raise_size = std::max(inc, st.last_raise_size);
        st.current_bet = actual_to;
        st.raises_this_street += 1;
        st.aggressors = record_raise_aggressor(st.aggressors, st.street, static_cast<int8_t>(s));
      }
      bit_set(st.has_acted_mask, s);
      st.acted_at_bet[s] = st.current_bet;
      push_history(st,
                   {static_cast<int8_t>(s), st.street,
                    RaiseActionRec{paid / bb, paid / static_cast<float>(std::max(pot_before, BIG_BLIND)), is_shove}});
      break;
    }
    default: std::abort();
  }

  if (count_live(st) <= 1) {
    finish_hand(st, deal);
    return;
  }
  const int nxt = find_next_actor(st, s);
  if (nxt < 0) advance_street(st, deal);
  else st.phase = ActivePhase{static_cast<int8_t>(nxt)};
}

inline float log_bb(float v) {
  if (!std::isfinite(v) || v < 0.0f) std::abort();
  return std::log1p(v) / LOG_SCALE;
}

struct HoleSummary {
  HoleSummary(const DealData& deal, int hero)
      : c0(deal.hole[hero][0]),
        c1(deal.hole[hero][1]),
        s0(c0 & 3),
        s1(c1 & 3),
        hi(std::max(c0 >> 2, c1 >> 2)),
        lo(std::min(c0 >> 2, c1 >> 2)) {}
  const int c0;
  const int c1;
  const int s0;
  const int s1;
  const int hi;
  const int lo;
};

void collect_canonical_cards(const HandState& st, const DealData& deal, const HoleSummary& hole, int32_t raw_c[7]) {
  const int32_t* cur_board = deal.board[st.board_idx];
  raw_c[0] = std::max(hole.c0, hole.c1);
  raw_c[1] = std::min(hole.c0, hole.c1);
  if (st.street != Street::Preflop) {
    int f[3] = {cur_board[0], cur_board[1], cur_board[2]};
    if (f[0] < f[1]) std::swap(f[0], f[1]);
    if (f[1] < f[2]) std::swap(f[1], f[2]);
    if (f[0] < f[1]) std::swap(f[0], f[1]);
    raw_c[2] = f[0];
    raw_c[3] = f[1];
    raw_c[4] = f[2];
  } else {
    raw_c[2] = raw_c[3] = raw_c[4] = ABSENT_CARD;
  }
  raw_c[5] = (st.street == Street::Turn || st.street == Street::River) ? cur_board[3] : ABSENT_CARD;
  raw_c[6] = (st.street == Street::River) ? st.river.card : ABSENT_CARD;
}

void encode_canonical_cards(const HandState& st, const DealData& deal, const HoleSummary& hole, float* out) {
  int32_t raw_c[7];
  collect_canonical_cards(st, deal, hole, raw_c);
  int suit_map[4] = {-1, -1, -1, -1};
  int next_s = 0;
  for (int i = 0; i < 7; ++i) {
    const int cid = raw_c[i];
    if (cid < ABSENT_CARD) {
      const int r = cid >> 2;
      const int su = cid & 3;
      if (suit_map[su] < 0) suit_map[su] = next_s++;
      out[i] = static_cast<float>((r << 2) | suit_map[su]);
    } else {
      out[i] = static_cast<float>(ABSENT_CARD);
    }
  }
}

void encode_hole_features(const HoleSummary& hole, float* out) {
  const int gap = hole.hi - hole.lo;
  out[7] = hole.hi / 12.0f;
  out[8] = hole.lo / 12.0f;
  out[9] = (hole.hi == hole.lo) ? 1.0f : 0.0f;
  out[10] = (hole.s0 == hole.s1) ? 1.0f : 0.0f;
  out[11] = gap / 12.0f;
  out[12] = (gap == 1) ? 1.0f : 0.0f;
  out[13] = (hole.hi >= 8 && hole.lo >= 8) ? 1.0f : 0.0f;
}

class VisibleBoard {
 public:
  VisibleBoard(const HandState& st, const DealData& deal, const HoleSummary& hole)
      : n_cards(2 + visible_board_cards(st.street)) {
    const int32_t* cur_board = deal.board[st.board_idx];
    all_c[0] = hole.c0;
    all_c[1] = hole.c1;
    for (int i = 0; i < n_cards - 2; ++i) {
      const int card = (i == 4) ? st.river.card : cur_board[i];
      all_c[2 + i] = card;
      const int br = card >> 2;
      rank_counts[br]++;
      suit_counts[card & 3]++;
      rank_mask |= (1 << br);
      on_board[card] = 1;
      max_rank = std::max(br, max_rank);
    }
  }
  int32_t all_c[7]{};
  int n_cards;
  int max_rank = -1;
  int rank_counts[13]{};
  int suit_counts[4]{};
  int rank_mask = 0;
  uint8_t on_board[52]{};
};

int32_t encode_made_hand(const VisibleBoard& b, float* out) {
  const int32_t sc = eval_hand_5to7(b.all_c, b.n_cards);
  const int cat = sc >> 20;
  if (cat < CAT_HIGH_CARD || cat > CAT_STRAIGHT_FLUSH) std::abort();
  out[14 + cat] = 1.0f;
  return sc;
}

int count_straight_outs(int present_mask) {
  int outs = 0;
  for (int cand = 0; cand < 13; ++cand) {
    if (((present_mask >> cand) & 1) != 0) continue;
    if (EVAL_TABLES.straight_high[present_mask | (1 << cand)] > 0) outs++;
  }
  return outs;
}

bool holds_nut_card(const VisibleBoard& b, const HoleSummary& hole, int suit) {
  const int nut_card = highest_unseen_card_of_suit(b.on_board, suit);
  return hole.c0 == nut_card || hole.c1 == nut_card;
}

bool holds_nut_flush_draw(const VisibleBoard& b, const HoleSummary& hole, const int suit_cnt[4]) {
  for (int su = 0; su < 4; ++su) {
    if (suit_cnt[su] == 4 && (hole.s0 == su || hole.s1 == su) && holds_nut_card(b, hole, su)) return true;
  }
  return false;
}

void encode_draws(const VisibleBoard& b, const HoleSummary& hole, float* out) {
  int suit_cnt[4] = {0, 0, 0, 0};
  int present_mask = 0;
  for (int i = 0; i < b.n_cards; ++i) {
    suit_cnt[b.all_c[i] & 3]++;
    present_mask |= (1 << (b.all_c[i] >> 2));
  }
  if ((suit_cnt[hole.s0] == 4) || (suit_cnt[hole.s1] == 4)) out[23] = 1.0f;
  out[24] = std::min(count_straight_outs(present_mask), 4) / 4.0f;
  if (holds_nut_flush_draw(b, hole, suit_cnt)) out[POSTFLOP_EXTRA_OFFSET + 7] = 1.0f;
}

void encode_pair_strength(const VisibleBoard& b, const HoleSummary& hole, float* out) {
  const bool has_top_pair = (hole.hi == b.max_rank || hole.lo == b.max_rank);
  const bool is_overpair = (hole.hi == hole.lo && hole.hi > b.max_rank);
  out[25] = (has_top_pair || is_overpair) ? 1.0f : 0.0f;
  out[26] = is_overpair ? 1.0f : 0.0f;
}

int longest_straight_window(int rank_mask) {
  int max_win = 0;
  for (const int w : EVAL_TABLES.straight_window_masks) {
    const int cnt = __builtin_popcount(static_cast<unsigned int>(rank_mask & w));
    max_win = std::max(cnt, max_win);
  }
  return max_win;
}

float flush_holding(const VisibleBoard& b, const HoleSummary& hole, int flush_suit) {
  if (holds_nut_card(b, hole, flush_suit)) return 1.0f;
  return (hole.s0 == flush_suit || hole.s1 == flush_suit) ? 0.5f : 0.0f;
}

void encode_board_shape(const VisibleBoard& b, const HoleSummary& hole, float* out) {
  int max_mult = 0;
  for (const int r : b.rank_counts) max_mult = std::max(r, max_mult);
  int max_suit = 0;
  int flush_suit = 0;
  for (int su = 0; su < 4; ++su) {
    if (b.suit_counts[su] > max_suit) {
      max_suit = b.suit_counts[su];
      flush_suit = su;
    }
  }
  out[27] = (max_mult >= 2) ? 1.0f : 0.0f;
  out[28] = (max_mult >= 3) ? 1.0f : 0.0f;
  out[29] = (max_suit >= 3) ? 1.0f : 0.0f;
  out[30] = (max_suit == 2) ? 1.0f : 0.0f;
  out[31] = b.max_rank / 12.0f;

  const int max_win = longest_straight_window(b.rank_mask);
  out[POSTFLOP_EXTRA_OFFSET + 3] = (max_suit >= 4) ? 1.0f : 0.0f;
  out[POSTFLOP_EXTRA_OFFSET + 4] = (max_win >= 3) ? 1.0f : 0.0f;
  out[POSTFLOP_EXTRA_OFFSET + 5] = (max_win >= 4) ? 1.0f : 0.0f;
  if (max_suit >= 3) out[POSTFLOP_EXTRA_OFFSET + 6] = flush_holding(b, hole, flush_suit);
}

void encode_postflop_features(const HandState& st, const DealData& deal, int hero, const HoleSummary& hole,
                              float* out) {
  const VisibleBoard b(st, deal, hole);
  const int32_t sc = encode_made_hand(b, out);
  if (st.street == Street::Flop || st.street == Street::Turn) encode_draws(b, hole, out);
  encode_pair_strength(b, hole, out);
  encode_board_shape(b, hole, out);
  out[POSTFLOP_EXTRA_OFFSET + 0] = (st.street == Street::River)
                                       ? st.river.hs[hero]
                                       : deal.hs_flop_turn[st.board_idx][hero][st.street == Street::Flop ? 0 : 1];
  out[POSTFLOP_EXTRA_OFFSET + 1] = ((sc >> 16) & 0xF) / 12.0f;
  out[POSTFLOP_EXTRA_OFFSET + 2] = ((sc >> 12) & 0xF) / 12.0f;
  if (st.street == Street::River) { out[POSTFLOP_EXTRA_OFFSET + 8] = (sc == st.river.board_score) ? 1.0f : 0.0f; }
}

struct TableCounts {
  int live = 0;
  int can_act = 0;
  int live_opps = 0;
  int behind_opps = 0;
  int max_opp_stack = 0;
};

TableCounts count_table(const HandState& st, const DealData& deal, int hero) {
  TableCounts t;
  const int hero_ord = (hero - deal.button - 1 + NUM_SEATS) % NUM_SEATS;
  for (int i = 0; i < NUM_SEATS; ++i) {
    if (is_folded_seat(st.seats[i])) continue;
    t.live++;
    if (is_active_seat(st.seats[i])) t.can_act++;
    if (i == hero) continue;
    t.max_opp_stack = std::max(seat_stack(st.seats[i]), t.max_opp_stack);
    t.live_opps++;
    const int ord = (i - deal.button - 1 + NUM_SEATS) % NUM_SEATS;
    if (ord < hero_ord) t.behind_opps++;
  }
  return t;
}

void encode_bet_context(const HandState& st, const DealData& deal, int hero, const TableCounts& t, float* out) {
  const float bb = static_cast<float>(BIG_BLIND);
  const float pot_bb = st.pot / bb;
  const int to_call = std::max(0, st.current_bet - st.street_bets[hero]);
  const float to_call_bb = to_call / bb;
  const float hero_stack_bb = seat_stack(st.seats[hero]) / bb;
  const float eff_stack_bb = std::min(hero_stack_bb, t.max_opp_stack / bb);
  const float spr = eff_stack_bb / std::max(pot_bb, 1.0f);

  out[42] = log_bb(pot_bb);
  out[43] = log_bb(to_call_bb);
  out[44] = static_cast<float>(to_call) / static_cast<float>(std::max(st.pot + to_call, 1));
  out[45] = log_bb(hero_stack_bb);
  out[46] = log_bb(eff_stack_bb);
  if (!std::isfinite(spr) || spr < 0.0f) std::abort();
  out[47] = std::log1p(spr) / 4.0f;
  out[48] = static_cast<float>(st.total_bets[hero]) / static_cast<float>(std::max(deal.initial_stacks[hero], 1));
  out[49] = st.raises_this_street / 4.0f;
  out[50] = t.live / 6.0f;
  out[51] = t.can_act / 6.0f;
  out[52] = (to_call > 0) ? 1.0f : 0.0f;
  if (t.live_opps == 0) std::abort();
  out[53] = t.behind_opps / static_cast<float>(t.live_opps);
}

void encode_aggressor_flags(const HandState& st, int hero, float* out) {
  bool is_pfr = false;
  bool is_last_agg = false;
  if (const auto* wp = std::get_if<WithPreflopAggressor>(&st.aggressors)) {
    is_pfr = (wp->preflop == hero);
    is_last_agg = (wp->last == hero);
  } else if (const auto* po = std::get_if<PostflopOnlyAggressor>(&st.aggressors)) {
    is_last_agg = (po->last == hero);
  }
  out[V6_EXTRA_OFFSET + 3] = is_pfr ? 1.0f : 0.0f;
  out[V6_EXTRA_OFFSET + 4] = is_last_agg ? 1.0f : 0.0f;
}

void encode_equity_features(const HoleSummary& hole, int vis, int live_opps, float* out) {
  const int pf_idx = (hole.s0 == hole.s1) ? ((hole.hi * 13) + hole.lo) : ((hole.lo * 13) + hole.hi);
  out[V6_EXTRA_OFFSET + 0] = (vis > 0) ? std::pow(out[POSTFLOP_EXTRA_OFFSET + 0], static_cast<float>(live_opps)) : 0.0f;
  out[V6_EXTRA_OFFSET + 1] = PREFLOP_EQUITY_HU[pf_idx];
  out[V6_EXTRA_OFFSET + 2] = PREFLOP_EQUITY_6MAX[pf_idx];
}

void encode_seats(const HandState& st, int hero, float* out) {
  const float bb = static_cast<float>(BIG_BLIND);
  for (int k = 0; k < NUM_SEATS; ++k) {
    const int s = (hero + k) % NUM_SEATS;
    const int off = 54 + (k * 4);
    out[off + 0] = log_bb(seat_stack(st.seats[s]) / bb);
    out[off + 1] = log_bb(st.street_bets[s] / bb);
    out[off + 2] = is_folded_seat(st.seats[s]) ? 0.0f : 1.0f;
    out[off + 3] = is_all_in_seat(st.seats[s]) ? 1.0f : 0.0f;
  }
}

void encode_legal_action_features(const uint8_t mask[NUM_ACTIONS], const int32_t amounts[NUM_ACTIONS], float* out) {
  const float bb = static_cast<float>(BIG_BLIND);
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    const int off = 78 + (a * 2);
    out[off + 0] = (mask[a] != 0u) ? 1.0f : 0.0f;
    out[off + 1] = ((mask[a] != 0u) && amounts[a] > 0) ? log_bb(amounts[a] / bb) : 0.0f;
  }
}

void encode_history_record(const ActionRec& rec, int hero, float* rec_out) {
  const int rel_actor = (rec.seat - hero + NUM_SEATS) % NUM_SEATS;
  rec_out[0] = rel_actor / 5.0f;
  rec_out[1] = street_index(rec.street) / 3.0f;
  if (const auto* call = std::get_if<CallActionRec>(&rec.payload)) {
    rec_out[2] = 1.0f;
    rec_out[5] = log_bb(call->amount_bb);
    rec_out[6] = std::min(call->pot_ratio, 3.0f) / 3.0f;
  } else if (const auto* raise = std::get_if<RaiseActionRec>(&rec.payload)) {
    rec_out[raise->is_all_in ? 4 : 3] = 1.0f;
    rec_out[5] = log_bb(raise->amount_bb);
    rec_out[6] = std::min(raise->pot_ratio, 3.0f) / 3.0f;
  }
}

void encode_history(const HandState& st, int hero, float* out) {
  const int n_rec = std::min<int>(st.hist_count, HIST_SLOTS);
  const int start_idx = (st.hist_count <= HIST_SLOTS) ? 0 : (st.hist_count % HIST_SLOTS);
  for (int idx = 0; idx < n_rec; ++idx) {
    encode_history_record(st.hist[(start_idx + idx) % HIST_SLOTS], hero,
                          out + 94 + (static_cast<ptrdiff_t>(idx) * HIST_FEAT_DIM));
  }
}

void encode_state_vec(const HandState& st, const DealData& deal, const uint8_t mask[NUM_ACTIONS],
                      const int32_t amounts[NUM_ACTIONS], float* out) {
  std::memset(out, 0, sizeof(float) * FEATURE_DIM);
  const int hero = acting_seat(st);
  const HoleSummary hole(deal, hero);
  encode_canonical_cards(st, deal, hole, out);
  encode_hole_features(hole, out);

  const int vis = visible_board_cards(st.street);
  if (vis == 0) {
    out[14 + ((hole.hi == hole.lo) ? CAT_ONE_PAIR : CAT_HIGH_CARD)] = 1.0f;
  } else {
    encode_postflop_features(st, deal, hero, hole, out);
  }
  out[32 + street_index(st.street)] = 1.0f;
  out[36 + ((hero - deal.button + NUM_SEATS) % NUM_SEATS)] = 1.0f;

  const TableCounts table = count_table(st, deal, hero);
  encode_bet_context(st, deal, hero, table, out);
  encode_equity_features(hole, vis, table.live_opps, out);
  encode_aggressor_flags(st, hero, out);
  encode_seats(st, hero, out);
  encode_legal_action_features(mask, amounts, out);
  encode_history(st, hero, out);
}

void init_root_state(HandState& st, const DealData& deal, int deal_idx) {
  st = HandState{};
  st.deal_idx = deal_idx;
  st.river = deal.rivers[0].primary;
  for (int i = 0; i < NUM_SEATS; ++i) {
    if (deal.initial_stacks[i] < 0) std::abort();
    st.seats[i] =
        (deal.initial_stacks[i] == 0) ? SeatState{FoldedSeat{0}} : SeatState{ActiveSeat{deal.initial_stacks[i]}};
  }
  const int sb_seat = (deal.button + 1) % NUM_SEATS;
  const int bb_seat = (deal.button + 2) % NUM_SEATS;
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

double validate_legal_probs(const uint8_t mask[NUM_ACTIONS], const float probs[NUM_ACTIONS], int& last_pos) {
  double total = 0.0;
  last_pos = -1;
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    const float p = probs[a];
    if (!std::isfinite(p) || p < 0.0f) std::abort();
    if (mask[a] == 0u) {
      if (p > 1e-5f) std::abort();
      continue;
    }
    if (p > 0.0f) {
      total += static_cast<double>(p);
      last_pos = a;
    }
  }
  if (!std::isfinite(total) || std::abs(total - 1.0) > 1e-3 || last_pos < 0) std::abort();
  return total;
}

AbstractAction sample_legal_action(const uint8_t mask[NUM_ACTIONS], const float probs[NUM_ACTIONS],
                                   Xoshiro256PlusPlus& rng) {
  int last_pos = -1;
  const double total = validate_legal_probs(mask, probs, last_pos);
  const double u = rng.next_f64() * total;
  double cum = 0.0;
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    if ((mask[a] == 0u) || probs[a] <= 0.0f) continue;
    cum += static_cast<double>(probs[a]);
    if (u < cum) return ALL_ABSTRACT_ACTIONS[a];
  }
  return ALL_ABSTRACT_ACTIONS[last_pos];
}

struct Unexpanded {};

struct SampledExpansion {
  int32_t child_id;
};

struct ChanceExpansion {
  int32_t child0;
  int32_t child1;
};

struct TraverserExpansion {
  int32_t child_start;
  int8_t child_count;
  uint8_t child_actions[NUM_ACTIONS];
  int32_t feat_offset;
  uint8_t mask[NUM_ACTIONS];
  float probs[NUM_ACTIONS];
};

using NodeExpansion = std::variant<Unexpanded, SampledExpansion, TraverserExpansion, ChanceExpansion>;

struct TreeNode {
  int32_t hand_idx{};
  int8_t traverser{};
  float value{};
  HandState state;
  NodeExpansion expansion;
};

using InferCallback = int32_t (*)(int32_t n, const float* feats, const uint8_t* masks, float* probs);
using WaveCallback = int32_t (*)(int64_t adv_n, const float* adv_feats, const uint8_t* adv_masks,
                                 const float* adv_regrets, int64_t strat_n, const float* strat_feats,
                                 const uint8_t* strat_masks, const float* strat_probs);

struct TraversalParams {
  int32_t num_traversals;
  int32_t batch_size;
  int32_t stack_mode;
  float min_stack_bb;
  float max_stack_bb;
  int32_t max_nodes_per_hand;
  int32_t chance_branches;
  int32_t turn_chance_branches;
  int32_t open_limp_pct;
  int32_t sizing_jitter_pct;
  uint64_t seed;
};

struct BatchResult {
  std::vector<float> adv_feats;
  std::vector<uint8_t> adv_masks;
  std::vector<float> adv_regrets;
  std::vector<float> strat_feats;
  std::vector<uint8_t> strat_masks;
  std::vector<float> strat_probs;
  int64_t nodes_visited = 0;
  int64_t adv_count = 0;
  int64_t strat_count = 0;
};

enum class StackMode : uint8_t {
  Fixed = 0,
  Variable = 1,
};

void populate_river_runout(const int32_t hole[NUM_SEATS][2], const int32_t board4[4], int32_t river_card,
                           RiverRunout& out) {
  int32_t b5[5] = {board4[0], board4[1], board4[2], board4[3], river_card};
  out.card = river_card;
  for (int s = 0; s < NUM_SEATS; ++s) {
    int32_t c7[7] = {hole[s][0], hole[s][1], b5[0], b5[1], b5[2], b5[3], b5[4]};
    out.hand_ranks[s] = eval_hand_5to7(c7, 7);
  }
  out.board_score = eval_hand_5to7(b5, 5);
  compute_board_hs_all_seats(hole, b5, 5, out.hs);
}

void populate_deal_board(DealData& d, int b_idx, const int32_t rem40[40], uint8_t num_rivers) {
  for (int b = 0; b < 5; ++b) d.board[b_idx][b] = rem40[b];
  for (int r_i = 0; r_i < 40; ++r_i) d.rem_deck[b_idx][r_i] = rem40[r_i];
  float hs_tmp[NUM_SEATS];
  compute_board_hs_all_seats(d.hole, d.board[b_idx], 3, hs_tmp);
  for (int s = 0; s < NUM_SEATS; ++s) d.hs_flop_turn[b_idx][s][0] = hs_tmp[s];
  compute_board_hs_all_seats(d.hole, d.board[b_idx], 4, hs_tmp);
  for (int s = 0; s < NUM_SEATS; ++s) d.hs_flop_turn[b_idx][s][1] = hs_tmp[s];
  populate_river_runout(d.hole, d.board[b_idx], rem40[4], d.rivers[b_idx].primary);
  if (num_rivers > 1) {
    RiverRunout alt{};
    populate_river_runout(d.hole, d.board[b_idx], rem40[5], alt);
    d.rivers[b_idx].alternate = alt;
  } else {
    d.rivers[b_idx].alternate.reset();
  }
}

void shuffle_deal_cards(int (&deck)[52], Xoshiro256PlusPlus& rng) {
  for (int c = 0; c < 52; ++c) deck[c] = c;
  for (int k = 0; k < 18; ++k) {
    const int j = k + rng.next_int(52 - k);
    std::swap(deck[k], deck[j]);
  }
}

void deal_boards(DealData& d, const int (&deck)[52], Xoshiro256PlusPlus& rng, int32_t chance_branches,
                 uint8_t num_rivers) {
  int32_t rem0[40];
  for (int r_i = 0; r_i < 40; ++r_i) rem0[r_i] = deck[12 + r_i];
  populate_deal_board(d, 0, rem0, num_rivers);
  for (int b_idx = 1; b_idx < chance_branches; ++b_idx) {
    int32_t rem_alt[40];
    for (int r_i = 0; r_i < 40; ++r_i) rem_alt[r_i] = deck[12 + r_i];
    for (int k = 0; k < 6; ++k) {
      const int j = k + rng.next_int(40 - k);
      std::swap(rem_alt[k], rem_alt[j]);
    }
    populate_deal_board(d, b_idx, rem_alt, num_rivers);
  }
}

int sample_stack_chips(Xoshiro256PlusPlus& rng, double log_min, double log_max) {
  const double depth = std::exp(log_min + (rng.next_f64() * (log_max - log_min)));
  return std::max(2 * BIG_BLIND, static_cast<int>(std::llround(depth * BIG_BLIND / 50.0) * 50));
}

void sample_initial_stacks(int32_t (&stacks)[NUM_SEATS], Xoshiro256PlusPlus& rng, StackMode stack_mode, double log_min,
                           double log_max) {
  if (stack_mode == StackMode::Fixed) {
    std::fill(std::begin(stacks), std::end(stacks), 100 * BIG_BLIND);
    return;
  }
  const double r = rng.next_f64();
  if (r < 0.25) {
    std::fill(std::begin(stacks), std::end(stacks), 100 * BIG_BLIND);
  } else if (r < 0.50) {
    std::fill(std::begin(stacks), std::end(stacks), sample_stack_chips(rng, log_min, log_max));
  } else {
    for (int32_t& stack : stacks) stack = sample_stack_chips(rng, log_min, log_max);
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
  for (float* fr : {sz.flop_frac, sz.turn_frac, sz.river_frac}) {
    fr[0] = log_uniform(rng, 0.08, 0.42);
    fr[1] = log_uniform(rng, 0.50, 1.10);
    fr[2] = log_uniform(rng, 1.25, 2.50);
  }
  return sz;
}

void deal_and_evaluate_batch(std::vector<DealData>& deals, int32_t num_deals, int32_t deal_offset,
                             int32_t chance_branches, int32_t turn_chance_branches, int32_t open_limp_pct,
                             int32_t sizing_jitter_pct, uint64_t seed, StackMode stack_mode, double log_min,
                             double log_max) {
  const uint8_t num_rivers = static_cast<uint8_t>(turn_chance_branches);
#pragma omp parallel for schedule(static)
  for (int32_t i = 0; i < num_deals; ++i) {
    const uint64_t deal_seed = seed ^ (static_cast<uint64_t>(deal_offset + i + 1) * 0x9e3779b97f4a7c15ULL);
    Xoshiro256PlusPlus rng(deal_seed);
    int deck[52];
    shuffle_deal_cards(deck, rng);
    DealData& d = deals[i];
    d.seed = deal_seed;
    const int pct_bucket = (deal_offset + i) % 100;
    d.allow_non_sb_open_limp = pct_bucket < open_limp_pct;
    for (int s = 0; s < NUM_SEATS; ++s) {
      d.hole[s][0] = deck[2 * static_cast<size_t>(s)];
      d.hole[s][1] = deck[(2 * static_cast<size_t>(s)) + 1];
    }
    deal_boards(d, deck, rng, chance_branches, num_rivers);
    d.button = rng.next_int(NUM_SEATS);
    sample_initial_stacks(d.initial_stacks, rng, stack_mode, log_min, log_max);
    d.sizing = (pct_bucket < sizing_jitter_pct) ? jittered_sizing(rng) : DealSizing{};
  }
}

enum class ChanceSplitKind : uint8_t {
  None = 0,
  Flop = 1,
  River = 2,
};

inline ChanceSplitKind chance_split_kind(const HandState& parent_st, const HandState& child_st, const DealData& deal,
                                         int32_t chance_branches, int32_t hand_nodes, int32_t max_nodes_per_hand) {
  if (is_terminal(child_st) || hand_nodes >= max_nodes_per_hand) { return ChanceSplitKind::None; }
  if (chance_branches > 1 && parent_st.street == Street::Preflop && child_st.street == Street::Flop) {
    return ChanceSplitKind::Flop;
  }
  if (deal.rivers[child_st.board_idx].alternate.has_value() && parent_st.street == Street::Turn &&
      child_st.street == Street::River) {
    return ChanceSplitKind::River;
  }
  return ChanceSplitKind::None;
}

inline void spawn_chance_children(int32_t chance_nid, ChanceSplitKind kind, const DealData& deal,
                                  std::vector<TreeNode>& nodes, std::vector<int32_t>& next_frontier,
                                  std::vector<int32_t>& hand_node_counts) {
  const HandState base_st = nodes[chance_nid].state;
  const int32_t h_idx = nodes[chance_nid].hand_idx;
  const int8_t trav_seat = nodes[chance_nid].traverser;
  int32_t child_ids[2];
  for (int b = 0; b < 2; ++b) {
    TreeNode bnode{};
    bnode.hand_idx = h_idx;
    bnode.traverser = trav_seat;
    bnode.value = 0.0f;
    bnode.expansion = Unexpanded{};
    bnode.state = base_st;
    if (kind == ChanceSplitKind::Flop) {
      bnode.state.board_idx = static_cast<uint8_t>(b);
      bnode.state.river = deal.rivers[b].primary;
    } else {
      const BoardRunouts& br = deal.rivers[base_st.board_idx];
      if (b == 0) {
        bnode.state.river = br.primary;
      } else if (br.alternate) {
        bnode.state.river = *br.alternate;
      } else {
        std::abort();
      }
    }
    const int32_t bid = static_cast<int32_t>(nodes.size());
    nodes.push_back(bnode);
    next_frontier.push_back(bid);
    hand_node_counts[h_idx]++;
    child_ids[b] = bid;
  }
  nodes[chance_nid].expansion = ChanceExpansion{child_ids[0], child_ids[1]};
}

struct WaveBuffers {
  std::vector<int32_t> active_ids;
  std::vector<float> feats;
  std::vector<uint8_t> masks;
  std::vector<int32_t> amounts;
  std::vector<float> probs;
};

struct WaveRow {
  WaveRow(const WaveBuffers& wave, int32_t k)
      : mask(wave.masks.data() + (static_cast<size_t>(k) * NUM_ACTIONS)),
        amounts(wave.amounts.data() + (static_cast<size_t>(k) * NUM_ACTIONS)),
        feats(wave.feats.data() + (static_cast<size_t>(k) * FEATURE_DIM)),
        probs(wave.probs.data() + (static_cast<size_t>(k) * NUM_ACTIONS)) {}
  const uint8_t* const mask;
  const int32_t* const amounts;
  const float* const feats;
  const float* const probs;
};

struct TreeGrowth {
  const std::vector<DealData>& deals;
  std::vector<TreeNode>& nodes;
  std::vector<int32_t>& hand_node_counts;
  std::vector<int32_t>& next_frontier;
  int32_t max_nodes_per_hand;
  int32_t chance_branches;
};

struct PendingChanceSplit {
  int32_t node;
  ChanceSplitKind kind;
};

void settle_terminal_nodes(const std::vector<int32_t>& frontier, std::vector<TreeNode>& nodes,
                           std::vector<int32_t>& active_ids) {
  active_ids.clear();
  for (const int32_t nid : frontier) {
    TreeNode& tn = nodes[nid];
    if (is_terminal(tn.state)) {
      tn.value = terminal_phase(tn.state).payoffs_bb[tn.traverser];
    } else {
      active_ids.push_back(nid);
    }
  }
}

void encode_wave(const std::vector<DealData>& deals, const std::vector<TreeNode>& nodes, WaveBuffers& wave) {
  const int32_t n_act = static_cast<int32_t>(wave.active_ids.size());
  wave.feats.resize(static_cast<size_t>(n_act) * FEATURE_DIM);
  wave.masks.resize(static_cast<size_t>(n_act) * NUM_ACTIONS);
  wave.amounts.resize(static_cast<size_t>(n_act) * NUM_ACTIONS);
  wave.probs.resize(static_cast<size_t>(n_act) * NUM_ACTIONS);

#pragma omp parallel for schedule(static) if (n_act > 64)
  for (int32_t k = 0; k < n_act; ++k) {
    const TreeNode& tn = nodes[wave.active_ids[k]];
    uint8_t* m_ptr = wave.masks.data() + (static_cast<size_t>(k) * NUM_ACTIONS);
    int32_t* a_ptr = wave.amounts.data() + (static_cast<size_t>(k) * NUM_ACTIONS);
    float* f_ptr = wave.feats.data() + (static_cast<size_t>(k) * FEATURE_DIM);
    const DealData& d = deals[tn.state.deal_idx];
    compute_legal_actions(tn.state, d, m_ptr, a_ptr);
    encode_state_vec(tn.state, d, m_ptr, a_ptr, f_ptr);
  }
}

TreeNode child_node(const HandState& parent_st, int32_t hand_idx, int8_t traverser, const DealData& deal,
                    AbstractAction act, const int32_t* amounts) {
  TreeNode child{};
  child.hand_idx = hand_idx;
  child.traverser = traverser;
  child.value = 0.0f;
  child.expansion = Unexpanded{};
  child.state = parent_st;
  apply_abstract_action(child.state, deal, act, amounts);
  return child;
}

ChanceSplitKind child_split_kind(const TreeGrowth& g, const HandState& parent_st, const TreeNode& child) {
  return chance_split_kind(parent_st, child.state, g.deals[parent_st.deal_idx], g.chance_branches,
                           g.hand_node_counts[child.hand_idx], g.max_nodes_per_hand);
}

void expand_traverser_node(TreeGrowth& g, int32_t nid, const WaveRow& row, std::vector<float>& trav_feats_store) {
  TraverserExpansion te{};
  te.feat_offset = static_cast<int32_t>(trav_feats_store.size() / FEATURE_DIM);
  trav_feats_store.insert(trav_feats_store.end(), row.feats, row.feats + FEATURE_DIM);

  const HandState parent_st = g.nodes[nid].state;
  const int32_t h_idx = g.nodes[nid].hand_idx;
  const int8_t trav_seat = g.nodes[nid].traverser;
  const DealData& deal = g.deals[parent_st.deal_idx];
  te.child_start = static_cast<int32_t>(g.nodes.size());
  PendingChanceSplit pending[NUM_ACTIONS];
  int n_pending = 0;
  for (const AbstractAction act : ALL_ABSTRACT_ACTIONS) {
    const int a = action_index(act);
    if (row.mask[a] == 0u) continue;
    const TreeNode child = child_node(parent_st, h_idx, trav_seat, deal, act, row.amounts);
    const int32_t cid = static_cast<int32_t>(g.nodes.size());
    g.nodes.push_back(child);
    const ChanceSplitKind split_k = child_split_kind(g, parent_st, child);
    if (split_k != ChanceSplitKind::None) {
      pending[n_pending++] = {cid, split_k};
    } else {
      g.next_frontier.push_back(cid);
    }
    te.child_actions[te.child_count++] = static_cast<uint8_t>(a);
    g.hand_node_counts[h_idx]++;
  }
  int last_pos = -1;
  validate_legal_probs(row.mask, row.probs, last_pos);
  std::memcpy(te.mask, row.mask, NUM_ACTIONS);
  std::memcpy(te.probs, row.probs, sizeof(float) * NUM_ACTIONS);
  g.nodes[nid].expansion = te;

  for (int j = 0; j < n_pending; ++j) {
    spawn_chance_children(pending[j].node, pending[j].kind, deal, g.nodes, g.next_frontier, g.hand_node_counts);
  }
}

void record_strategy_sample(BatchResult* res, const WaveRow& row) {
  res->strat_feats.insert(res->strat_feats.end(), row.feats, row.feats + FEATURE_DIM);
  res->strat_masks.insert(res->strat_masks.end(), row.mask, row.mask + NUM_ACTIONS);
  res->strat_probs.insert(res->strat_probs.end(), row.probs, row.probs + NUM_ACTIONS);
  res->strat_count++;
}

void expand_sampled_node(TreeGrowth& g, int32_t nid, const WaveRow& row, Xoshiro256PlusPlus& wave_rng) {
  const AbstractAction chosen = sample_legal_action(row.mask, row.probs, wave_rng);
  const HandState parent_st = g.nodes[nid].state;
  const DealData& deal = g.deals[parent_st.deal_idx];
  const TreeNode child =
      child_node(parent_st, g.nodes[nid].hand_idx, g.nodes[nid].traverser, deal, chosen, row.amounts);
  const int32_t cid = static_cast<int32_t>(g.nodes.size());
  g.nodes.push_back(child);
  g.nodes[nid].expansion = SampledExpansion{cid};
  const ChanceSplitKind split_k = child_split_kind(g, parent_st, child);
  if (split_k != ChanceSplitKind::None) {
    spawn_chance_children(cid, split_k, deal, g.nodes, g.next_frontier, g.hand_node_counts);
  } else {
    g.next_frontier.push_back(cid);
  }
}

void expand_wave_nodes(TreeGrowth& g, const WaveBuffers& wave, std::vector<float>& trav_feats_store, BatchResult* res,
                       Xoshiro256PlusPlus& wave_rng) {
  const int32_t n_act = static_cast<int32_t>(wave.active_ids.size());
  for (int32_t k = 0; k < n_act; ++k) {
    const int32_t nid = wave.active_ids[k];
    const WaveRow row(wave, k);
    const bool is_trav = (acting_seat(g.nodes[nid].state) == g.nodes[nid].traverser);
    if (is_trav && g.hand_node_counts[g.nodes[nid].hand_idx] < g.max_nodes_per_hand) {
      expand_traverser_node(g, nid, row, trav_feats_store);
      continue;
    }
    if (!is_trav) record_strategy_sample(res, row);
    expand_sampled_node(g, nid, row, wave_rng);
  }
}

bool expand_wave_frontier(const std::vector<DealData>& deals, std::vector<TreeNode>& nodes,
                          std::vector<int32_t>& hand_node_counts, std::vector<int32_t>& frontier,
                          std::vector<int32_t>& next_frontier, WaveBuffers& wave, std::vector<float>& trav_feats_store,
                          BatchResult* res, int32_t max_nodes_per_hand, int32_t chance_branches,
                          Xoshiro256PlusPlus& wave_rng, InferCallback infer_cb) {
  TreeGrowth g{deals, nodes, hand_node_counts, next_frontier, max_nodes_per_hand, chance_branches};
  while (!frontier.empty()) {
    settle_terminal_nodes(frontier, nodes, wave.active_ids);
    const int32_t n_act = static_cast<int32_t>(wave.active_ids.size());
    if (n_act == 0) break;
    encode_wave(deals, nodes, wave);
    if (infer_cb(n_act, wave.feats.data(), wave.masks.data(), wave.probs.data()) != 0) { return false; }
    next_frontier.clear();
    expand_wave_nodes(g, wave, trav_feats_store, res, wave_rng);
    frontier.swap(next_frontier);
  }
  return true;
}

void backup_wave_values(std::vector<TreeNode>& nodes, const std::vector<float>& trav_feats_store, BatchResult* res) {
  for (int32_t nid = static_cast<int32_t>(nodes.size()) - 1; nid >= 0; --nid) {
    TreeNode& tn = nodes[nid];
    if (is_terminal(tn.state)) continue;
    if (std::holds_alternative<Unexpanded>(tn.expansion)) std::abort();
    if (const auto* te = std::get_if<TraverserExpansion>(&tn.expansion)) {
      float action_vals[NUM_ACTIONS] = {0};
      float node_val = 0.0f;
      for (int j = 0; j < te->child_count; ++j) {
        const int a = te->child_actions[j];
        const float va = nodes[te->child_start + j].value;
        action_vals[a] = va;
        node_val += te->probs[a] * va;
      }
      tn.value = node_val;

      float regrets[NUM_ACTIONS] = {0};
      for (int j = 0; j < te->child_count; ++j) {
        const int a = te->child_actions[j];
        regrets[a] = action_vals[a] - node_val;
      }
      const float* f_ptr = trav_feats_store.data() + (static_cast<size_t>(te->feat_offset) * FEATURE_DIM);
      res->adv_feats.insert(res->adv_feats.end(), f_ptr, f_ptr + FEATURE_DIM);
      res->adv_masks.insert(res->adv_masks.end(), te->mask, te->mask + NUM_ACTIONS);
      res->adv_regrets.insert(res->adv_regrets.end(), regrets, regrets + NUM_ACTIONS);
      res->adv_count++;
    } else if (const auto* ce = std::get_if<ChanceExpansion>(&tn.expansion)) {
      tn.value = 0.5f * (nodes[ce->child0].value + nodes[ce->child1].value);
    } else {
      const auto& se = std::get<SampledExpansion>(tn.expansion);
      tn.value = nodes[se.child_id].value;
    }
  }
}

}  // namespace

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

bool run_traversals_impl(const TraversalParams& params, InferCallback infer_cb, WaveCallback wave_cb, BatchResult& res,
                         int64_t& total_adv, int64_t& total_strat) {
  const auto [num_traversals, batch_size, stack_mode, min_stack_bb, max_stack_bb, max_nodes_per_hand, chance_branches,
              turn_chance_branches, open_limp_pct, sizing_jitter_pct, seed] = params;
  constexpr float MAX_STACK_BB = static_cast<float>(INT32_MAX / (16 * BIG_BLIND));
  if (num_traversals < 0 || batch_size <= 0 || max_nodes_per_hand <= 0 || chance_branches < 1 ||
      chance_branches > MAX_BOARDS || turn_chance_branches < 1 || turn_chance_branches > MAX_BOARDS ||
      open_limp_pct < 0 || open_limp_pct > 100 || sizing_jitter_pct < 0 || sizing_jitter_pct > 100 ||
      (stack_mode != 0 && stack_mode != 1) || infer_cb == nullptr || !std::isfinite(min_stack_bb) ||
      !std::isfinite(max_stack_bb) || min_stack_bb <= 0.0f || min_stack_bb > max_stack_bb ||
      max_stack_bb > MAX_STACK_BB) {
    return false;
  }
  const StackMode mode = (stack_mode == 0) ? StackMode::Fixed : StackMode::Variable;

  const float log_min = std::log(min_stack_bb);
  const float log_max = std::log(max_stack_bb);

  int32_t hand_offset = 0;
  int32_t deal_offset = 0;
  int32_t remaining = num_traversals;
  total_adv = 0;
  total_strat = 0;

  std::vector<DealData> deals;
  std::vector<TreeNode> nodes;
  std::vector<int32_t> hand_node_counts;
  std::vector<int32_t> frontier;
  std::vector<int32_t> next_frontier;
  WaveBuffers wave;
  std::vector<float> trav_feats_store;

  while (remaining > 0) {
    const int32_t cur_b = std::min(batch_size, remaining);
    remaining -= cur_b;

    const int32_t num_deals = (cur_b + NUM_SEATS - 1) / NUM_SEATS;
    deals.resize(num_deals);
    nodes.clear();
    nodes.reserve(static_cast<size_t>(cur_b) * 64);
    hand_node_counts.assign(cur_b, 1);
    trav_feats_store.clear();

    deal_and_evaluate_batch(deals, num_deals, deal_offset, chance_branches, turn_chance_branches, open_limp_pct,
                            sizing_jitter_pct, seed, mode, log_min, log_max);
    deal_offset += num_deals;

    nodes.resize(cur_b);
    frontier.resize(cur_b);
    for (int32_t i = 0; i < cur_b; ++i) {
      const int32_t d_idx = i / NUM_SEATS;
      TreeNode& tn = nodes[i];
      tn.hand_idx = i;
      tn.traverser = static_cast<int8_t>((hand_offset + i) % NUM_SEATS);
      tn.value = 0.0f;
      tn.expansion = Unexpanded{};
      init_root_state(tn.state, deals[d_idx], d_idx);
      frontier[i] = i;
    }

    Xoshiro256PlusPlus wave_rng(seed ^ (static_cast<uint64_t>(hand_offset + 7919) * 0xbf58476d1ce4e5b9ULL));
    hand_offset += cur_b;

    if (!expand_wave_frontier(deals, nodes, hand_node_counts, frontier, next_frontier, wave, trav_feats_store, &res,
                              max_nodes_per_hand, chance_branches, wave_rng, infer_cb)) {
      return false;
    }

    res.nodes_visited += static_cast<int64_t>(nodes.size());
    backup_wave_values(nodes, trav_feats_store, &res);
    if (wave_cb != nullptr) {
      if (wave_cb(res.adv_count, res.adv_feats.data(), res.adv_masks.data(), res.adv_regrets.data(), res.strat_count,
                  res.strat_feats.data(), res.strat_masks.data(), res.strat_probs.data()) != 0) {
        return false;
      }
      total_adv += res.adv_count;
      total_strat += res.strat_count;
      res.adv_count = 0;
      res.strat_count = 0;
      res.adv_feats.clear();
      res.adv_masks.clear();
      res.adv_regrets.clear();
      res.strat_feats.clear();
      res.strat_masks.clear();
      res.strat_probs.clear();
    }
  }
  if (wave_cb == nullptr) {
    total_adv = res.adv_count;
    total_strat = res.strat_count;
  }
  return true;
}

int64_t traversal_params_size_c() { return sizeof(TraversalParams); }

void* run_traversals_c(const TraversalParams* params, InferCallback infer_cb) {
  if (params == nullptr) return nullptr;
  auto res = std::make_unique<BatchResult>();
  int64_t total_adv = 0;
  int64_t total_strat = 0;
  if (!run_traversals_impl(*params, infer_cb, nullptr, *res, total_adv, total_strat)) return nullptr;
  return res.release();
}

int32_t stream_traversals_c(const TraversalParams* params, InferCallback infer_cb, WaveCallback wave_cb,
                            int64_t* out_nodes, int64_t* out_adv_n, int64_t* out_strat_n) {
  if (params == nullptr || wave_cb == nullptr || out_nodes == nullptr || out_adv_n == nullptr ||
      out_strat_n == nullptr) {
    return 1;
  }
  BatchResult wave_res{};
  int64_t total_adv = 0;
  int64_t total_strat = 0;
  if (!run_traversals_impl(*params, infer_cb, wave_cb, wave_res, total_adv, total_strat)) return 1;
  *out_nodes = wave_res.nodes_visited;
  *out_adv_n = total_adv;
  *out_strat_n = total_strat;
  return 0;
}

void get_batch_result_c(void* handle, int64_t* out_nodes, int64_t* out_adv_n, const float** out_adv_feats,
                        const uint8_t** out_adv_masks, const float** out_adv_regrets, int64_t* out_strat_n,
                        const float** out_strat_feats, const uint8_t** out_strat_masks, const float** out_strat_probs) {
  auto* res = static_cast<BatchResult*>(handle);
  *out_nodes = res->nodes_visited;
  *out_adv_n = res->adv_count;
  *out_adv_feats = res->adv_feats.data();
  *out_adv_masks = res->adv_masks.data();
  *out_adv_regrets = res->adv_regrets.data();
  *out_strat_n = res->strat_count;
  *out_strat_feats = res->strat_feats.data();
  *out_strat_masks = res->strat_masks.data();
  *out_strat_probs = res->strat_probs.data();
}

void free_batch_result_c(void* handle) { std::unique_ptr<BatchResult>(static_cast<BatchResult*>(handle)); }

}  // extern "C"
