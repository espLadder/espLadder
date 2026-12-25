// The pins libraries supply (library definition field "pins"): what runs between the program's pin entries (source 1) and the
// libraries' PinLib objects. No Arduino here, so test/pinrt_host.cpp drives it with a fake bus.
//
// Per scan, from main.cpp: readAll() once before the inputs are read, get() and put() for each pin entry, flush() once after the
// outputs are written. A chip is read only when the program uses one of its inputs, and written only when an output changed.
// A library is a PinLib (pinlib.h): the program load makes new objects every time, so what must survive an online edit is kept here.
//
// A chip that stops answering: PIN_LOST_AFTER transfers in a row that fail count as lost. Until then the last value stays.
// A lost chip is not talked to in the scan at all (so the scan never waits for it): its inputs go off, or keep the last value when
// the tag has Retain, and retry() (called about every 250 ms from a background task, never from the scan) tries it once a second,
// setting it up from the start and writing the outputs again. Both changes are kept as events for the Console.
#pragma once
#include <stdint.h>
#include <string.h>
#include "ladder_vm.h"
#include "pinlib.h"

#define PIN_LOST_AFTER 3      // failed transfers in a row before a chip counts as lost
#define PIN_RETRY_MS 1000     // a lost chip is tried again this often
#define PIN_EVENTS 8
enum PinEvent : uint8_t { PEV_LOST = 1, PEV_BACK = 2 };
struct PinEvt { uint16_t seq = 0; uint8_t inst = 0, kind = 0; };

struct PinInst {
  PinLib* lib = nullptr;
  PinBus* bus = nullptr;
  uint8_t inv[PINLIB_MAX_CH] = {0};      // outputs: 1 when the off level is high (an inverted output)
  int32_t sent[PINLIB_MAX_CH] = {0};     // what the chip was last given
  bool sentValid = false;                // sent[] is what the chip holds
  bool hasIn = false, hasOut = false;
  bool ok = true;                        // the last transfer was answered
  uint8_t fails = 0;                     // transfers that failed in a row
  bool lost = false;
  uint32_t nextTry = 0;                  // when a lost chip is tried again
  uint8_t keepIn[PINLIB_MAX_CH] = {0};   // inputs: 1 when the tag has Retain (keeps its last value while the chip is lost)
  uint8_t offIn[PINLIB_MAX_CH] = {0};    // inputs: the library value that reads as "off" in the tag (1 for an inverted input)
};
// What an online edit keeps of a library instance, checked against the library's hash so another library never inherits it.
struct PinKeep {
  bool valid = false;
  uint32_t hash = 0;
  uint8_t n = 0;
  uint8_t kind[PINLIB_MAX_CH] = {0};
  uint8_t inv[PINLIB_MAX_CH] = {0};
  int32_t val[PINLIB_MAX_CH] = {0};
};

class PinRuntime {
 public:
  PinInst inst[LVM_MAX_LIB];
  PinKeep keep[LVM_MAX_LIB];
  PinEvt ev[PIN_EVENTS];                 // the last events, newest at ev[(evSeq - 1) % PIN_EVENTS]
  uint16_t evSeq = 0;                    // how many events there have been (counts up, wraps)
  uint32_t now_ = 0;                     // the clock, set by the owner (milliseconds)
  void clock(uint32_t ms) { now_ = ms; }
  bool answering(int i) const { return i >= 0 && i < LVM_MAX_LIB && inst[i].lib && !inst[i].lost; }
  // The value of an input is usable. False for a retained input whose chip is lost: the tag keeps what it holds.
  bool holds(int i, int ch) const {
    if (i < 0 || i >= LVM_MAX_LIB || !inst[i].lib || ch < 0 || ch >= PINLIB_MAX_CH) return true;
    return !(inst[i].lost && inst[i].keepIn[ch]);
  }

