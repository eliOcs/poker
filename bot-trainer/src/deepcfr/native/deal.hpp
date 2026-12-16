#ifndef DEEPCFR_NATIVE_DEAL_HPP
#define DEEPCFR_NATIVE_DEAL_HPP

#include <cstdint>
#include <vector>

#include "hand_state.hpp"

namespace fast_trav {

enum class StackMode : uint8_t {
  Fixed = 0,
  Variable = 1,
};

void deal_and_evaluate_batch(std::vector<DealData>& deals, int32_t num_deals, int32_t deal_offset,
                             int32_t chance_branches, int32_t turn_chance_branches, int32_t open_limp_pct,
                             int32_t sizing_jitter_pct, int32_t hu_pct, int32_t shorthanded_pct, uint64_t seed,
                             StackMode stack_mode, double log_min, double log_max);

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_DEAL_HPP
