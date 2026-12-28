#include "prize_equity.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <numeric>

#include "poker.hpp"

namespace fast_trav {
namespace {

constexpr double EARLIEST = 1e-5;
constexpr double LATEST = 30.0;

template <typename Curve>
Curve chance_rung(double stack, const Curve& times) {
  Curve rung{};
  for (size_t t = 0; t < rung.size(); ++t) rung[t] = -std::expm1(-stack * times[t]);
  return rung;
}

template <typename PlaceCurves, typename Curve>
void add_player_ahead(PlaceCurves& ahead, const Curve& rung) {
  for (size_t place = ahead.size() - 1; place > 0; --place) {
    for (size_t t = 0; t < rung.size(); ++t) ahead[place][t] += rung[t] * (ahead[place - 1][t] - ahead[place][t]);
  }
  for (size_t t = 0; t < rung.size(); ++t) ahead[0][t] *= 1.0 - rung[t];
}

template <typename PlaceCurves, typename Curve>
void maybe_lose_a_place(PlaceCurves& prizes, const Curve& rung) {
  for (size_t place = 0; place + 1 < prizes.size(); ++place) {
    for (size_t t = 0; t < rung.size(); ++t) prizes[place][t] += rung[t] * (prizes[place + 1][t] - prizes[place][t]);
  }
  for (size_t t = 0; t < rung.size(); ++t) prizes.back()[t] *= 1.0 - rung[t];
}

template <typename PlaceCurves>
typename PlaceCurves::value_type expected_prize(const PlaceCurves& ahead, const PlaceCurves& prizes) {
  typename PlaceCurves::value_type expected{};
  for (size_t place = 0; place < ahead.size(); ++place) {
    for (size_t t = 0; t < expected.size(); ++t) expected[t] += ahead[place][t] * prizes[place][t];
  }
  return expected;
}

}  // namespace

PrizeStakes::PrizeStakes(const double* prizes, const int32_t* others, const int32_t* table_stacks) {
  std::copy_n(table_stacks, MAX_SEATS, before_.begin());
  std::copy_n(prizes, MAX_PAID_PLACES, prizes_.begin());
  while (num_others_ < MAX_OTHER_PLAYERS && others[num_others_] > 0) ++num_others_;
  const int players = num_others_ + static_cast<int>(std::count_if(before_.begin(), before_.end(),
                                                                   [](double stack) { return stack > 0.0; }));
  const double guaranteed = prize(players - 1);
  for (int place = 0; place < MAX_PAID_PLACES; ++place) {
    prizes_[place] = place < players ? prizes_[place] - guaranteed : 0.0;
  }
  const double chips =
      std::accumulate(before_.begin(), before_.end(), std::accumulate(others, others + num_others_, 0.0));
  chips_per_prize_ = chips / std::accumulate(prizes_.begin(), prizes_.end(), 0.0);
  const double start = std::log(EARLIEST / chips);
  log_step_ = (std::log(LATEST) - start) / (NODES - 1);
  for (int t = 0; t < NODES; ++t) times_[t] = std::exp(start + (t * log_step_));
  others_ahead_[0].fill(1.0);
  for (int i = 0; i < num_others_; ++i) add_player_ahead(others_ahead_, chance_rung(others[i], times_));
  value_before_ = values(before_);
}

PrizeStakes::Stacks PrizeStakes::equities(const Stacks& stacks) const {
  std::array<Curve, MAX_SEATS> rung{};
  std::array<PlaceCurves, MAX_SEATS> prize_after{};
  PlaceCurves prize_curves{};
  for (int place = 0; place < MAX_PAID_PLACES; ++place) prize_curves[place].fill(prizes_[place]);
  for (int s = MAX_SEATS - 1; s >= 0; --s) {
    rung[s] = chance_rung(stacks[s], times_);
    prize_after[s] = prize_curves;
    maybe_lose_a_place(prize_curves, rung[s]);
  }
  Stacks equity{};
  PlaceCurves ahead = others_ahead_;
  for (int s = 0; s < MAX_SEATS; ++s) {
    const Curve prize_at = expected_prize(ahead, prize_after[s]);
    double integral = 0.0;
    for (int t = 0; t < NODES; ++t) {
      const double weight = t == 0 || t == NODES - 1 ? 0.5 : 1.0;
      integral += weight * stacks[s] * times_[t] * (1.0 - rung[s][t]) * prize_at[t];
    }
    equity[s] = (prizes_[0] * rung[s][0]) + (integral * log_step_);
    add_player_ahead(ahead, rung[s]);
  }
  return equity;
}

PrizeStakes::Stacks PrizeStakes::values(const Stacks& after) const {
  Stacks value = equities(after);
  std::array<int, MAX_SEATS> by_stack{};
  std::iota(by_stack.begin(), by_stack.end(), 0);
  std::stable_sort(by_stack.begin(), by_stack.end(), [&](int a, int b) { return before_[a] > before_[b]; });
  int place = num_others_;
  for (const double stack : after) place += stack > 0.0 ? 1 : 0;
  for (const int s : by_stack) {
    if (before_[s] > 0.0 && after[s] <= 0.0) value[s] = prize(place++);
    value[s] *= chips_per_prize_;
  }
  return value;
}

PrizeStakes::Stacks PrizeStakes::gains(const Stacks& after) const {
  Stacks gain = values(after);
  for (int s = 0; s < MAX_SEATS; ++s) gain[s] -= value_before_[s];
  return gain;
}

void PrizeStakes::pressure(float (&out)[MAX_SEATS][2]) const {
  const double table_chips = std::accumulate(before_.begin(), before_.end(), 0.0);
  for (int s = 0; s < MAX_SEATS; ++s) {
    if (before_[s] <= 0.0) continue;
    const double tablemates = table_chips - before_[s];
    const double won = std::min(before_[s], tablemates / 2.0);
    Stacks after = before_;
    for (double& stack : after) stack *= 1.0 - (won / tablemates);
    after[s] = before_[s] + won;
    out[s][0] = static_cast<float>(std::log(value_before_[s] / before_[s]));
    out[s][1] = static_cast<float>(std::log(gains(after)[s] / won));
  }
}

}  // namespace fast_trav
