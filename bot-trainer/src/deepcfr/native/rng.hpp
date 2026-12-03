#ifndef DEEPCFR_NATIVE_RNG_HPP
#define DEEPCFR_NATIVE_RNG_HPP

#include <cstdint>

namespace fast_trav {

struct Xoshiro256PlusPlus {
  uint64_t s[4]{};
  explicit Xoshiro256PlusPlus(uint64_t seed) {
    const auto splitmix64_next = [&](uint64_t& x) {
      x += 0x9e3779b97f4a7c15ULL;
      uint64_t z = x;
      z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
      z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
      return z ^ (z >> 31);
    };
    uint64_t x = seed;
    s[0] = splitmix64_next(x);
    s[1] = splitmix64_next(x);
    s[2] = splitmix64_next(x);
    s[3] = splitmix64_next(x);
  }
  static inline uint64_t rotl(uint64_t x, int k) { return (x << k) | (x >> (64 - k)); }
  inline uint64_t next_u64() {
    const uint64_t res = rotl(s[0] + s[3], 23) + s[0];
    const uint64_t t = s[1] << 17;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 45);
    return res;
  }
  inline double next_f64() { return (next_u64() >> 11) * (1.0 / 9007199254740992.0); }
  inline int next_int(int bound) { return static_cast<int>(next_u64() % static_cast<uint64_t>(bound)); }
};

}  // namespace fast_trav

#endif  // DEEPCFR_NATIVE_RNG_HPP
