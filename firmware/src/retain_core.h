// Which retained tag values are written to flash, and when (main.cpp saveRetain). No Arduino here: test/retain_host.cpp drives it.
//
// Retain has one setting, the save period (retainPeriodS). Every retained tag is written that often, except the tags that are INPUTS
// (a digital, analog or pulse input, board or library): flash wears out, and an input that changes all day would be written
// every period. An input tag is written at most every RETAIN_INPUT_MS and only when its value has changed since the last write.
#pragma once
#include <stdint.h>
#include <string.h>
#include "ladder_vm.h"

#define RETAIN_INPUT_MS (15u * 60u * 1000u)

struct RetainGate {
  uint32_t lastOther = 0, lastInput = 0;
  int32_t saved[LVM_MAX_RETAIN];
  uint8_t savedOk[LVM_MAX_RETAIN];
  RetainGate() { reset(0); }
  void reset(uint32_t now) { lastOther = lastInput = now; memset(savedOk, 0, sizeof savedOk); }
  // A new program: the retained entries moved, so what was last written is no longer known by index (the timers keep running).
  void forget() { memset(savedOk, 0, sizeof savedOk); }
  // After the saved values were put back into the data table at power-up: those values are what flash holds.
  void prime(const LvmProgram* p, const int32_t* dt) {
    for (int i = 0; i < p->nRetain && i < LVM_MAX_RETAIN; i++) { saved[i] = dt[p->retain[i]]; savedOk[i] = 1; }
  }
  // The slot belongs to an input tag: a digital input (not a device value), or an analog or pulse input.
  static bool isInput(const LvmProgram* p, uint16_t slot) {
    for (int j = 0; j < p->nIn; j++) if (p->in[j].source != LVM_SRC_DEV && p->in[j].slot == slot) return true;
    for (int j = 0; j < p->nAio; j++) {
      const LvmAio& a = p->aio[j];
      int size = a.kind == LVM_AIO_PIN ? 3 : 1;
      if ((a.kind == LVM_AIO_AIN || a.kind == LVM_AIO_PIN) && slot >= a.slot && slot < a.slot + size) return true;
    }
    return false;
  }
  // The retained entries (indexes into p->retain) to write at `now`. They are counted as written.
  int due(const LvmProgram* p, const int32_t* dt, uint32_t now, uint16_t* idx) {
    if (!p->nRetain || !p->retainPeriodS) return 0;
    bool other = (uint32_t)(now - lastOther) >= (uint32_t)p->retainPeriodS * 1000u;
    bool input = (uint32_t)(now - lastInput) >= RETAIN_INPUT_MS;
    if (!other && !input) return 0;
    int n = 0; bool wroteInput = false;
    for (int i = 0; i < p->nRetain && i < LVM_MAX_RETAIN; i++) {
      int32_t v = dt[p->retain[i]];
      bool go;
      if (isInput(p, p->retain[i])) { go = input && (!savedOk[i] || saved[i] != v); if (go) wroteInput = true; }
      else go = other;
      if (go) { idx[n++] = (uint16_t)i; saved[i] = v; savedOk[i] = 1; }
    }
    if (other) lastOther = now;
    if (wroteInput) lastInput = now;
    return n;
  }
};
