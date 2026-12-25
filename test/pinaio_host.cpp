// Host test for analog and pulse pins on libraries (ticket 10): units, negative values, limits, a range change, a pulse out chip with
// one shared frequency, and a slow chip in the background. Uses the real ADS1115 and PCA9685 library code from test/fixtures/libs
// (test/run.js puts their C++ into ads1115_pins.h and pca9685_pins.h) on fake chips. A virtual clock: every transfer to the ADS costs 3 ms.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>
#include "pinrt_core.h"
#include "ads1115_pins.h"
#include "pca9685_pins.h"

static uint32_t spentMs = 0;
struct Bus : PinBus {
  // ADS1115: the sample for each channel as the chip would read it (raw 16 bit), the range the last conversion used
  int16_t raw[4] = {0, 0, 0, 0};
  uint8_t pga = 0; int ch = 0; int polls = 0;
  uint8_t pca[2 + 64] = {0};   // what the PCA9685 holds: reg 0x06 on, 4 bytes per pin
  uint8_t pcaMode = 0x00, pcaPre = 0;
  int adsXfers = 0;
  bool write(uint8_t a, const uint8_t* b, uint8_t n) override {
    if (a == 0x48) {
      adsXfers++; spentMs += 3;
      if (n == 3 && b[0] == 1) { uint16_t cfg = (uint16_t)((b[1] << 8) | b[2]); ch = (cfg >> 12) & 3; pga = (cfg >> 9) & 7; polls = 0; }
      return true;
    }
    if (a == 0x40) {
      if (n == 2 && b[0] == 0x00) pcaMode = b[1];
      if (n == 2 && b[0] == 0xFE) pcaPre = b[1];
      if (n == 65 && b[0] == 0x06) { if (pcaMode & 0x20) memcpy(pca, b + 1, 64); else pca[0] = b[64]; }   // without auto-increment every byte lands in one register
      return true;
    }
    return false;
  }
  bool read(uint8_t a, int r, uint8_t* b, uint8_t n) override {
    if (a != 0x48) return false;
    adsXfers++; spentMs += 3;
    if (r == 1) { b[0] = polls++ >= 1 ? 0x80 : 0x00; b[1] = 0; return true; }   // not done on the first look
    if (r == 0 && n == 2) { b[0] = (uint8_t)((uint16_t)raw[ch] >> 8); b[1] = (uint8_t)raw[ch]; return true; }
    return false;
  }
  int duty(int c) { int on = pca[c * 4] | (pca[c * 4 + 1] << 8), off = pca[c * 4 + 2] | (pca[c * 4 + 3] << 8); if (on & 0x1000) return 100; if (off & 0x1000) return 0; return (off - on) * 100 / 4096; }
};

static LvmProgram* mk() { return (LvmProgram*)calloc(1, sizeof(LvmProgram)); }
static void cfgLib(LvmProgram* p, int i, uint32_t hash, std::initializer_list<int32_t> a) { int k = 0; for (int32_t v : a) p->lib[i].args[k++] = v; p->lib[i].nArgs = (uint8_t)k; p->lib[i].hash = hash; if (i + 1 > p->nLib) p->nLib = (uint16_t)(i + 1); }
static void addAio(LvmProgram* p, int slot, int inst, int ch, int kind, int flags = 0, int range = 0, uint32_t param = 0) {
  LvmAio& a = p->aio[p->nAio++]; a.slot = (uint16_t)slot; a.source = LVM_SRC_LIB; a.index = (uint8_t)inst; a.number = (uint16_t)ch; a.kind = (uint8_t)kind; a.flags = (uint8_t)flags; a.range = (uint8_t)range; a.param = param;
}

