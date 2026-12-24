// I2C expander pins (board definition "expanders"): the register work for each chip, with no Arduino in it so the host tests can drive it with a fake bus.
// A board definition's "expanders" become BOARD_EXPANDERS in board_custom.h. Their pins are numbered from EXP_PIN_BASE
// (64 + 16 x expander + pin), and main.cpp hands those pin numbers here instead of to pinMode/digitalRead/digitalWrite.
// Per scan: read() once before the inputs are read, flush() once after the outputs are written, so a scan costs
// at most one read and one write per expander, and nothing at all for an expander whose outputs did not change.
#pragma once
#include <stdint.h>

enum ExpChip : uint8_t { EXP_PCF8574, EXP_PCF8575, EXP_TCA9554, EXP_TCA9555, EXP_MCP23017 };
struct ExpDef { uint8_t chip; uint8_t addr; };

#define EXP_PIN_BASE 64
#define EXP_MAX 4
static inline bool expIsPin(int pin) { return pin >= EXP_PIN_BASE && pin < EXP_PIN_BASE + 16 * EXP_MAX; }

struct ExpState {
  ExpDef def;
  uint16_t inMask;    // pins used as inputs
  uint16_t pullMask;  // inputs with the chip's pull-up on (MCP23017 only)
  uint16_t outVal;    // level each output pin should have
  uint16_t sentVal;   // what was last written
  uint16_t inVal;     // last read
  bool sent;          // sentVal is valid
  bool ok;            // the last transfer was answered
};

// Bus: an object with
//   bool write(uint8_t addr, const uint8_t* buf, uint8_t n)                 bytes as they go on the wire
//   bool read(uint8_t addr, int reg, uint8_t* buf, uint8_t n)              reg < 0: plain read with no register
template <class Bus>
class Expanders {
 public:
  ExpState x[EXP_MAX];
  int n = 0;

  void setup(const ExpDef* defs, int count) {
    n = count > EXP_MAX ? EXP_MAX : count;
    for (int i = 0; i < n; i++) { x[i] = ExpState(); x[i].def = defs[i]; }
    reset();   // outVal, inVal and sent start at 0 from ExpState()
  }
  // Every pin back to input with no pull-up (a new program then sets its own pins). Output levels are kept, so an online
  // edit (bumpless download) does not blink the outputs the new program still drives.
  void reset() {
    for (int i = 0; i < n; i++) { x[i].inMask = 0xFFFF; x[i].pullMask = 0; }
  }
  static int16_t which(int pin) { return expIsPin(pin) ? (int16_t)((pin - EXP_PIN_BASE) / 16) : -1; }
  static uint16_t pinBit(int pin) { return (uint16_t)(1u << ((pin - EXP_PIN_BASE) % 16)); }

  void mode(int pin, bool input, bool pullup) {
    int k = which(pin); if (k < 0 || k >= n) return;
    uint16_t b = pinBit(pin);
    if (input) x[k].inMask |= b; else x[k].inMask &= (uint16_t)~b;
    if (input && pullup) x[k].pullMask |= b; else x[k].pullMask &= (uint16_t)~b;
  }
  void set(int pin, bool v) {
    int k = which(pin); if (k < 0 || k >= n) return;
    if (v) x[k].outVal |= pinBit(pin); else x[k].outVal &= (uint16_t)~pinBit(pin);
  }
  bool get(int pin) const {
    int k = which(pin); if (k < 0 || k >= n) return false;
    return (x[k].inVal & pinBit(pin)) != 0;
  }