  // Before the libraries of the running program are detached: remember what an online edit must not lose.
  void save(const LvmProgram* old) {
    for (int i = 0; i < LVM_MAX_LIB; i++) keep[i].valid = false;
    if (!old) return;
    for (int i = 0; i < old->nLib && i < LVM_MAX_LIB; i++) {
      PinLib* l = inst[i].lib;
      if (!l) continue;
      PinKeep& k = keep[i];
      k.valid = true; k.hash = old->lib[i].hash; k.n = l->n;
      memcpy(k.kind, l->kind, sizeof k.kind); memcpy(k.inv, inst[i].inv, sizeof k.inv); memcpy(k.val, l->val, sizeof k.val);
    }
  }
  // After the libraries of the new program are attached: instance i is this object on this bus (null lib: not a pin library).
  void bind(int i, PinLib* lib, PinBus* bus) {
    if (i < 0 || i >= LVM_MAX_LIB) return;
    inst[i] = PinInst();
    inst[i].lib = lib; inst[i].bus = bus;
  }
  void unbindAll() { for (int i = 0; i < LVM_MAX_LIB; i++) inst[i] = PinInst(); }

  // Reads the program's pin entries into the libraries' arrays. keepOutputs (an online edit): an output the new program
  // still drives keeps the level it has, one it no longer drives stays an output at its off level, so nothing blinks.
  void configure(const LvmProgram* p, bool keepOutputs) {
    for (int i = 0; i < LVM_MAX_LIB; i++) {
      PinInst& s = inst[i];
      s.hasIn = s.hasOut = false;
      if (!s.lib) continue;
      PinLib* l = s.lib;
      uint8_t prevKind[PINLIB_MAX_CH]; memset(prevKind, 0, sizeof prevKind);
      const PinKeep& k = keep[i];
      if (keepOutputs && k.valid && i < p->nLib && k.hash == p->lib[i].hash && k.n == l->n) {
        memcpy(prevKind, k.kind, sizeof prevKind); memcpy(s.inv, k.inv, sizeof s.inv); memcpy(l->val, k.val, sizeof l->val);
        s.sentValid = true; memcpy(s.sent, k.val, sizeof s.sent);   // the chip still holds them
      } else { memset(s.inv, 0, sizeof s.inv); memset(l->val, 0, sizeof l->val); s.sentValid = false; }
      uint8_t nk[PINLIB_MAX_CH]; memset(nk, 0, sizeof nk);
      uint8_t np[PINLIB_MAX_CH]; memset(np, 0, sizeof np);
      uint8_t ni[PINLIB_MAX_CH]; memset(ni, 0, sizeof ni);
      memset(s.keepIn, 0, sizeof s.keepIn); memset(s.offIn, 0, sizeof s.offIn);
      for (int j = 0; j < p->nIn; j++) {
        const LvmInput& e = p->in[j];
        if (e.source == LVM_SRC_LIB && e.index == i && e.number < l->n) { nk[e.number] = PIN_DIN; np[e.number] = e.mode; s.keepIn[e.number] = (e.flags & LVM_IN_RETAIN) ? 1 : 0; s.offIn[e.number] = e.invert ? 1 : 0; }
      }
      for (int j = 0; j < p->nOut; j++) {
        const LvmOutput& e = p->out[j];
        if (e.source == LVM_SRC_LIB && e.index == i && e.number < l->n) { nk[e.number] = PIN_DOUT; ni[e.number] = e.invert ? 1 : 0; }
      }
      for (int c = 0; c < l->n; c++) {
        if (nk[c] == PIN_DOUT) {
          if (prevKind[c] != PIN_DOUT) l->val[c] = ni[c];   // a new output starts at its off level
          s.inv[c] = ni[c]; l->kind[c] = PIN_DOUT; s.hasOut = true;
        } else if (prevKind[c] == PIN_DOUT) { l->kind[c] = PIN_DOUT; l->val[c] = s.inv[c]; s.hasOut = true; }
        else { l->kind[c] = nk[c]; l->val[c] = 0; }
        l->pull[c] = np[c];
        if (nk[c] == PIN_DIN) s.hasIn = true;
      }
    }
  }
  // Sets every library chip up (outputs off first, then enabled). False when a chip did not answer: it counts as lost at once.
  bool startAll() {
    bool all = true;
    for (int i = 0; i < LVM_MAX_LIB; i++) {
      PinInst& s = inst[i];
      if (!s.lib || !s.bus || !(s.hasIn || s.hasOut)) continue;
      s.ok = s.lib->start(*s.bus);
      if (s.ok) { memcpy(s.sent, s.lib->val, sizeof s.sent); s.sentValid = true; s.fails = 0; }
      else { s.sentValid = false; all = false; s.fails = PIN_LOST_AFTER; goLost(i); }
    }
    return all;
  }
  // One transfer's result: three failures in a row make the chip lost.
  void result(int i, bool ok) {
    PinInst& s = inst[i];
    s.ok = ok;
    if (ok) { s.fails = 0; return; }
    if (s.fails < 255) s.fails++;
    if (s.fails >= PIN_LOST_AFTER) goLost(i);
  }
  void goLost(int i) {
    PinInst& s = inst[i];
    if (s.lost) return;
    s.lost = true; s.nextTry = now_ + PIN_RETRY_MS;
    for (int c = 0; c < s.lib->n; c++) if (s.lib->kind[c] == PIN_DIN && !s.keepIn[c]) s.lib->val[c] = s.offIn[c];
    note(i, PEV_LOST);
  }
  void note(int i, uint8_t kind) { PinEvt& e = ev[evSeq % PIN_EVENTS]; e.seq = evSeq; e.inst = (uint8_t)i; e.kind = kind; evSeq++; }
  // Before the scan: every chip the program reads an input from. A lost chip is left alone.
  void readAll() {
    for (int i = 0; i < LVM_MAX_LIB; i++) {
      PinInst& s = inst[i];
      if (!s.lib || !s.bus || !s.hasIn || s.lost) continue;
      result(i, s.lib->readInputs(*s.bus));
    }
  }
  // From a background task, never from the scan: tries each lost chip once a second. When one answers it is set up from the
  // start (outputs written off, then enabled) and the next flush writes the outputs the program holds.
  void retry(uint32_t now) {
    now_ = now;
    for (int i = 0; i < LVM_MAX_LIB; i++) {
      PinInst& s = inst[i];
      if (!s.lib || !s.bus || !s.lost || (int32_t)(now - s.nextTry) < 0) continue;
      if (s.lib->start(*s.bus)) { s.sentValid = false; s.fails = 0; s.lost = false; note(i, PEV_BACK); }
      else s.nextTry = now + PIN_RETRY_MS;
    }
  }
  bool get(int i, int ch) const {
    if (i < 0 || i >= LVM_MAX_LIB || !inst[i].lib || ch < 0 || ch >= inst[i].lib->n) return false;
    return inst[i].lib->val[ch] != 0;
  }
  void put(int i, int ch, bool v) {
    if (i < 0 || i >= LVM_MAX_LIB || !inst[i].lib || ch < 0 || ch >= inst[i].lib->n) return;
    inst[i].lib->val[ch] = v ? 1 : 0;
  }
  // After the scan: every chip whose outputs changed since the last write (all of them with force).
  void flush(bool force = false) {
    for (int i = 0; i < LVM_MAX_LIB; i++) {
      PinInst& s = inst[i];
      if (!s.lib || !s.bus || !s.hasOut || s.lost) continue;
      bool changed = force || !s.sentValid;
      for (int c = 0; !changed && c < s.lib->n; c++) if (s.lib->kind[c] == PIN_DOUT && s.lib->val[c] != s.sent[c]) changed = true;
      if (!changed) continue;
      result(i, s.lib->writeOutputs(*s.bus));
      if (s.ok) { memcpy(s.sent, s.lib->val, sizeof s.sent); s.sentValid = true; }
    }
  }
  // Every output the program drives goes to its off level (stop, or a new program replacing this one).
  void outputsOff(const LvmProgram* p) {
    for (int j = 0; j < p->nOut; j++) {
      const LvmOutput& e = p->out[j];
      if (e.source == LVM_SRC_LIB) put(e.index, e.number, e.invert != 0);
    }
    flush(true);
  }
};
