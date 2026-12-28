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

// Shares of heads-up and 3-5 player tables; the remaining tables seat six.
struct TableMix {
  int32_t hu_pct;
  int32_t shorthanded_pct;
};

// Columns of a Python TableBatch: `stacks` holds MAX_SEATS chip counts per table.
struct Tables {
  const int32_t* num_seats;
  const int32_t* buttons;
  const int32_t* stacks;
};

inline bool valid_table_mix(const TableMix& mix) {
  return mix.hu_pct >= 0 && mix.shorthanded_pct >= 0 && mix.hu_pct + mix.shorthanded_pct <= 100;
}

void deal_and_evaluate_batch(std::vector<DealData>& deals, int32_t num_deals, int32_t deal_offset,
                             int32_t chance_branches, int32_t turn_chance_branches, int32_t open_limp_pct,
                             int32_t sizing_jitter_pct, const TableMix& mix, uint64_t seed, StackMode stack_mode,
                             double log_min, double log_max);

void deal_at_tables(std::vector<DealData>& deals, const Tables& tables, uint64_t seed);

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_DEAL_HPP
