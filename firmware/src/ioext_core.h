// Pure helpers for the analog and pulse pins (tag kinds analog in, analog out, pulse in, pulse out). No Arduino
// dependency, tested on a PC (test/ioext_host.cpp) against the JS mirror editor/js/ioext.js. The pin code is ioext.cpp.
#pragma once
#include <stdint.h>

#define IOX_INLINE inline __attribute__((always_inline))

// Edge timing for one pin. onEdge() is called from a GPIO interrupt on EVERY edge (level = new level after invert,
// nowUs = micros()). edge: 0 count rising, 1 count falling, 2 count both. filterUs ignores edges closer than that to the
// last accepted one (contact bounce). All fields are 32 bit so the scan task can read them while the interrupt updates them.
struct PulseCore {
  volatile uint32_t count, rises;
  volatile uint32_t highUs, lowUs, periodUs;
  volatile uint32_t lastRise, lastFall, lastAccept;
  volatile uint8_t seenRise, seenFall, seenAny;
  uint32_t filterUs;
  uint8_t edge;

  void init(uint8_t e, uint32_t filter) {
    count = 0; rises = 0; highUs = 0; lowUs = 0; periodUs = 0; lastRise = 0; lastFall = 0; lastAccept = 0;
    seenRise = 0; seenFall = 0; seenAny = 0;
    filterUs = filter; edge = e > 2 ? 2 : e;
  }
  IOX_INLINE void onEdge(bool level, uint32_t nowUs) {
    if (seenAny && filterUs && (uint32_t)(nowUs - lastAccept) < filterUs) return;
    seenAny = 1; lastAccept = nowUs;
    if (level) {
      if (seenRise) periodUs = nowUs - lastRise;
      if (seenFall) lowUs = nowUs - lastFall;
      lastRise = nowUs; seenRise = 1; rises = rises + 1;
      if (edge != 1) count = count + 1;
    } else {
      if (seenRise) highUs = nowUs - lastRise;
      lastFall = nowUs; seenFall = 1;
      if (edge != 0) count = count + 1;
    }
  }
  // Frequency in Hz from the time between the last two rising edges. When the pulses slow down or stop, it follows the
  // time since the last rise once that is longer than the last period, and reads 0 after 10 s without a rise.
  float hz(uint32_t nowUs) const {
    if (!seenRise || !periodUs) return 0;
    uint32_t since = nowUs - lastRise;
    if (since > 10000000u) return 0;
    uint32_t p = since > periodUs ? since : periodUs;
    return 1000000.0f / (float)p;
  }
};

// Millivolts (0..3300) to a PWM duty value with the given resolution, and to an 8 bit DAC value.
static inline uint32_t iox_mv_duty(int32_t mv, int bits) {
  if (mv <= 0) return 0;
  if (mv > 3300) mv = 3300;
  uint32_t mx = (1u << bits) - 1u;
  return (uint32_t)(((uint64_t)mv * mx + 1650u) / 3300u);
}
static inline uint8_t iox_mv_dac(int32_t mv) { return (uint8_t)iox_mv_duty(mv, 8); }
// Percent (0..100) to a PWM duty value with the given resolution in bits.
static inline uint32_t iox_pct_duty(int32_t pct, int bits) {
  if (pct <= 0) return 0;
  if (pct > 100) pct = 100;
  uint32_t mx = (1u << bits) - 1u;
  return (uint32_t)(((uint64_t)pct * mx + 50u) / 100u);
}
// PWM resolution for a frequency: as fine as the 80 MHz timer allows, at most 13 bits.
static inline int iox_pwm_bits(uint32_t hz) {
  int b = 13;
  while (b > 1 && (80000000u >> b) < hz) b--;
  return b;
}
