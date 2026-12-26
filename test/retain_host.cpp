// Host test for firmware/src/retain_core.h (ticket 9): the other tags are written every retain period, the input tags (digital,
// analog, pulse) at most every 15 minutes and only when changed. Prints one line per check.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include "retain_core.h"

int main() {
  LvmProgram* p = (LvmProgram*)calloc(1, sizeof(LvmProgram));
  static int32_t dt[LVM_DT_SIZE];
  p->retainPeriodS = 30;
  // slot 10 a digital input, 20 a memory tag, 30..32 a pulse in tag (slot 30 the count), 40 an analog in, 50 a device value (not an input tag)
  p->nIn = 2;
  p->in[0].slot = 10; p->in[0].source = LVM_SRC_BOARD;
  p->in[1].slot = 50; p->in[1].source = LVM_SRC_DEV;
  p->nAio = 2;
  p->aio[0].slot = 30; p->aio[0].kind = LVM_AIO_PIN;
  p->aio[1].slot = 40; p->aio[1].kind = LVM_AIO_AIN;
  uint16_t slots[] = { 10, 20, 30, 31, 40, 50 };
  p->nRetain = 6; for (int i = 0; i < 6; i++) p->retain[i] = slots[i];
  printf("input slots: %d %d %d %d %d %d\n", RetainGate::isInput(p, 10), RetainGate::isInput(p, 20), RetainGate::isInput(p, 30), RetainGate::isInput(p, 31), RetainGate::isInput(p, 40), RetainGate::isInput(p, 50));
  RetainGate g; g.reset(0);
  uint16_t idx[LVM_MAX_RETAIN];
  auto show = [&](const char* what, uint32_t now) {
    int n = g.due(p, dt, now, idx);
    printf("%s (t=%us): %d", what, (unsigned)(now / 1000), n);
    for (int i = 0; i < n; i++) printf(" %d", p->retain[idx[i]]);
    printf("\n");
  };
  dt[10] = 1; dt[20] = 5; dt[30] = 7; dt[31] = 3; dt[40] = 900; dt[50] = 4;
  show("before the period", 10000);
  show("first period: the memory tag and the device value, inputs wait", 30000);
  show("next period", 60000);
  show("14 minutes", 14u * 60000u);
  dt[10] = 0;
  show("15 minutes: every input is written once (nothing is known of them yet), and the others", 15u * 60000u);
  show("no change, no write", 15u * 60000u + 30000);
  dt[40] = 901;
  show("an input changed 1 minute after its last write: it waits", 16u * 60000u);
  show("30 minutes: only the input that changed", 30u * 60000u);
  show("30 minutes and 30 s, nothing changed", 30u * 60000u + 30000);
  // after power-up the restored values are what flash holds: unchanged inputs are not written at all
  RetainGate h; h.reset(0); h.prime(p, dt);
  int n = h.due(p, dt, 15u * 60000u, idx);
  printf("primed, unchanged: %d written\n", n);
  // a longer period than 15 minutes for the others
  p->retainPeriodS = 3600;
  RetainGate k; k.reset(0);
  dt[10] = 1;
  n = k.due(p, dt, 15u * 60000u, idx);
  printf("period 1 h, at 15 min: %d written (the input, changed)\n", n);
  n = k.due(p, dt, 3600u * 1000u, idx);
  printf("period 1 h, at 1 h: %d written (the others)\n", n);
  return 0;
}
