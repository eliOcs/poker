#ifndef DEEPCFR_NATIVE_HAND_STATE_HPP
#define DEEPCFR_NATIVE_HAND_STATE_HPP

#include <array>
#include <cstdint>
#include <cstdlib>
#include <optional>
#include <variant>

#include "poker.hpp"

namespace fast_trav {

constexpr int HIST_SLOTS = 16;

enum class Street : uint8_t {
  Preflop = 0,
  Flop = 1,
  Turn = 2,
  River = 3,
};

inline int street_index(Street s) {
  switch (s) {
    case Street::Preflop: return 0;
    case Street::Flop: return 1;
    case Street::Turn: return 2;
    case Street::River: return 3;
  }
  std::abort();
}

inline Street next_street(Street s) {
  switch (s) {
    case Street::Preflop: return Street::Flop;
    case Street::Flop: return Street::Turn;
    case Street::Turn: return Street::River;
    case Street::River: std::abort();
  }
  std::abort();
}

constexpr std::array<int, 4> VISIBLE_BOARD_CARDS = {0, 3, 4, 5};

inline int visible_board_cards(Street s) { return VISIBLE_BOARD_CARDS[street_index(s)]; }

struct FoldActionRec {};

struct CallActionRec {
  float amount_bb;
  float pot_ratio;
};

struct RaiseActionRec {
  float amount_bb;
  float pot_ratio;
  bool is_all_in;
};

using ActionPayload = std::variant<FoldActionRec, CallActionRec, RaiseActionRec>;

struct ActionRec {
  int8_t seat = 0;
  Street street = Street::Preflop;
  ActionPayload payload = FoldActionRec{};
};

constexpr int MAX_BOARDS = 2;

struct DealSizing {
  float pf_open_small_bb = 2.5f;
  float pf_open_pot_mult = 1.0f;
  float pf_3bet_small_mult = 3.0f;
  float pf_3bet_large_mult = 4.2f;
  float pf_4bet_small_mult = 2.4f;
  float flop_frac[3] = {0.33f, 0.75f, 1.50f};
  float turn_frac[3] = {0.40f, 0.85f, 1.50f};
  float river_frac[3] = {0.40f, 0.85f, 1.50f};
};

struct RiverRunout {
  int32_t card = 0;
  int32_t hand_ranks[NUM_SEATS] = {0, 0, 0, 0, 0, 0};
  int32_t board_score = 0;
  float hs[NUM_SEATS] = {0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f};
};

struct BoardRunouts {
  RiverRunout primary{};
  std::optional<RiverRunout> alternate;
};

struct DealData {
  int32_t hole[NUM_SEATS][2]{};
  int32_t board[MAX_BOARDS][5]{};
  int32_t rem_deck[MAX_BOARDS][40]{};
  float hs_flop_turn[MAX_BOARDS][NUM_SEATS][2]{};
  BoardRunouts rivers[MAX_BOARDS];
  int32_t initial_stacks[NUM_SEATS]{};
  int32_t button{};
  uint64_t seed{};
  bool allow_non_sb_open_limp{};
  DealSizing sizing;
};

struct ActivePhase {
  int8_t acting_seat = 0;
};

struct TerminalPhase {
  float payoffs_bb[NUM_SEATS] = {0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f};
};

using HandPhase = std::variant<ActivePhase, TerminalPhase>;

struct ActiveSeat {
  int32_t stack;
  explicit ActiveSeat(int32_t chips) : stack(chips) {
    if (chips <= 0) std::abort();
  }
};

struct AllInSeat {};

struct FoldedSeat {
  int32_t stack;
  explicit FoldedSeat(int32_t chips = 0) : stack(chips) {
    if (chips < 0) std::abort();
  }
};

using SeatState = std::variant<ActiveSeat, AllInSeat, FoldedSeat>;

inline int32_t seat_stack(const SeatState& seat) {
  if (const auto* active = std::get_if<ActiveSeat>(&seat)) return active->stack;
  if (const auto* folded = std::get_if<FoldedSeat>(&seat)) return folded->stack;
  return 0;
}

inline bool is_active_seat(const SeatState& seat) { return std::holds_alternative<ActiveSeat>(seat); }

inline bool is_all_in_seat(const SeatState& seat) { return std::holds_alternative<AllInSeat>(seat); }

inline bool is_folded_seat(const SeatState& seat) { return std::holds_alternative<FoldedSeat>(seat); }

inline SeatState deduct_chips(const ActiveSeat& seat, int32_t paid) {
  if (paid < 0 || paid > seat.stack) std::abort();
  const int32_t rem = seat.stack - paid;
  if (rem == 0) return AllInSeat{};
  return ActiveSeat{rem};
}

struct NoAggressor {};

struct PostflopOnlyAggressor {
  int8_t last;
};

struct WithPreflopAggressor {
  int8_t preflop;
  int8_t last;
};

using AggressorState = std::variant<NoAggressor, PostflopOnlyAggressor, WithPreflopAggressor>;

inline AggressorState record_raise_aggressor(const AggressorState& aggressors, Street street, int8_t seat) {
  if (street == Street::Preflop) return WithPreflopAggressor{seat, seat};
  if (const auto* wp = std::get_if<WithPreflopAggressor>(&aggressors)) {
    return WithPreflopAggressor{wp->preflop, seat};
  }
  return PostflopOnlyAggressor{seat};
}

struct HandState {
  int32_t deal_idx{};
  uint8_t board_idx = 0;
  RiverRunout river{};
  SeatState seats[NUM_SEATS] = {
      FoldedSeat{0}, FoldedSeat{0}, FoldedSeat{0}, FoldedSeat{0}, FoldedSeat{0}, FoldedSeat{0},
  };
  int32_t street_bets[NUM_SEATS]{};
  int32_t total_bets[NUM_SEATS]{};
  int32_t acted_at_bet[NUM_SEATS]{};
  uint8_t has_acted_mask{};
  Street street = Street::Preflop;
  int8_t raises_this_street{};
  int32_t pot{};
  int32_t current_bet{};
  int32_t last_raise_size{};
  HandPhase phase;
  ActionRec hist[HIST_SLOTS];
  uint8_t hist_count{};
  AggressorState aggressors = NoAggressor{};
  int8_t sb_seat = 1;
  bool has_preflop_call = false;
  bool allow_non_sb_open_limp = false;
};

inline bool is_terminal(const HandState& st) { return std::holds_alternative<TerminalPhase>(st.phase); }

inline int acting_seat(const HandState& st) { return std::get<ActivePhase>(st.phase).acting_seat; }

inline const TerminalPhase& terminal_phase(const HandState& st) { return std::get<TerminalPhase>(st.phase); }

inline bool bit_get(uint8_t m, int i) { return ((m >> i) & 1) != 0; }
inline void bit_set(uint8_t& m, int i) { m |= static_cast<uint8_t>(1u << i); }

inline bool can_reopen(const HandState& st, int s) {
  if (!bit_get(st.has_acted_mask, s)) return true;
  return (st.current_bet - st.acted_at_bet[s]) >= BIG_BLIND && (st.current_bet > st.acted_at_bet[s]);
}

inline int count_live(const HandState& st) {
  int c = 0;
  for (const auto& seat : st.seats)
    if (!is_folded_seat(seat)) ++c;
  return c;
}

inline int count_can_act(const HandState& st) {
  int c = 0;
  for (const auto& seat : st.seats) {
    if (is_active_seat(seat)) ++c;
  }
  return c;
}

inline int find_next_actor(const HandState& st, int after_seat) {
  for (int off = 1; off <= NUM_SEATS; ++off) {
    const int s = (after_seat + off) % NUM_SEATS;
    if (!is_active_seat(st.seats[s])) continue;
    if (!bit_get(st.has_acted_mask, s) || st.street_bets[s] < st.current_bet) return s;
  }
  return -1;
}

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_HAND_STATE_HPP
