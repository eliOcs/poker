#ifndef DEEPCFR_NATIVE_FEATURES_HPP
#define DEEPCFR_NATIVE_FEATURES_HPP

#include <cstdint>

#include "hand_state.hpp"
#include "poker.hpp"

namespace fast_trav {

constexpr int HIST_FEAT_DIM = 7;
constexpr int POSTFLOP_EXTRA_OFFSET = 7 + 25 + 46 + (NUM_ACTIONS * 2) + (HIST_SLOTS * HIST_FEAT_DIM);
constexpr int POSTFLOP_EXTRA_DIM = 9;
constexpr int V6_EXTRA_OFFSET = POSTFLOP_EXTRA_OFFSET + POSTFLOP_EXTRA_DIM;
constexpr int V6_EXTRA_DIM = 6;
constexpr int FEATURE_DIM = V6_EXTRA_OFFSET + V6_EXTRA_DIM;
constexpr int SEAT_FEAT_DIM = 4;
constexpr int FULL_RING_EXTRA_SEATS = FULL_RING_SEATS - SIX_MAX_SEATS;
constexpr int FULL_RING_EXTRA_DIM = FULL_RING_EXTRA_SEATS * (1 + SEAT_FEAT_DIM);

void encode_state_vec(const HandState& st, const DealData& deal, const uint8_t mask[NUM_ACTIONS],
                      const int32_t amounts[NUM_ACTIONS], float* out);
// Describes the seats beyond the six that encode_state_vec covers.
void encode_full_ring_seats(const HandState& st, const DealData& deal, float out[FULL_RING_EXTRA_DIM]);

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_FEATURES_HPP
