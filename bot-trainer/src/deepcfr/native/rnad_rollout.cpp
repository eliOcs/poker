#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <variant>
#include <vector>

#include "deal.hpp"
#include "features.hpp"
#include "hand_rules.hpp"
#include "hand_state.hpp"
#include "poker.hpp"

namespace fast_trav {
namespace {

using RnadInferCallback = int32_t (*)(int32_t n, const int64_t* card_ids, const float* state_feats, const float* tokens,
                                      const uint8_t* pad_mask, const uint8_t* legal_mask, const int32_t* trajectory_ids,
                                      int32_t* out_actions, float* out_log_p, float* out_target_log_p,
                                      float* out_reg_log_p);

struct RnadRolloutParams {
  int32_t num_hands;
  float eta;
  Tables tables;
  float* payoffs_bb;
};

constexpr int NUM_CARD_IDS = 7;
constexpr int HISTORY_OFFSET = POSTFLOP_EXTRA_OFFSET - (HIST_SLOTS * HIST_FEAT_DIM);
constexpr int STATE_FEAT_DIM =
    (HISTORY_OFFSET - NUM_CARD_IDS) + (FEATURE_DIM - POSTFLOP_EXTRA_OFFSET) + FULL_RING_EXTRA_DIM + (2 * MAX_SEATS);
constexpr int MAX_ACTION_SEQ = 32;
constexpr int SIX_MAX_ACTION_TOKEN_DIM = 16;
constexpr int ACTION_TOKEN_DIM = SIX_MAX_ACTION_TOKEN_DIM + FULL_RING_EXTRA_SEATS;

template <typename T, int Width>
struct Column {
  std::vector<T> data;
  T* row(size_t i) { return data.data() + (i * Width); }
  void resize(size_t rows) { data.resize(rows * Width); }
};

struct RnadBatch {
  Column<int64_t, NUM_CARD_IDS> card_ids;
  Column<float, STATE_FEAT_DIM> state_feats;
  Column<float, MAX_ACTION_SEQ * ACTION_TOKEN_DIM> action_tokens;
  Column<uint8_t, MAX_ACTION_SEQ> action_pad_mask;
  Column<uint8_t, NUM_ACTIONS> legal_mask;
  Column<int32_t, 1> actions;
  Column<float, 1> behav_log_p;
  Column<float, 1> reg_log_p;
  Column<float, 1> rewards;
  Column<int32_t, 1> trajectory_ids;

