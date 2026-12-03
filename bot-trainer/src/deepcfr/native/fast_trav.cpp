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

#include "deal.hpp"
#include "features.hpp"
#include "hand_eval.hpp"
#include "hand_rules.hpp"
#include "hand_state.hpp"
#include "poker.hpp"
#include "rng.hpp"

namespace fast_trav {
namespace {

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

}  // namespace fast_trav
