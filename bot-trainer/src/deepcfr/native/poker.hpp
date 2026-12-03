#ifndef DEEPCFR_NATIVE_POKER_HPP
#define DEEPCFR_NATIVE_POKER_HPP

#include <array>
#include <cstdint>
#include <cstdlib>

namespace fast_trav {

constexpr int NUM_SEATS = 6;
constexpr int NUM_ACTIONS = 8;
constexpr int ACT_FOLD = 0;
constexpr int ACT_CHECK_CALL = 1;
constexpr int ACT_RAISE_SMALL = 2;
constexpr int ACT_RAISE_MED = 3;
constexpr int ACT_RAISE_LARGE = 4;
constexpr int ACT_RAISE_POT = 5;
constexpr int ACT_RAISE_OVERBET = 6;
constexpr int ACT_ALL_IN = 7;

enum class AbstractAction : uint8_t {
  Fold = ACT_FOLD,
  CheckCall = ACT_CHECK_CALL,
  RaiseSmall = ACT_RAISE_SMALL,
  RaiseMed = ACT_RAISE_MED,
  RaiseLarge = ACT_RAISE_LARGE,
  RaisePot = ACT_RAISE_POT,
  RaiseOverbet = ACT_RAISE_OVERBET,
  AllIn = ACT_ALL_IN,
};

constexpr std::array<AbstractAction, NUM_ACTIONS> ALL_ABSTRACT_ACTIONS = {
    AbstractAction::Fold,       AbstractAction::CheckCall, AbstractAction::RaiseSmall,   AbstractAction::RaiseMed,
    AbstractAction::RaiseLarge, AbstractAction::RaisePot,  AbstractAction::RaiseOverbet, AbstractAction::AllIn,
};

inline int action_index(AbstractAction act) {
  switch (act) {
    case AbstractAction::Fold: return ACT_FOLD;
    case AbstractAction::CheckCall: return ACT_CHECK_CALL;
    case AbstractAction::RaiseSmall: return ACT_RAISE_SMALL;
    case AbstractAction::RaiseMed: return ACT_RAISE_MED;
    case AbstractAction::RaiseLarge: return ACT_RAISE_LARGE;
    case AbstractAction::RaisePot: return ACT_RAISE_POT;
    case AbstractAction::RaiseOverbet: return ACT_RAISE_OVERBET;
    case AbstractAction::AllIn: return ACT_ALL_IN;
  }
  std::abort();
}

constexpr int SMALL_BLIND = 50;
constexpr int BIG_BLIND = 100;
constexpr int MAX_RAISES_PER_STREET = 4;
constexpr int ABSENT_CARD = 52;

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_POKER_HPP
