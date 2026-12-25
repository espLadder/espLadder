// Host test for firmware/src/pinrt_core.h with the real TCA9554 library code (taken from test/fixtures/libs/tca9554.json by
// test/run.js into tca9554_pins.h) on a fake I2C bus that logs every transfer. test/run.js checks what it prints.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include <string>
#include "pinrt_core.h"
#include "tca9554_pins.h"

struct FakeBus : PinBus {
  uint8_t reg[4] = {0xFF, 0xFF, 0, 0xFF};   // a TCA9554 powers up with the output latch at 1 and every pin an input
  bool present = true;
  uint8_t pins = 0x00;                      // levels on the input pins
  bool write(uint8_t addr, const uint8_t* b, uint8_t n) override {
    printf("W %d", addr); for (int i = 0; i < n; i++) printf(" %d", b[i]); printf("\n");
    if (!present) return false;
    if (n == 2 && b[0] < 4) reg[b[0]] = b[1];
    return true;
  }
  bool read(uint8_t addr, int r, uint8_t* b, uint8_t n) override {
    printf("R %d %d %d\n", addr, r, n);
    if (!present) return false;
    for (int i = 0; i < n; i++) b[i] = pins;
    return true;
  }
  // Which pins are driving the world right now: an output pin (direction bit 0) drives its latch bit
  int driven() const { return (~reg[3] & reg[1]) & 0xFF; }
};

static LvmProgram* mk() { return (LvmProgram*)calloc(1, sizeof(LvmProgram)); }
static void addOut(LvmProgram* p, int idx, int ch, int inv = 0) { LvmOutput& e = p->out[p->nOut++]; e.slot = 10 + ch; e.source = LVM_SRC_LIB; e.index = idx; e.number = ch; e.invert = inv; }
static void addIn(LvmProgram* p, int idx, int ch, int mode = 0) { LvmInput& e = p->in[p->nIn++]; e.slot = 30 + ch; e.source = LVM_SRC_LIB; e.index = idx; e.number = ch; e.mode = mode; }

int main() {
  FakeBus bus;
  PinRuntime rt;
  Tca9554Pins* chip = new Tca9554Pins(32);
  LvmProgram* p = mk();
  p->nLib = 1; p->lib[0].hash = 0xABCD;
  addOut(p, 0, 0); addOut(p, 0, 1); addIn(p, 0, 4); addIn(p, 0, 5);

  printf("-- power up\n");
  rt.bind(0, chip, &bus);
  rt.configure(p, false);
  rt.startAll();
  printf("driven %d\n", bus.driven());

  printf("-- a tag on pin 101 (channel 0) writes relay 1\n");
  rt.put(0, 0, true);
  rt.flush();
  printf("driven %d\n", bus.driven());

  printf("-- nothing changed, nothing written\n");
  rt.flush();

  printf("-- inputs are read once\n");
  bus.pins = 0x10;
  rt.readAll();
  printf("get %d %d\n", rt.get(0, 4), rt.get(0, 5));

  printf("-- only the changed chip is written (relay 2 on)\n");
  rt.put(0, 1, true);
  rt.flush();
  printf("driven %d\n", bus.driven());

  printf("-- stop: outputs off\n");
  rt.outputsOff(p);
  printf("driven %d\n", bus.driven());

  printf("-- online edit keeps relay 1 on and does not blink it\n");
  rt.put(0, 0, true); rt.flush();
  rt.save(p);
  delete chip;                                   // the program load makes new library objects
  chip = new Tca9554Pins(32);
  LvmProgram* q = mk();
  q->nLib = 1; q->lib[0].hash = 0xABCD;
  addOut(q, 0, 0); addIn(q, 0, 4);               // relay 2 is gone
  rt.bind(0, chip, &bus);
  rt.configure(q, true);
  rt.startAll();
  printf("driven %d\n", bus.driven());

  printf("-- an inverted output starts at its off level (high) and is enabled after it is written\n");
  FakeBus bus2;
  PinRuntime rt2;
  Tca9554Pins* c2 = new Tca9554Pins(33);
  LvmProgram* r = mk();
  r->nLib = 1; addOut(r, 0, 3, 1);
  rt2.bind(0, c2, &bus2);
  rt2.configure(r, false);
  rt2.startAll();
  printf("driven %d\n", bus2.driven());

  printf("-- a chip that does not answer\n");
  FakeBus bus3; bus3.present = false;
  PinRuntime rt3;
  Tca9554Pins* c3 = new Tca9554Pins(34);
  LvmProgram* s = mk();
  s->nLib = 1; addOut(s, 0, 0); addIn(s, 0, 1);
  rt3.bind(0, c3, &bus3);
  rt3.configure(s, false);
  printf("start %d\n", rt3.startAll() ? 1 : 0);
  rt3.readAll();
  printf("ok %d\n", rt3.inst[0].ok ? 1 : 0);

  printf("-- a channel or instance that does not exist reads 0 and writes nothing\n");
  printf("get %d %d %d\n", rt.get(0, 40), rt.get(5, 0), rt.get(-1, 0));
  rt.put(9, 0, true);
  return 0;
}
