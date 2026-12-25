// Host test for the lost-chip rules of firmware/src/pinrt_core.h (ticket 9): two chips on one bus, two buses, three failures in
// a row make a chip lost, a lost chip costs the scan nothing, the retry runs apart from the scan, and a chip that comes back is
// set up from the start. A fake clock in milliseconds: a failed transfer costs 10 ms (the I2C timeout), a good one nothing.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include "pinrt_core.h"
#include "tca9554_pins.h"

static uint32_t spentMs = 0;   // time the bus transfers have cost so far
struct Bus : PinBus {
  struct Chip { int addr; bool present; uint8_t reg[4]; uint8_t pins; };
  Chip chips[3];
  int n = 0, xfers = 0, fails = 0;
  void add(int addr) { chips[n++] = { addr, true, {0xFF, 0xFF, 0, 0xFF}, 0 }; }
  Chip* find(int a) { for (int i = 0; i < n; i++) if (chips[i].addr == a) return &chips[i]; return nullptr; }
  bool write(uint8_t addr, const uint8_t* b, uint8_t len) override {
    xfers++; Chip* c = find(addr);
    if (!c || !c->present) { fails++; spentMs += 10; return false; }
    if (len == 2 && b[0] < 4) c->reg[b[0]] = b[1];
    return true;
  }
  bool read(uint8_t addr, int r, uint8_t* b, uint8_t len) override {
    xfers++; Chip* c = find(addr);
    if (!c || !c->present) { fails++; spentMs += 10; return false; }
    (void)r; for (int i = 0; i < len; i++) b[i] = c->pins;
    return true;
  }
  int driven(int addr) { Chip* c = find(addr); return (~c->reg[3] & c->reg[1]) & 0xFF; }
};
static LvmProgram* mk() { return (LvmProgram*)calloc(1, sizeof(LvmProgram)); }
static void addOut(LvmProgram* p, int idx, int ch) { LvmOutput& e = p->out[p->nOut++]; e.slot = 100 + idx * 8 + ch; e.source = LVM_SRC_LIB; e.index = idx; e.number = ch; }
static void addIn(LvmProgram* p, int idx, int ch, int flags = 0, int inv = 0) { LvmInput& e = p->in[p->nIn++]; e.slot = 200 + idx * 8 + ch; e.source = LVM_SRC_LIB; e.index = idx; e.number = ch; e.flags = flags; e.invert = inv; }

// One scan as main.cpp does it: read, (the program), write. Returns the milliseconds the transfers cost.
static uint32_t scan(PinRuntime& rt, uint32_t now) {
  uint32_t t0 = spentMs;
  rt.clock(now);
  rt.readAll();
  rt.flush();
  return spentMs - t0;
}

