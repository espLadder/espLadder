// Host test for the RGB light library (test/fixtures/libs/rgbled.json, its C++ is put into rgbled_pins.h by test/run.js) in the pin
// runtime, with a fake rgbLedWrite that prints every call. A library with no wires is given a bus that does nothing.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#define ESP_ARDUINO_VERSION_MAJOR 3
#include "pinrt_core.h"
static void rgbLedWrite(int pin, int r, int g, int b) { printf("rgb %d %d %d %d\n", pin, r, g, b); }
#include "rgbled_pins.h"

struct NoBus : PinBus {   // main.cpp gives a library with no wires one like this
  bool write(uint8_t, const uint8_t*, uint8_t) override { return false; }
  bool read(uint8_t, int, uint8_t*, uint8_t) override { return false; }
};
static LvmProgram* mk() { return (LvmProgram*)calloc(1, sizeof(LvmProgram)); }
static void addOut(LvmProgram* p, int ch) { LvmOutput& e = p->out[p->nOut++]; e.slot = 10 + ch; e.source = LVM_SRC_LIB; e.index = 0; e.number = ch; }
static void addPout(LvmProgram* p, int slot, int ch) { LvmAio& a = p->aio[p->nAio++]; a.slot = (uint16_t)slot; a.source = LVM_SRC_LIB; a.index = 0; a.number = (uint16_t)ch; a.kind = LVM_AIO_POUT; a.param = 1000; }

static void scenario(const char* name, int pin, int swap, int bright, bool redOn, int greenPct, bool blueOn) {
  printf("-- %s\n", name);
  static int32_t dt[64];
  NoBus bus; PinRuntime rt;
  LvmProgram* p = mk();
  p->nLib = 1; p->lib[0].hash = 1;
  addOut(p, 0); addPout(p, 20, 1); addOut(p, 2);
  rt.bind(0, new RgbLedPins(pin, swap, bright), &bus);
  rt.configure(p, false);
  rt.clock(0);
  rt.startAll();
  rt.put(0, 0, redOn); rt.put(0, 2, blueOn);
  dt[20] = greenPct; dt[21] = 1000;
  rt.writeAio(p, dt);
  rt.clock(10);
  rt.flush();
  rt.flush();                       // nothing changed: nothing is written
  rt.clock(1010);
  rt.flush();                       // once a second
  rt.outputsOff(p);                 // stop
  free(p);
}
int main() {
  scenario("off at start, then all on at the default brightness", 38, 0, 20, true, 100, true);
  scenario("full brightness, red on, green half, blue off", 38, 0, 100, true, 50, false);
  scenario("swap red and green", 38, 1, 100, true, 0, false);
  scenario("brightness 0 is held to 1", 38, 0, 0, true, 100, true);
  scenario("brightness 500 is held to 100", 38, 0, 500, true, 100, true);
  scenario("a pulse out over 100 is held to 100", 38, 0, 100, false, 250, false);
  scenario("a pin that is not set writes nothing", -1, 0, 100, true, 100, true);
  // a channel no tag uses is 0
  printf("-- a channel no tag uses is 0\n");
  { NoBus bus; PinRuntime rt; LvmProgram* p = mk(); p->nLib = 1; addOut(p, 1);
    rt.bind(0, new RgbLedPins(9, 0, 100), &bus); rt.configure(p, false); rt.startAll(); rt.put(0, 1, true); rt.flush(); free(p); }
  return 0;
}
