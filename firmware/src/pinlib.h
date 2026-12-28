// What a library that supplies pins builds on (library definition field "pins"). No Arduino in here, so the host tests
// can drive a library with a fake bus (test/pinrt_host.cpp). A library holds no ladder code: it only says how its chip is set up,
// read and written. Which channel is used for what, the values, the directions and the pulls are arrays by channel that
// espLadder fills in from the program. The runtime that calls this is pinrt_core.h.
//
// A library writes a class like this (see test/fixtures/libs/tca9554.json):
//   class Tca9554Pins : public PinLib {
//    public:
//     Tca9554Pins(int addr) : addr_(addr) { n = 8; }
//     bool setup(PinBus& bus) override { ... polarity ... }
//     bool readInputs(PinBus& bus) override { ... val[ch] = bit ... }
//     bool writeOutputs(PinBus& bus) override { ... the output register from val[ch] of the output channels ... }
//     bool enable(PinBus& bus) override { ... the direction register: output channels become outputs ... }
//   };
// and does NOT start Wire or SPI itself: espLadder owns the bus and hands it to every call.
#pragma once
#include <stdint.h>

#define PINLIB_MAX_CH 64   // channels one library can supply (editor/js/libpins.js MAX_CHANNELS)

// What a channel is used for. The program says it; a digital pin is PIN_DIN or PIN_DOUT.
enum PinKind : uint8_t { PIN_UNUSED = 0, PIN_DIN = 1, PIN_DOUT = 2, PIN_AIN = 3, PIN_AOUT = 4, PIN_PIN = 5, PIN_POUT = 6 };

// The bus espLadder gives a library. Each call is one transfer on the wire; the bus is locked for that call only.
class PinBus {
 public:
  // I2C: the bytes as they go on the wire. Returns true when the chip answered.
  virtual bool write(uint8_t addr, const uint8_t* buf, uint8_t n) = 0;
  // I2C: reg >= 0 sends the register number first, reg < 0 is a plain read.
  virtual bool read(uint8_t addr, int reg, uint8_t* buf, uint8_t n) = 0;
  virtual ~PinBus() {}
};

// Where a library is wired, from its settings that have a role (sda, scl, address, sck, miso, mosi, cs). -1 = not set.
struct PinWiring { int sda = -1, scl = -1, sck = -1, miso = -1, mosi = -1, cs = -1, address = -1; bool background = false; };   // background: the library says "scan": "background"

// The instance of a library that supplies pins (null for any other). The generated glue (lib_glue.cpp) defines it.
class PinLib;
PinLib* lvm_pinlib(int inst, PinWiring* wiring);
// True when a library of the running program holds this GPIO in one of its settings of type pin (0 to 63). The status light gives way to it.
bool lvm_lib_uses_pin(int pin);

class PinLib {
 public:
  uint8_t n = 0;                          // channels, set by the library
  uint8_t kind[PINLIB_MAX_CH] = {0};      // PinKind each channel is used as (espLadder fills it in)
  uint8_t pull[PINLIB_MAX_CH] = {0};      // inputs: 0 none, 1 up, 2 down
  uint8_t range[PINLIB_MAX_CH] = {0};     // analog: which of the pin group's ranges the tag picked (the library's own table says what that means)
  // val[]: inputs: what the last read gave. outputs: what to write, already inverted and held to its range.
  //   digital 0 or 1; analog the signal's unit x 1000 (12.5 mA is 12500); pulse in the count; pulse out the duty cycle 0 to 100.
  int32_t val[PINLIB_MAX_CH] = {0};
  int32_t freq[PINLIB_MAX_CH] = {0};      // pulse out: the frequency the tag asks for, Hz (a library with one frequency for all its pins ignores it). pulse in: the measured frequency, float bits
  int32_t width[PINLIB_MAX_CH] = {0};     // pulse in: the last pulse in microseconds

  // Each returns true when the chip answered. The defaults do nothing, so a chip with only inputs leaves out writeOutputs.
  virtual bool setup(PinBus&) { return true; }          // everything except turning outputs on: polarity, pull-ups, modes
  virtual bool readInputs(PinBus&) { return true; }     // fills val[] of the input channels
  virtual bool writeOutputs(PinBus&) { return true; }   // sends val[] of the output channels
  virtual bool enable(PinBus&) { return true; }         // makes the output channels outputs (the last step of start)

  // Power-up. The outputs are written at their off level BEFORE they are enabled, so nothing pulses on a chip whose output
  // register powers up at 1. A library cannot get the order wrong because it never calls these itself.
  bool start(PinBus& bus) { return setup(bus) && writeOutputs(bus) && enable(bus); }
  virtual ~PinLib() {}
};
