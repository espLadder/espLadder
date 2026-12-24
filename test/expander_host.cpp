// Host test for firmware/src/expander_core.h: a fake I2C bus records every transfer, test/run.js checks the log.
#include <stdio.h>
#include <string.h>
#include "expander_core.h"

struct FakeBus {
  uint8_t in[128][2];   // what each address answers to a read
  bool fail = false;
  bool write(uint8_t addr, const uint8_t* buf, uint8_t n) {
    printf("W %d", addr);
    for (int i = 0; i < n; i++) printf(" %d", buf[i]);
    printf("\n");
    return !fail;
  }
  bool read(uint8_t addr, int reg, uint8_t* buf, uint8_t n) {
    printf("R %d %d %d\n", addr, reg, n);
    if (fail) return false;
    for (int i = 0; i < n; i++) buf[i] = in[addr][i];
    return true;
  }
};

int main() {
  FakeBus bus;
  memset(bus.in, 0, sizeof bus.in);
  // 0: TCA9554 at 32, 1: PCF8574 at 33, 2: MCP23017 at 34, 3: TCA9555 at 35
  ExpDef defs[] = { { EXP_TCA9554, 32 }, { EXP_PCF8574, 33 }, { EXP_MCP23017, 34 }, { EXP_TCA9555, 35 } };
  Expanders<FakeBus> e;
  e.setup(defs, 4);
  // TCA9554 pins 0..3 outputs, 4 input; PCF8574 pin 0 output, 1 input; MCP23017 pin 0 input pull-up, pin 9 output; TCA9555 pin 8 output
  for (int p = 0; p < 4; p++) e.mode(64 + p, false, false);
  e.mode(64 + 4, true, false);
  e.mode(80 + 0, false, false);
  e.mode(80 + 1, true, false);
  e.mode(96 + 0, true, true);
  e.mode(96 + 9, false, false);
  e.mode(112 + 8, false, false);
  printf("-- begin\n");
  e.begin(bus);
  printf("-- set and flush\n");
  e.set(64 + 1, true); e.set(64 + 3, true);
  e.set(80 + 0, true);
  e.set(96 + 9, true);
  e.set(112 + 8, true);
  e.flush(bus);
  printf("-- flush again, nothing changed\n");
  e.flush(bus);
  printf("-- read\n");
  bus.in[32][0] = 0x10; bus.in[33][0] = 0xFE; bus.in[34][0] = 0x01; bus.in[34][1] = 0x00;
  e.read(bus);
  printf("get %d %d %d %d\n", e.get(64 + 4), e.get(80 + 1), e.get(96 + 0), e.get(64 + 5));
  printf("-- one output changes\n");
  e.set(64 + 1, false);
  e.flush(bus);
  printf("-- reset keeps levels, begin rewrites them\n");
  e.reset();
  e.mode(64 + 3, false, false);
  e.begin(bus);
  printf("-- a pin that is not on an expander is ignored\n");
  e.set(10, true); e.mode(10, false, false);
  printf("get %d\n", e.get(10));
  printf("-- a bus failure is reported and retried\n");
  bus.fail = true;
  e.set(64 + 3, false);
  e.flush(bus);
  printf("ok %d\n", e.x[0].ok);
  bus.fail = false;
  e.flush(bus);
  printf("ok %d\n", e.x[0].ok);
  return 0;
}
