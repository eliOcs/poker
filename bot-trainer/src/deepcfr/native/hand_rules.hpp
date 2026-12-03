#ifndef DEEPCFR_NATIVE_HAND_RULES_HPP
#define DEEPCFR_NATIVE_HAND_RULES_HPP

#include <cstdint>

#include "hand_state.hpp"
#include "poker.hpp"

namespace fast_trav {

void init_root_state(HandState& st, const DealData& deal, int deal_idx);
void compute_legal_actions(const HandState& st, const DealData& deal, uint8_t mask[NUM_ACTIONS],
                           int32_t amounts[NUM_ACTIONS]);
void apply_abstract_action(HandState& st, const DealData& deal, AbstractAction act, const int32_t amounts[NUM_ACTIONS]);

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_HAND_RULES_HPP