int main() {
  static int32_t dt[200];
  // ADS1115 at instance 0: settings sda, scl, addr, then the ranges: 1 group of 4 pins, 2 ranges: V -4096..4096, mV -256000..256000, and where they start (3)
  // PCA9685 at instance 1: settings sda, scl, addr, freq, one group of 16 pins and no ranges, starting at 4
  Bus bus;
  LvmProgram* p = mk();
  cfgLib(p, 0, 11, { 4, 5, 72, 1, 4, 2, -4096, 4096, -256000, 256000, 3 });
  cfgLib(p, 1, 22, { 4, 5, 64, 1000, 1, 16, 0, 4 });
  addAio(p, 10, 0, 0, LVM_AIO_AIN, 0, 0);       // A0 in volts
  addAio(p, 11, 0, 1, LVM_AIO_AIN, 0, 1);       // A1 in millivolts
  addAio(p, 12, 0, 2, LVM_AIO_AIN, LVM_AIO_RETAIN, 0);
  addAio(p, 20, 1, 3, LVM_AIO_POUT, 0, 0, 1000);  // PWM 3, duty in slot 20, frequency in slot 21
  addAio(p, 30, 1, 4, LVM_AIO_POUT, 16, 0, 1000); // PWM 4, inverted
  PinRuntime rt;
  bus.pca[12] = 0; bus.pca[13] = 0x10; bus.pca[14] = bus.pca[15] = 0;   // the chip kept its power through a restart: pin 3 is still fully on
  rt.bind(0, new Ads1115Pins(72), &bus, true);    // background
  rt.bind(1, new Pca9685Pins(64, 1000), &bus, false);
  rt.configure(p, false);
  rt.startAll();
  printf("pca after start: mode %02x prescale %d duty3 %d duty4 %d\n", bus.pcaMode, bus.pcaPre, bus.duty(3), bus.duty(4));
  // units and negative values: 1.234 V, -0.5 V, 12.5 mV, -3 mV
  bus.raw[0] = 9872; bus.raw[1] = 1600; bus.raw[2] = -4096;      // 9872/8 = 1234 (V x 1000); 1600 x 125/16 = 12500 (mV x 1000); -4096/8 = -512
  uint32_t before = spentMs;
  rt.bgStep(100);
  uint32_t bgCost = spentMs - before;
  rt.readAio(p, dt);
  printf("units: A0 %d (1.234 V), A1 %d (12.5 mV), A2 %d (-0.512 V)\n", dt[10], dt[11], dt[12]);
  bus.raw[1] = -800;
  rt.bgStep(110); rt.readAio(p, dt);
  printf("negative: A1 %d (-6.25 mV)\n", dt[11]);
  bus.raw[0] = 32767; rt.bgStep(120); rt.readAio(p, dt);
  printf("full scale: A0 %d\n", dt[10]);
  // a range change (a new program, no new firmware): A0 now in millivolts
  LvmProgram* q = mk();
  cfgLib(q, 0, 11, { 4, 5, 72, 1, 4, 2, -4096, 4096, -256000, 256000, 3 });
  cfgLib(q, 1, 22, { 4, 5, 64, 1000, 1, 16, 0, 4 });
  addAio(q, 10, 0, 0, LVM_AIO_AIN, 0, 1);
  rt.save(p);
  rt.configure(q, true);
  bus.raw[0] = 800; rt.bgStep(130); rt.readAio(q, dt);
  printf("range change: A0 %d (6.25 mV is 6250)\n", dt[10]);
  // the scan next to a slow chip: with the chip in the scan every read costs its conversion time, in the background it costs the scan nothing
  uint32_t t0 = spentMs; rt.readAll(); rt.readAio(q, dt); rt.writeAio(q, dt); rt.flush();
  printf("scan with the slow chip in the background: %u ms of bus time\n", spentMs - t0);
  PinRuntime fast; Bus b2; b2.raw[0] = 100;
  fast.bind(0, new Ads1115Pins(72), &b2, false);
  LvmProgram* r = mk(); cfgLib(r, 0, 11, { 4, 5, 72, 1, 4, 2, -4096, 4096, -256000, 256000, 3 }); addAio(r, 10, 0, 0, LVM_AIO_AIN, 0, 0);
  fast.configure(r, false);
  t0 = spentMs; fast.readAll(); fast.readAio(r, dt);
  printf("the same chip in the scan: %u ms of bus time (the background pass took %u ms)\n", spentMs - t0, bgCost);
  // analog outputs are held to their range, and go to 0, or the range's lowest value when 0 is outside it, at stop
  // a made-up analog out library: 2 pins, range 0 is 4..20 mA, range 1 is -10..10 V
  struct AoLib : PinLib { AoLib() { n = 2; } bool writeOutputs(PinBus&) override { return true; } } *ao = new AoLib();
  struct NullBus : PinBus { bool write(uint8_t, const uint8_t*, uint8_t) override { return true; } bool read(uint8_t, int, uint8_t*, uint8_t) override { return true; } } nb;
  PinRuntime rao;
  LvmProgram* u = mk(); cfgLib(u, 0, 33, { 1, 2, 3, 1, 2, 2, 4000, 20000, -10000, 10000, 3 });
  addAio(u, 40, 0, 0, LVM_AIO_AOUT, 0, 0); addAio(u, 41, 0, 1, LVM_AIO_AOUT, 0, 1);
  rao.bind(0, ao, &nb); rao.configure(u, false); rao.startAll();
  printf("outputs start at: %d (4 mA, 0 is outside 4..20) %d (0 is inside -10..10 V)\n", ao->val[0], ao->val[1]);
  dt[40] = 25000; dt[41] = -12000; rao.writeAio(u, dt);
  printf("held to the range: %d %d\n", ao->val[0], ao->val[1]);
  dt[40] = 12500; dt[41] = -9999; rao.writeAio(u, dt);
  printf("inside the range: %d %d\n", ao->val[0], ao->val[1]);
  dt[40] = 1000; rao.writeAio(u, dt);
  printf("under the range: %d\n", ao->val[0]);
  rao.outputsOff(u);
  printf("stop: %d %d\n", ao->val[0], ao->val[1]);
  // pulse out: duty and inversion, the chip's one frequency
  dt[20] = 50; dt[21] = 400; dt[30] = 25; dt[31] = 1000;
  rt.configure(p, false); rt.startAll();
  rt.writeAio(p, dt); rt.flush();
  printf("pulse out: duty3 %d, duty4 %d (inverted 25 is 75), prescale %d (one frequency for the chip)\n", bus.duty(3), bus.duty(4), bus.pcaPre);
  dt[20] = 150; rt.writeAio(p, dt); rt.flush();
  printf("pulse out over 100: duty3 %d\n", bus.duty(3));
  rt.outputsOff(p);
  printf("pulse out stop: duty3 %d, duty4 %d (inverted: off is 100)\n", bus.duty(3), bus.duty(4));
  return 0;
}
