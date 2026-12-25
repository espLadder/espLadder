// Host test for firmware/src/ioext_core.h: prints a fixed scenario, test/run.js compares it with editor/js/ioext.js.
#include <stdio.h>
#include "ioext_core.h"
int main() {
  struct { int edge; unsigned filter; } cfg[] = {{0, 0}, {1, 0}, {2, 0}, {0, 500}, {2, 300}};
  // (level, time us): a clean 1 kHz, 30% duty train, then bounce, then a gap and wrap of the 32 bit timer
  unsigned long long ev[][2] = {{1, 1000}, {0, 1300}, {1, 2000}, {0, 2300}, {1, 3000}, {0, 3300}, {1, 3100000},
                                {0, 3100200}, {1, 3100300}, {0, 3100400}, {1, 3100900}, {0, 4294967200ull}, {1, 4294967290ull}, {0, 100ull}};
  for (auto& c : cfg) {
    PulseCore p; p.init((uint8_t)c.edge, c.filter);
    for (auto& e : ev) p.onEdge(e[0] != 0, (uint32_t)e[1]);
    printf("pulse e%d f%u: count %u rises %u high %u low %u period %u\n", c.edge, c.filter, (unsigned)p.count, (unsigned)p.rises, (unsigned)p.highUs, (unsigned)p.lowUs, (unsigned)p.periodUs);
  }
  // 20 Hz for the first 1.5 s, then stopped: the frequency every 250 ms up to 12 s
  PulseCore q; q.init(0, 0);
  printf("hz:");
  for (unsigned ms = 0; ms <= 12000; ms += 50) {
    if (ms < 1500) { q.onEdge(true, ms * 1000u); q.onEdge(false, ms * 1000u + 10000u); }
    if (ms % 250 == 0) printf(" %.3f", q.hz(ms * 1000u + 20000u));
  }
  printf("\n");
  printf("mv: %u %u %u %u %u dac %u %u\n", (unsigned)iox_mv_duty(0, 12), (unsigned)iox_mv_duty(1650, 12), (unsigned)iox_mv_duty(3300, 12), (unsigned)iox_mv_duty(5000, 12), (unsigned)iox_mv_duty(-3, 12), (unsigned)iox_mv_dac(1650), (unsigned)iox_mv_dac(3300));
  printf("pct: %u %u %u %u %u\n", (unsigned)iox_pct_duty(0, 13), (unsigned)iox_pct_duty(25, 13), (unsigned)iox_pct_duty(100, 13), (unsigned)iox_pct_duty(150, 8), (unsigned)iox_pct_duty(-1, 8));
  printf("bits: %d %d %d %d %d\n", iox_pwm_bits(1), iox_pwm_bits(1000), iox_pwm_bits(20000), iox_pwm_bits(1000000), iox_pwm_bits(40000000));
  return 0;
}