  template <typename Fn>
  void for_each_column(Fn fn) {
    [&fn](auto&... column) { (fn(column), ...); }(card_ids, state_feats, action_tokens, action_pad_mask, legal_mask,
                                                  actions, behav_log_p, reg_log_p, rewards, trajectory_ids);
  }
};

struct RolloutHand {
  HandState state;
  int num_opponents = -1;
  int64_t last_step[MAX_SEATS] = {-1, -1, -1, -1, -1, -1, -1, -1, -1};
  int32_t raise_to[NUM_ACTIONS]{};
  float prize_pressure[MAX_SEATS][2]{};
  std::vector<ActionRec> history;
};

void encode_chips(int kind, float amount_bb, float pot_ratio, float* token) {
  token[kind] = 1.0f;
  token[14] = std::log1p(amount_bb) / 5.0f;
  token[15] = std::min(pot_ratio, 4.0f) / 4.0f;
}

void encode_action_token(const ActionRec& rec, int hero, int num_seats, float* token) {
  const int rel_seat = (rec.seat - hero + num_seats) % num_seats;
  token[rel_seat < SIX_MAX_SEATS ? rel_seat : SIX_MAX_ACTION_TOKEN_DIM + rel_seat - SIX_MAX_SEATS] = 1.0f;
  token[SIX_MAX_SEATS + street_index(rec.street)] = 1.0f;
  if (const auto* call = std::get_if<CallActionRec>(&rec.payload)) {
    encode_chips(11, call->amount_bb, call->pot_ratio, token);
  } else if (const auto* raise = std::get_if<RaiseActionRec>(&rec.payload)) {
    encode_chips(raise->is_all_in ? 13 : 12, raise->amount_bb, raise->pot_ratio, token);
  } else {
    token[10] = 1.0f;
  }
}

void encode_step(RolloutHand& hand, const DealData& deal, RnadBatch& batch, size_t row) {
  uint8_t* legal = batch.legal_mask.row(row);
  batch.trajectory_ids.data[row] = (hand.state.deal_idx * MAX_SEATS) + acting_seat(hand.state);
  compute_legal_actions(hand.state, deal, legal, hand.raise_to);
  float feats[FEATURE_DIM];
  encode_state_vec(hand.state, deal, legal, hand.raise_to, feats);
  std::copy_n(feats, NUM_CARD_IDS, batch.card_ids.row(row));
  float* extra = std::copy(feats + NUM_CARD_IDS, feats + HISTORY_OFFSET, batch.state_feats.row(row));
  extra = std::copy(feats + POSTFLOP_EXTRA_OFFSET, feats + FEATURE_DIM, extra);
  encode_full_ring_seats(hand.state, deal, extra);
  extra += FULL_RING_EXTRA_DIM;
  for (int k = 0; k < hand.state.num_seats; ++k) {
    extra = std::copy_n(hand.prize_pressure[(acting_seat(hand.state) + k) % hand.state.num_seats], 2, extra);
  }

  const size_t num_tokens = std::min<size_t>(hand.history.size(), MAX_ACTION_SEQ);
  const ActionRec* recent = hand.history.data() + (hand.history.size() - num_tokens);
  float* tokens = batch.action_tokens.row(row);
  for (size_t t = 0; t < num_tokens; ++t) {
    encode_action_token(recent[t], acting_seat(hand.state), hand.state.num_seats, tokens + (t * ACTION_TOKEN_DIM));
  }
  std::fill_n(batch.action_pad_mask.row(row) + num_tokens, MAX_ACTION_SEQ - num_tokens, uint8_t{1});
}

void apply_step(RolloutHand& hand, const DealData& deal, RnadBatch& batch, size_t row, float eta, float target_log_p) {
  const int actor = acting_seat(hand.state);
  const float kl_share = eta * (target_log_p - batch.reg_log_p.data[row]) / hand.num_opponents;
  for (int s = 0; s < hand.state.num_seats; ++s) {
    if (s != actor && hand.last_step[s] >= 0) batch.rewards.data[hand.last_step[s]] += kl_share;
  }
  hand.last_step[actor] = static_cast<int64_t>(row);
  apply_abstract_action(hand.state, deal, ALL_ABSTRACT_ACTIONS[batch.actions.data[row]], hand.raise_to);
  hand.history.push_back(hand.state.hist[(hand.state.hist_count - 1) % HIST_SLOTS]);
  if (!is_terminal(hand.state)) return;
  for (int s = 0; s < hand.state.num_seats; ++s) {
    if (hand.last_step[s] >= 0) batch.rewards.data[hand.last_step[s]] += terminal_phase(hand.state).payoffs_bb[s];
  }
}

bool play_hands(const std::vector<DealData>& deals, std::vector<RolloutHand>& hands, RnadBatch& batch, float eta,
                RnadInferCallback infer_cb) {
  std::vector<size_t> live(hands.size());
  for (size_t i = 0; i < live.size(); ++i) live[i] = i;
  std::vector<float> target_log_p;
  while (!live.empty()) {
    const size_t base = batch.actions.data.size();
    batch.for_each_column([&](auto& column) { column.resize(base + live.size()); });
    target_log_p.resize(live.size());
#pragma omp parallel for schedule(static)
    for (size_t i = 0; i < live.size(); ++i) encode_step(hands[live[i]], deals[live[i]], batch, base + i);
    if (infer_cb(static_cast<int32_t>(live.size()), batch.card_ids.row(base), batch.state_feats.row(base),
                 batch.action_tokens.row(base), batch.action_pad_mask.row(base), batch.legal_mask.row(base),
                 batch.trajectory_ids.row(base), batch.actions.row(base), batch.behav_log_p.row(base),
                 target_log_p.data(), batch.reg_log_p.row(base)) != 0) {
      return false;
    }
#pragma omp parallel for schedule(static)
    for (size_t i = 0; i < live.size(); ++i)
      apply_step(hands[live[i]], deals[live[i]], batch, base + i, eta, target_log_p[i]);
    live.erase(std::remove_if(live.begin(), live.end(), [&](size_t h) { return is_terminal(hands[h].state); }),
               live.end());
  }
  return true;
}

bool valid_rollout_params(const RnadRolloutParams& p) {
  return p.num_hands > 0 && p.num_hands <= INT32_MAX / MAX_SEATS && std::isfinite(p.eta);
}

}  // namespace

extern "C" {

void* run_rnad_rollout_c(const RnadRolloutParams* params, RnadInferCallback infer_cb, const void** out_columns,
                         int64_t* out_num_steps) {
  const RnadRolloutParams& p = *params;
  if (!valid_rollout_params(p)) return nullptr;
  std::vector<DealData> deals(p.num_hands);
  deal_at_tables(deals, p.tables);
  std::vector<RolloutHand> hands(deals.size());
  for (size_t i = 0; i < hands.size(); ++i) {
    init_root_state(hands[i].state, deals[i], static_cast<int>(i));
    for (const int32_t stack : deals[i].initial_stacks) hands[i].num_opponents += stack > 0 ? 1 : 0;
    if (const auto& stakes = deals[i].stakes) stakes->pressure(hands[i].prize_pressure);
  }
  auto batch = std::make_unique<RnadBatch>();
  if (!play_hands(deals, hands, *batch, p.eta, infer_cb)) return nullptr;
  for (size_t i = 0; i < hands.size(); ++i) {
    std::copy_n(terminal_phase(hands[i].state).payoffs_bb, MAX_SEATS, p.payoffs_bb + (i * MAX_SEATS));
  }
  *out_num_steps = static_cast<int64_t>(batch->actions.data.size());
  batch->for_each_column([&](auto& column) { *out_columns++ = column.data.data(); });
  return batch.release();
}

void free_rnad_rollout_c(void* handle) { std::unique_ptr<RnadBatch>(static_cast<RnadBatch*>(handle)); }

}  // extern "C"

}  // namespace fast_trav
