#ifndef DEEPCFR_NATIVE_PRIZE_EQUITY_HPP
#define DEEPCFR_NATIVE_PRIZE_EQUITY_HPP

#include <array>
#include <cstdint>

#include "poker.hpp"

namespace fast_trav {

constexpr int MAX_PAID_PLACES = 8;
constexpr int MAX_OTHER_PLAYERS = 64;

// Mirrors deepcfr/games/icm.py, which explains the model.
class PrizeStakes {
 public:
  using Stacks = std::array<double, MAX_SEATS>;

  // `prizes` holds MAX_PAID_PLACES shares and `others` MAX_OTHER_PLAYERS stacks, padded with zeros.
  PrizeStakes(const double* prizes, const int32_t* others, const int32_t* table_stacks);

  // Value gained by each seat if the hand leaves it with `after`, in chips of average value.
  Stacks gains(const Stacks& after) const;
  void pressure(float (&out)[MAX_SEATS][2]) const;

 private:
  static constexpr int NODES = 64;
  using Curve = std::array<double, NODES>;
  using PlaceCurves = std::array<Curve, MAX_PAID_PLACES>;

  double prize(int place) const { return place < MAX_PAID_PLACES ? prizes_[place] : 0.0; }
  Stacks equities(const Stacks& stacks) const;
  Stacks values(const Stacks& after) const;

  Stacks before_{};
  std::array<double, MAX_PAID_PLACES> prizes_{};
  int num_others_ = 0;
  double chips_per_prize_ = 0.0;
  Curve times_{};
  double log_step_ = 0.0;
  PlaceCurves others_ahead_{};
  Stacks value_before_{};
};

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_PRIZE_EQUITY_HPP
