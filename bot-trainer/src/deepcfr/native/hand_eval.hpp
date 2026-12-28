#ifndef DEEPCFR_NATIVE_HAND_EVAL_HPP
#define DEEPCFR_NATIVE_HAND_EVAL_HPP

#include <cstdint>

#include "poker.hpp"

namespace fast_trav {

constexpr int CAT_HIGH_CARD = 0;
constexpr int CAT_ONE_PAIR = 1;
constexpr int CAT_TWO_PAIR = 2;
constexpr int CAT_THREE_OF_A_KIND = 3;
constexpr int CAT_STRAIGHT = 4;
constexpr int CAT_FLUSH = 5;
constexpr int CAT_FULL_HOUSE = 6;
constexpr int CAT_FOUR_OF_A_KIND = 7;
constexpr int CAT_STRAIGHT_FLUSH = 8;

int32_t eval_hand_5to7(const int32_t* cards, int k);
float compute_single_hand_strength_pct(int32_t c0, int32_t c1, const int32_t* vis_board, int vis);
void compute_board_hs_all_seats(const int32_t hole[MAX_SEATS][2], int num_seats, const int32_t* vis_board, int vis,
                                float out_hs[MAX_SEATS]);
int straight_high_rank(int rank_mask);
int longest_straight_window(int rank_mask);

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_HAND_EVAL_HPP
