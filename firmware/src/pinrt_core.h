// The pins libraries supply (library definition field "pins"): what runs between the program's pin entries (source 1) and the
// libraries' PinLib objects. No Arduino here, so test/pinrt_host.cpp drives it with a fake bus.
//
// Per scan, from main.cpp: readAll() once before the inputs are read, get() and put() for each pin entry, flush() once after the
// outputs are written. A chip is read only when the program uses one of its inputs, and written only when an output changed.
// A library is a PinLib (pinlib.h): the program load makes new objects every time, so what must survive an online edit is kept here.
#pragma once
#include <stdint.h>
#include <string.h>
#include "ladder_vm.h"
#include "pinlib.h"

struct PinInst {
  PinLib* lib = nullptr;
  PinBus* bus = nullptr;
  uint8_t inv[PINLIB_MAX_CH] = {0};      // outputs: 1 when the off level is high (an inverted output)
  int32_t sent[PINLIB_MAX_CH] = {0};     // what the chip was last given
  bool sentValid = false;                // sent[] is what the chip holds
  bool hasIn = false, hasOut = false;
  bool ok = true;                        // the last transfer was answered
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
      for (int j = 0; j < p->nIn; j++) {
        const LvmInput& e = p->in[j];
        if (e.source == LVM_SRC_LIB && e.index == i && e.number < l->n) { nk[e.number] = PIN_DIN; np[e.number] = e.mode; }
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
  // Sets every library chip up (outputs off first, then enabled). False when a chip did not answer.
  bool startAll() {
    bool all = true;
    for (int i = 0; i < LVM_MAX_LIB; i++) {
      PinInst& s = inst[i];
      if (!s.lib || !s.bus || !(s.hasIn || s.hasOut)) continue;
      s.ok = s.lib->start(*s.bus);
      if (s.ok) { memcpy(s.sent, s.lib->val, sizeof s.sent); s.sentValid = true; } else { s.sentValid = false; all = false; }
    }
    return all;
  }
  // Before the scan: every chip the program reads an input from.
  void readAll() {
    for (int i = 0; i < LVM_MAX_LIB; i++) {
      PinInst& s = inst[i];
      if (!s.lib || !s.bus || !s.hasIn) continue;
      s.ok = s.lib->readInputs(*s.bus);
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
      if (!s.lib || !s.bus || !s.hasOut) continue;
      bool changed = force || !s.sentValid;
      for (int c = 0; !changed && c < s.lib->n; c++) if (s.lib->kind[c] == PIN_DOUT && s.lib->val[c] != s.sent[c]) changed = true;
      if (!changed) continue;
      s.ok = s.lib->writeOutputs(*s.bus);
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
