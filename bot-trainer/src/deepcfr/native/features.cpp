#include "features.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <variant>

#include "hand_eval.hpp"
#include "hand_state.hpp"
#include "poker.hpp"

namespace fast_trav {
namespace {

constexpr float LOG_SCALE = 5.0f;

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

inline int highest_unseen_card_of_suit(const uint8_t on_board[52], int suit) {
  int best = suit;
  for (int r = 12; r >= 0; --r) {
    const int cid = (r << 2) | suit;
    if (on_board[cid] == 0u) {
      best = cid;
      break;
    }
  }
  return best;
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
    if (straight_high_rank(present_mask | (1 << cand)) > 0) outs++;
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
  const int hero_ord = (hero - deal.button - 1 + st.num_seats) % st.num_seats;
  for (int i = 0; i < st.num_seats; ++i) {
    if (is_folded_seat(st.seats[i])) continue;
    t.live++;
    if (is_active_seat(st.seats[i])) t.can_act++;
    if (i == hero) continue;
    t.max_opp_stack = std::max(seat_stack(st.seats[i]), t.max_opp_stack);
    t.live_opps++;
    const int ord = (i - deal.button - 1 + st.num_seats) % st.num_seats;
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
  out[50] = t.live / static_cast<float>(SIX_MAX_SEATS);
  out[51] = t.can_act / static_cast<float>(SIX_MAX_SEATS);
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

void encode_seat(const HandState& st, int seat, float* out) {
  const float bb = static_cast<float>(BIG_BLIND);
  out[0] = log_bb(seat_stack(st.seats[seat]) / bb);
  out[1] = log_bb(st.street_bets[seat] / bb);
  out[2] = is_folded_seat(st.seats[seat]) ? 0.0f : 1.0f;
  out[3] = is_all_in_seat(st.seats[seat]) ? 1.0f : 0.0f;
}

void encode_seats(const HandState& st, int hero, int first_offset, int end_offset, float* out) {
  for (int k = first_offset; k < end_offset; ++k) {
    encode_seat(st, (hero + k) % st.num_seats, out);
    out += SEAT_FEAT_DIM;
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

void encode_history_record(const ActionRec& rec, int hero, int num_seats, float* rec_out) {
  const int rel_actor = (rec.seat - hero + num_seats) % num_seats;
  rec_out[0] = rel_actor / static_cast<float>(num_seats - 1);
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
    encode_history_record(st.hist[(start_idx + idx) % HIST_SLOTS], hero, st.num_seats,
                          out + 94 + (static_cast<ptrdiff_t>(idx) * HIST_FEAT_DIM));
  }
}

}  // namespace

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
  const int position = (hero - deal.button + st.num_seats) % st.num_seats;
  if (position < SIX_MAX_SEATS) out[36 + position] = 1.0f;

  const TableCounts table = count_table(st, deal, hero);
  encode_bet_context(st, deal, hero, table, out);
  encode_equity_features(hole, vis, table.live_opps, out);
  encode_aggressor_flags(st, hero, out);
  int dealt_players = 0;
  for (const int32_t stack : deal.initial_stacks) {
    if (stack > 0) dealt_players++;
  }
  out[V6_EXTRA_OFFSET + 5] = static_cast<float>(SIX_MAX_SEATS - dealt_players) / static_cast<float>(SIX_MAX_SEATS - 2);
  encode_seats(st, hero, 0, SIX_MAX_SEATS, out + 54);
  encode_legal_action_features(mask, amounts, out);
  encode_history(st, hero, out);
}

void encode_full_ring_seats(const HandState& st, const DealData& deal, float out[FULL_RING_EXTRA_DIM]) {
  const int hero = acting_seat(st);
  const int position = (hero - deal.button + st.num_seats) % st.num_seats;
  std::fill_n(out, FULL_RING_EXTRA_DIM, 0.0f);
  if (position >= SIX_MAX_SEATS) out[position - SIX_MAX_SEATS] = 1.0f;
  encode_seats(st, hero, SIX_MAX_SEATS, st.num_seats, out + FULL_RING_EXTRA_SEATS);
}

}  // namespace fast_trav