  // Sends direction, pull-ups and the output levels to every chip (after the program's pins are known).
  void begin(Bus& bus) {
    for (int k = 0; k < n; k++) {
      ExpState& s = x[k];
      uint8_t a = s.def.addr;
      bool ok = true;
      switch (s.def.chip) {
        case EXP_TCA9554: { uint8_t c[2] = { 3, (uint8_t)s.inMask }; uint8_t p[2] = { 2, 0 }; ok = bus.write(a, p, 2) && bus.write(a, c, 2); break; }
        case EXP_TCA9555: { uint8_t c[3] = { 6, (uint8_t)s.inMask, (uint8_t)(s.inMask >> 8) }; uint8_t p[3] = { 4, 0, 0 }; ok = bus.write(a, p, 3) && bus.write(a, c, 3); break; }
        case EXP_MCP23017: {
          uint8_t con[2] = { 0x0A, 0x00 };   // IOCON: BANK=0, sequential addressing on
          uint8_t d[3] = { 0x00, (uint8_t)s.inMask, (uint8_t)(s.inMask >> 8) };   // IODIRA/B, 1 = input
          uint8_t pu[3] = { 0x0C, (uint8_t)s.pullMask, (uint8_t)(s.pullMask >> 8) };  // GPPUA/B
          uint8_t pol[3] = { 0x02, 0, 0 };   // IPOLA/B: no inversion in the chip (the tag inverts)
          ok = bus.write(a, con, 2) && bus.write(a, pol, 3) && bus.write(a, pu, 3) && bus.write(a, d, 3);
          break;
        }
        default: break;   // PCF857x: nothing to set up, a 1 written to a pin makes it an input
      }
      s.sent = false;
      s.ok = ok;
    }
    flush(bus);
  }

  // Reads the input pins of every expander that has any.
  void read(Bus& bus) {
    for (int k = 0; k < n; k++) {
      ExpState& s = x[k];
      if (!s.inMask) continue;
      uint8_t b[2] = { 0, 0 };
      bool ok;
      switch (s.def.chip) {
        case EXP_PCF8574: ok = bus.read(s.def.addr, -1, b, 1); break;
        case EXP_PCF8575: ok = bus.read(s.def.addr, -1, b, 2); break;
        case EXP_TCA9554: ok = bus.read(s.def.addr, 0, b, 1); break;
        case EXP_TCA9555: ok = bus.read(s.def.addr, 0, b, 2); break;
        default: ok = bus.read(s.def.addr, 0x12, b, 2); break;   // MCP23017 GPIOA/B
      }
      s.ok = ok;
      if (ok) s.inVal = (uint16_t)(b[0] | (b[1] << 8));
    }
  }

  // Writes the output levels of every expander whose outputs changed since the last write.
  void flush(Bus& bus) {
    for (int k = 0; k < n; k++) {
      ExpState& s = x[k];
      uint16_t outs = (uint16_t)~s.inMask;
      if (!outs && s.def.chip != EXP_PCF8574 && s.def.chip != EXP_PCF8575) continue;
      // PCF857x has no direction register: inputs are pins written high
      uint16_t v = (s.def.chip == EXP_PCF8574 || s.def.chip == EXP_PCF8575) ? (uint16_t)((s.outVal & outs) | s.inMask) : (uint16_t)(s.outVal & outs);
      if (s.sent && v == s.sentVal) continue;
      uint8_t a = s.def.addr;
      bool ok;
      switch (s.def.chip) {
        case EXP_PCF8574: { uint8_t b[1] = { (uint8_t)v }; ok = bus.write(a, b, 1); break; }
        case EXP_PCF8575: { uint8_t b[2] = { (uint8_t)v, (uint8_t)(v >> 8) }; ok = bus.write(a, b, 2); break; }
        case EXP_TCA9554: { uint8_t b[2] = { 1, (uint8_t)v }; ok = bus.write(a, b, 2); break; }
        case EXP_TCA9555: { uint8_t b[3] = { 2, (uint8_t)v, (uint8_t)(v >> 8) }; ok = bus.write(a, b, 3); break; }
        default: { uint8_t b[3] = { 0x14, (uint8_t)v, (uint8_t)(v >> 8) }; ok = bus.write(a, b, 3); break; }   // MCP23017 OLATA/B
      }
      s.ok = ok;
      if (ok) { s.sentVal = v; s.sent = true; }
    }
  }
};