int main() {
  // ---- two chips on one bus, and two buses ----
  {
    Bus one; one.add(32); one.add(33);
    PinRuntime rt;
    LvmProgram* p = mk(); p->nLib = 2; p->lib[0].hash = 1; p->lib[1].hash = 2;
    addOut(p, 0, 0); addOut(p, 1, 3); addIn(p, 0, 5); addIn(p, 1, 6);
    rt.bind(0, new Tca9554Pins(32), &one); rt.bind(1, new Tca9554Pins(33), &one);
    rt.configure(p, false); rt.startAll();
    one.find(32)->pins = 0x20; one.find(33)->pins = 0x40;
    rt.put(0, 0, true); rt.put(1, 3, true);
    scan(rt, 0);
    printf("one bus: driven %d %d, inputs %d %d %d %d\n", one.driven(32), one.driven(33), rt.get(0, 5), rt.get(1, 6), rt.get(0, 6), rt.get(1, 5));
    Bus a, b; a.add(32); b.add(32);   // the same address is fine on two buses
    PinRuntime r2;
    rt.unbindAll();
    r2.bind(0, new Tca9554Pins(32), &a); r2.bind(1, new Tca9554Pins(32), &b);
    r2.configure(p, false); r2.startAll();
    r2.put(1, 3, true); scan(r2, 0);
    printf("two buses: driven %d %d\n", a.driven(32), b.driven(32));
  }
  // ---- a chip stops answering and comes back ----
  {
    Bus bus; bus.add(32); bus.add(33);
    PinRuntime rt;
    LvmProgram* p = mk(); p->nLib = 2; p->lib[0].hash = 1; p->lib[1].hash = 2;
    addOut(p, 0, 0); addIn(p, 0, 4);                 // chip 0: no Retain on its input
    addIn(p, 0, 5, LVM_IN_RETAIN);                   // chip 0: a retained input
    addIn(p, 0, 6, 0, 1);                            // chip 0: an inverted input (off reads as 1 in the library)
    addOut(p, 1, 0); addIn(p, 1, 4);                 // chip 1 stays healthy
    rt.bind(0, new Tca9554Pins(32), &bus); rt.bind(1, new Tca9554Pins(33), &bus);
    rt.configure(p, false); rt.startAll();
    bus.find(32)->pins = 0x30; bus.find(33)->pins = 0x10;
    rt.put(0, 0, true);
    scan(rt, 0);
    printf("healthy: in4 %d in5 %d, answering %d %d, events %d\n", rt.get(0, 4), rt.get(0, 5), rt.answering(0), rt.answering(1), rt.evSeq);
    bus.find(32)->present = false;
    uint32_t t = 10;
    scan(rt, t); t += 10;
    printf("1 failure: still the last value in4 %d, answering %d\n", rt.get(0, 4), rt.answering(0));
    scan(rt, t); t += 10;
    printf("2 failures: in4 %d, answering %d, events %d\n", rt.get(0, 4), rt.answering(0), rt.evSeq);
    scan(rt, t); t += 10;
    printf("3 failures: lost %d, in4 %d (off), in5 %d (retain keeps it), holds in4 %d in5 %d, in6 %d (inverted off), events %d kind %d inst %d\n",
           rt.inst[0].lost, rt.get(0, 4), rt.get(0, 5), rt.holds(0, 4), rt.holds(0, 5), rt.get(0, 6), rt.evSeq, rt.ev[0].kind, rt.ev[0].inst);
    printf("the other chip keeps working: in4 %d answering %d\n", rt.get(1, 4), rt.answering(1));
    // scans while it is lost cost nothing, even when the retry runs between them
    uint32_t worst = 0; int retries = 0;
    for (int i = 0; i < 400; i++) {                    // 4 seconds of 10 ms scans, the retry task looking in every 250 ms
      uint32_t c = scan(rt, t); if (c > worst) worst = c;
      if (i % 25 == 0) { uint32_t before = bus.fails; rt.retry(t); retries += bus.fails - before; }
      t += 10;
    }
    printf("lost for 4 s: the longest scan cost %u ms of bus time, the retries failed %d times, still lost %d, events %d\n", worst, retries, rt.inst[0].lost, rt.evSeq);
    // it comes back: set up again from the start, then the held outputs are written
    bus.find(32)->present = true; bus.find(32)->reg[1] = 0xFF; bus.find(32)->reg[3] = 0xFF;
    rt.put(0, 0, true);
    rt.retry(t + 1000);
    printf("back: lost %d, answering %d, events %d kind %d, driven %d\n", rt.inst[0].lost, rt.answering(0), rt.evSeq, rt.ev[1].kind, bus.driven(32));
    scan(rt, t + 1010);
    printf("after the next scan: driven %d, in4 %d\n", bus.driven(32), rt.get(0, 4));
  }
  // ---- a chip missing at power-up ----
  {
    Bus bus; bus.add(32); bus.find(32)->present = false;
    PinRuntime rt;
    LvmProgram* p = mk(); p->nLib = 1; p->lib[0].hash = 1;
    addOut(p, 0, 0); addIn(p, 0, 5, LVM_IN_RETAIN); addIn(p, 0, 4);
    rt.bind(0, new Tca9554Pins(32), &bus);
    rt.configure(p, false);
    rt.clock(5);
    bool ok = rt.startAll();
    printf("missing at power-up: start %d, lost %d, events %d, holds retained %d, holds other %d, in4 %d\n", ok, rt.inst[0].lost, rt.evSeq, rt.holds(0, 5), rt.holds(0, 4), rt.get(0, 4));
    uint32_t c = scan(rt, 6);
    printf("its first scan costs %u ms\n", c);
  }
  // ---- a chip with only outputs, none of them changing (a relay board) ----
  {
    Bus bus; bus.add(32);
    PinRuntime rt;
    LvmProgram* p = mk(); p->nLib = 1; p->lib[0].hash = 1;
    addOut(p, 0, 0);
    rt.bind(0, new Tca9554Pins(32), &bus);
    rt.configure(p, false); rt.startAll();
    rt.put(0, 0, true); scan(rt, 0);
    int before = bus.xfers; uint32_t t = 10;
    for (; t <= 5000; t += 10) scan(rt, t);
    printf("outputs only, steady for 5 s: %d writes\n", bus.xfers - before);
    bus.find(32)->present = false;
    for (; t <= 7000; t += 10) scan(rt, t);
    printf("outputs only, wire pulled: lost %d, events %d\n", rt.inst[0].lost, rt.evSeq);
    bus.find(32)->present = true; bus.find(32)->reg[1] = 0xFF; bus.find(32)->reg[3] = 0xFF;
    rt.retry(t + 1000); scan(rt, t + 1010);
    printf("outputs only, back: lost %d, driven %d\n", rt.inst[0].lost, bus.driven(32));
  }
  return 0;
}
