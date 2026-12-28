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

// Columns of a Python TableBatch, with MAX_SEATS, MAX_PAID_PLACES and MAX_OTHER_PLAYERS values
// per table in the last three. Cash games have no first prize.
struct Tables {
  const int32_t* num_seats;
  const int32_t* buttons;
  const int32_t* stacks;
  const double* prizes;
  const int32_t* others;
  const uint64_t* seeds;
};

inline bool valid_table_mix(const TableMix& mix) {
  return mix.hu_pct >= 0 && mix.shorthanded_pct >= 0 && mix.hu_pct + mix.shorthanded_pct <= 100;
}

void deal_and_evaluate_batch(std::vector<DealData>& deals, int32_t num_deals, int32_t deal_offset,
                             int32_t chance_branches, int32_t turn_chance_branches, int32_t open_limp_pct,
                             int32_t sizing_jitter_pct, const TableMix& mix, uint64_t seed, StackMode stack_mode,
                             double log_min, double log_max);

void deal_at_tables(std::vector<DealData>& deals, const Tables& tables);

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_DEAL_HPP
