#ifndef DEEPCFR_NATIVE_TRAVERSAL_HPP
#define DEEPCFR_NATIVE_TRAVERSAL_HPP

#include <cstdint>

namespace fast_trav {

using InferCallback = int32_t (*)(int32_t n, const float* feats, const uint8_t* masks, float* probs);
using WaveCallback = int32_t (*)(int64_t adv_n, const float* adv_feats, const uint8_t* adv_masks,
                                 const float* adv_regrets, int64_t strat_n, const float* strat_feats,
                                 const uint8_t* strat_masks, const float* strat_probs, float mean_root_bb);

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
  int32_t hu_pct;
  int32_t shorthanded_pct;
  uint64_t seed;
  int32_t on_policy;
  int32_t single_opponent;
  InferCallback frozen;
};

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_TRAVERSAL_HPP
