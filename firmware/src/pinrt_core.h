// The pins libraries supply (library definition field "pins"): what runs between the program's pin entries (source 1) and the
// libraries' PinLib objects. No Arduino here, so test/pinrt_host.cpp drives it with a fake bus.
//
// Per scan, from main.cpp: readAll() once before the inputs are read, get() and put() for each pin entry, flush() once after the
// outputs are written. A chip is read only when the program uses one of its inputs, and written when an output changed or once a second.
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
#define PIN_REFRESH_MS 1000   // outputs that do not change are still written this often, so a chip with only outputs is noticed when it is lost
#define PIN_EVENTS 8
enum PinEvent : uint8_t { PEV_LOST = 1, PEV_BACK = 2 };
struct PinEvt { uint16_t seq = 0; uint8_t inst = 0, kind = 0; };

struct PinInst {
  PinLib* lib = nullptr;
  PinBus* bus = nullptr;
  uint8_t inv[PINLIB_MAX_CH] = {0};      // outputs: 1 when the off level is high (an inverted digital or pulse output)
  int32_t sent[PINLIB_MAX_CH] = {0};     // what the chip was last given
  bool sentValid = false;                // sent[] is what the chip holds
  bool hasIn = false, hasOut = false;
  bool bg = false;                       // the library says "scan": "background": its chip is read and written by bgStep(), not in the scan
  bool ok = true;                        // the last transfer was answered
  uint8_t fails = 0;                     // transfers that failed in a row
  bool lost = false;
  uint32_t lastWrite = 0;                // when the outputs were last written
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

// The numbers after a library's settings (compiler.js sends them): [groups, then per group: its pin count, its number of ranges and
// the min and max of each (x 1000)], and last of all the place where they start. Channel ch, range r -> [min, max]. False: none.
static inline bool pinRange(const LvmLib& l, int ch, int r, int32_t* mn, int32_t* mx) {
  if (l.nArgs < 2) return false;
  int p = l.args[l.nArgs - 1], end = l.nArgs - 1;
  if (p < 0 || p >= end) return false;
  int ng = l.args[p++], first = 0;
  for (int g = 0; g < ng && p + 1 < end; g++) {
    int count = l.args[p], nr = l.args[p + 1];
    p += 2;
    if (nr < 0 || p + 2 * nr > end) return false;
    if (ch < first + count) { if (r < 0 || r >= nr) return false; *mn = l.args[p + 2 * r]; *mx = l.args[p + 2 * r + 1]; return true; }
    first += count; p += 2 * nr;
  }
  return false;
}
static inline bool pinIsOut(uint8_t k) { return k == PIN_DOUT || k == PIN_AOUT || k == PIN_POUT; }
static inline bool pinIsIn(uint8_t k) { return k == PIN_DIN || k == PIN_AIN || k == PIN_PIN; }

// The level an output is at when off: digital 0 (1 inverted), pulse out duty 0 (100 inverted), analog 0, or the lowest value of its
// range when 0 is outside it.
static inline int32_t offLevel(const LvmProgram* p, int inst, int ch, uint8_t kind, uint8_t inv) {
  if (kind == PIN_AOUT) {
    int32_t mn = 0, mx = 0, r = 0;
    for (int j = 0; j < p->nAio; j++) if (p->aio[j].source == LVM_SRC_LIB && p->aio[j].index == inst && p->aio[j].number == ch) r = p->aio[j].range;
    if (inst < p->nLib && pinRange(p->lib[inst], ch, r, &mn, &mx)) return (mn <= 0 && mx >= 0) ? 0 : mn;
    return 0;
  }
  return kind == PIN_POUT ? (inv ? 100 : 0) : (inv ? 1 : 0);
}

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
  void bind(int i, PinLib* lib, PinBus* bus, bool background = false) {
    if (i < 0 || i >= LVM_MAX_LIB) return;
    inst[i] = PinInst();
    inst[i].lib = lib; inst[i].bus = bus; inst[i].bg = background;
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
      memset(l->range, 0, sizeof l->range);
      for (int j = 0; j < p->nIn; j++) {
        const LvmInput& e = p->in[j];
        if (e.source == LVM_SRC_LIB && e.index == i && e.number < l->n) { nk[e.number] = PIN_DIN; np[e.number] = e.mode; s.keepIn[e.number] = (e.flags & LVM_IN_RETAIN) ? 1 : 0; s.offIn[e.number] = e.invert ? 1 : 0; }
      }
      for (int j = 0; j < p->nOut; j++) {
        const LvmOutput& e = p->out[j];
        if (e.source == LVM_SRC_LIB && e.index == i && e.number < l->n) { nk[e.number] = PIN_DOUT; ni[e.number] = e.invert ? 1 : 0; }
      }
      for (int j = 0; j < p->nAio; j++) {   // analog and pulse pins
        const LvmAio& a = p->aio[j];
        if (a.source != LVM_SRC_LIB || a.index != i || a.number >= l->n) continue;
        int c = a.number;
        l->range[c] = a.range;
        switch (a.kind) {
          case LVM_AIO_AIN: nk[c] = PIN_AIN; s.keepIn[c] = (a.flags & LVM_AIO_RETAIN) ? 1 : 0; break;
          case LVM_AIO_PIN: nk[c] = PIN_PIN; np[c] = a.flags & 3; s.keepIn[c] = (a.flags & LVM_AIO_RETAIN) ? 1 : 0; break;
          case LVM_AIO_AOUT: nk[c] = PIN_AOUT; break;
          case LVM_AIO_POUT: nk[c] = PIN_POUT; ni[c] = (a.flags & 16) ? 1 : 0; l->freq[c] = (int32_t)a.param; break;   // the start frequency, until the scan writes the tag's
        }
      }
      for (int c = 0; c < l->n; c++) {
        if (pinIsOut(nk[c])) {
          if (prevKind[c] != nk[c]) l->val[c] = offLevel(p, i, c, nk[c], ni[c]);   // a new output starts at its off level
          s.inv[c] = ni[c]; l->kind[c] = nk[c]; s.hasOut = true;
        } else if (pinIsOut(prevKind[c])) { l->kind[c] = prevKind[c]; if (prevKind[c] == PIN_DOUT) l->val[c] = s.inv[c]; s.hasOut = true; }   // no longer driven: stays an output as it is
        else { l->kind[c] = nk[c]; l->val[c] = 0; }
        l->pull[c] = np[c];
        if (pinIsIn(nk[c])) s.hasIn = true;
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
      if (s.ok) { memcpy(s.sent, s.lib->val, sizeof s.sent); s.sentValid = true; s.fails = 0; s.lastWrite = now_; }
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
    for (int c = 0; c < s.lib->n; c++) if (pinIsIn(s.lib->kind[c]) && !s.keepIn[c]) s.lib->val[c] = s.offIn[c];
    note(i, PEV_LOST);
  }
  void note(int i, uint8_t kind) { PinEvt& e = ev[evSeq % PIN_EVENTS]; e.seq = evSeq; e.inst = (uint8_t)i; e.kind = kind; evSeq++; }
  // Before the scan: every chip the program reads an input from. A lost chip is left alone, and so is a background one.
  void readAll() {
    for (int i = 0; i < LVM_MAX_LIB; i++) {
      PinInst& s = inst[i];
      if (!s.lib || !s.bus || !s.hasIn || s.lost || s.bg) continue;
      result(i, s.lib->readInputs(*s.bus));
    }
  }
  // After the scan: every chip whose outputs changed since the last write, or were last written a second ago (all of them with force). Background chips: bgStep().
  void flush(bool force = false) {
    for (int i = 0; i < LVM_MAX_LIB; i++) if (!inst[i].bg) flushOne(i, force);
  }
  void flushOne(int i, bool force) {
    PinInst& s = inst[i];
    if (!s.lib || !s.bus || !s.hasOut || s.lost) return;
    bool changed = force || !s.sentValid || now_ - s.lastWrite >= PIN_REFRESH_MS;
    for (int c = 0; !changed && c < s.lib->n; c++) if (pinIsOut(s.lib->kind[c]) && s.lib->val[c] != s.sent[c]) changed = true;
    if (!changed) return;
    int32_t snap[PINLIB_MAX_CH]; memcpy(snap, s.lib->val, sizeof snap);   // a scan may change val[] while a background write is on its way
    result(i, s.lib->writeOutputs(*s.bus));
    if (s.ok) { memcpy(s.sent, snap, sizeof s.sent); s.sentValid = true; s.lastWrite = now_; }
  }
  // From a background task: reads and writes every chip whose library says "scan": "background", one after the other. The scan only
  // looks at the latest values. Returns true when a chip was talked to (the task rests a little when none was).
  bool bgStep(uint32_t now) {
    now_ = now;
    bool did = false;
    for (int i = 0; i < LVM_MAX_LIB; i++) {
      PinInst& s = inst[i];
      if (!s.lib || !s.bus || !s.bg || s.lost || !(s.hasIn || s.hasOut)) continue;
      did = true;
      if (s.hasIn) result(i, s.lib->readInputs(*s.bus));
      flushOne(i, false);
    }
    return did;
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
  // The scan's side of the pins. get and put are one digital pin; readAio and writeAio are the program's analog and pulse tags.
  bool get(int i, int ch) const {
    if (i < 0 || i >= LVM_MAX_LIB || !inst[i].lib || ch < 0 || ch >= inst[i].lib->n) return false;
    return inst[i].lib->val[ch] != 0;
  }
  void put(int i, int ch, bool v) {
    if (i < 0 || i >= LVM_MAX_LIB || !inst[i].lib || ch < 0 || ch >= inst[i].lib->n) return;
    inst[i].lib->val[ch] = v ? 1 : 0;
  }
  // Before the scan: analog and pulse inputs into the data table. A retained one of a lost chip keeps what the tag holds.
  void readAio(const LvmProgram* p, int32_t* dt) {
    for (int j = 0; j < p->nAio; j++) {
      const LvmAio& a = p->aio[j];
      if (a.source != LVM_SRC_LIB || a.index >= LVM_MAX_LIB || !inst[a.index].lib || a.number >= inst[a.index].lib->n) continue;
      if (a.kind != LVM_AIO_AIN && a.kind != LVM_AIO_PIN) continue;
      if (!holds(a.index, a.number)) continue;
      PinLib* l = inst[a.index].lib;
      dt[a.slot] = l->val[a.number];
      if (a.kind == LVM_AIO_PIN) { dt[a.slot + 1] = l->freq[a.number]; dt[a.slot + 2] = l->width[a.number]; }
    }
  }
  // After the scan, before flush: analog outputs held to their range, pulse outputs as duty (inverted when asked) and frequency.
  void writeAio(const LvmProgram* p, const int32_t* dt) {
    for (int j = 0; j < p->nAio; j++) {
      const LvmAio& a = p->aio[j];
      if (a.source != LVM_SRC_LIB || a.index >= LVM_MAX_LIB || !inst[a.index].lib || a.number >= inst[a.index].lib->n) continue;
      PinInst& s = inst[a.index]; PinLib* l = s.lib; int c = a.number;
      if (a.kind == LVM_AIO_AOUT) {
        int32_t v = dt[a.slot];
        int32_t mn, mx;
        if (a.index < p->nLib && pinRange(p->lib[a.index], c, a.range, &mn, &mx)) v = v < mn ? mn : v > mx ? mx : v;
        l->val[c] = v;
      } else if (a.kind == LVM_AIO_POUT) {
        int32_t d = dt[a.slot] < 0 ? 0 : dt[a.slot] > 100 ? 100 : dt[a.slot];
        l->val[c] = (a.flags & 16) ? 100 - d : d;
        l->freq[c] = dt[a.slot + 1];
      }
    }
  }
  // Every output the program drives goes to its off level (stop, or a new program replacing this one).
  void outputsOff(const LvmProgram* p) {
    for (int j = 0; j < p->nOut; j++) {
      const LvmOutput& e = p->out[j];
      if (e.source == LVM_SRC_LIB) put(e.index, e.number, e.invert != 0);
    }
    for (int j = 0; j < p->nAio; j++) {
      const LvmAio& a = p->aio[j];
      if (a.source != LVM_SRC_LIB || a.index >= LVM_MAX_LIB || !inst[a.index].lib || a.number >= inst[a.index].lib->n) continue;
      if (a.kind == LVM_AIO_AOUT || a.kind == LVM_AIO_POUT) inst[a.index].lib->val[a.number] = offLevel(p, a.index, a.number, a.kind == LVM_AIO_AOUT ? PIN_AOUT : PIN_POUT, a.kind == LVM_AIO_POUT && (a.flags & 16));
    }
    for (int i = 0; i < LVM_MAX_LIB; i++) flushOne(i, true);   // background chips too: the program has stopped
  }
};
