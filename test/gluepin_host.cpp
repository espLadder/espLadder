// Host test for lvm_lib_uses_pin in the generated glue (editor/js/libgen.js): a library says which pins its settings hold.
// Usage: gluepin_host <hash> <name> <pin setting> <other pin setting>. test/run.js checks what it prints.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include "Arduino.h"
#include "ladder_vm.h"
#include "pinlib.h"
int main(int argc, char** argv) {
  if (argc < 5) return 2;
  LvmLib l; memset(&l, 0, sizeof l);
  strncpy(l.name, argv[2], sizeof l.name - 1);
  l.hash = (uint32_t)strtoul(argv[1], nullptr, 0);
  l.nArgs = 2; l.args[0] = atoi(argv[3]); l.args[1] = atoi(argv[4]);
  printf("before: %d\n", lvm_lib_uses_pin(l.args[0]));
  int e = lvm_lib_attach(0, &l);
  printf("attach: %d\n", e);
  printf("used: %d\n", lvm_lib_uses_pin(l.args[0]));
  printf("other: %d\n", lvm_lib_uses_pin(l.args[0] == 7 ? 8 : 7));
  printf("unset: %d %d %d\n", lvm_lib_uses_pin(-1), lvm_lib_uses_pin(64), lvm_lib_uses_pin(63));
  printf("second setting: %d\n", lvm_lib_uses_pin(l.args[1]));
  lvm_lib_detach();
  printf("after detach: %d %d\n", lvm_lib_uses_pin(l.args[0]), lvm_lib_uses_pin(l.args[1]));
  return 0;
}
