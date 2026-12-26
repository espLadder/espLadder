// Ladder bytecode VM. No Arduino dependency so it can be built and tested on a PC.
// Package format (LDR6) is documented in editor/js/package.js. Semantics mirror editor/js/vm.js.
#pragma once
#include <stdint.h>
#include <stddef.h>

// Limits of one program. Every count in the package is a u16, so raising one needs no new package format.
// editor/js/package.js LIMITS has the same numbers (test/run.js checks they agree).
#define LVM_DT_SIZE 1024
#define LVM_MAX_IN 256
#define LVM_MAX_OUT 256
#define LVM_MAX_INIT 512
#define LVM_MAX_PROG 16
#define LVM_STACK 16
#define LVM_MAX_CALL 8
#define LVM_MAX_LIB 16
#define LVM_LIB_ARGS 8     // arguments of a library function call
#define LVM_LIB_CFG 32     // numbers a library instance gets with the program: its settings and, for a library with pins, its ranges (pinrt_core.h pinRange)
#define LVM_MAX_DEV 32
#define LVM_MAX_GPIO 64  // a source 0 entry names a GPIO below this
#define LVM_MAX_CH 64    // a source 1 entry names a channel below this (pinlib.h PINLIB_MAX_CH)
#define LVM_MAX_FORCE 64  // forces installed at once (editor/js/force.js MAX_FORCES)
#define LVM_MAX_RETAIN 256  // retained slots (editor/js/compiler.js MAX_RETAIN)
#define LVM_MAX_AIO 128  // analog and pulse pins (tag kinds analog in/out, pulse in/out)

enum LvmOp : uint8_t {
  LVM_SOR = 0x01, LVM_EOR = 0x02,
  LVM_XIC = 0x10, LVM_XIO = 0x11,
  LVM_OTE = 0x20, LVM_OTL = 0x21, LVM_OTU = 0x22,
  LVM_BRS = 0x30, LVM_BRN = 0x31, LVM_BRE = 0x32,
  LVM_EQU = 0x40, LVM_NEQ = 0x41, LVM_GRT = 0x42, LVM_LES = 0x43, LVM_GEQ = 0x44, LVM_LEQ = 0x45,
  LVM_ADD = 0x50, LVM_SUB = 0x51, LVM_MUL = 0x52, LVM_DIV = 0x53, LVM_MOV = 0x54, LVM_CLR = 0x55, LVM_SCL = 0x56,
  LVM_TON = 0x60, LVM_TOF = 0x61, LVM_RTO = 0x62, LVM_CTU = 0x63, LVM_CTD = 0x64, LVM_RES = 0x65, LVM_ONS = 0x66, LVM_TP = 0x67,
  LVM_JSR = 0x70, LVM_RET = 0x71,
  LVM_LIB = 0x80,
};

enum LvmMode : uint8_t { LVM_M_SCAN = 0, LVM_M_TIMER = 1, LVM_M_START = 2, LVM_M_CALL = 3, LVM_M_OFF = 4 };

enum LvmErr {
  LVM_OK = 0, LVM_E_SHORT = 1, LVM_E_MAGIC = 2, LVM_E_VERSION = 3, LVM_E_CRC = 4,
  LVM_E_SIZE = 5, LVM_E_IO = 6, LVM_E_CODE = 7, LVM_E_MEM = 8,
  LVM_E_LIBMISSING = 9,  // program uses a library that is not in this firmware
  LVM_E_LIBHASH = 10,    // the library in this firmware differs from the editor's (build and flash again)
  LVM_E_OLD = 11,        // an LDR3, LDR4 or LDR5 package: "This program is from an older espLadder. Download it again."
};

// A force holds one data table slot at a value whatever the program does. Forces are not part of a package:
// they are sent on their own (POST /api/force) and kept by the runtime.
struct LvmForce { uint16_t slot; int32_t value; };

// What a pin entry points at is its source, never the size of its number:
//   LVM_SRC_BOARD  a GPIO of the board itself, number is the GPIO
//   LVM_SRC_LIB    a pin a library supplies: index is the library instance, number is the channel
//   LVM_SRC_DEV    a device value about the board (inputs only, kept in LvmProgram::dev): number is the source id
// range picks one of a library pin's ranges (analog). flags of an input: bit 0 (LVM_IN_RETAIN) the tag has Retain, so a lost library chip
// leaves it at its last value instead of off.
#define LVM_IN_RETAIN 1
#define LVM_AIO_RETAIN 32   // the same for an analog or pulse input entry (flags bit 5)
// A device value above the fixed ones: DEV_LIB_BASE + library number is "<library> answering" (1 when its chip does, editor/js/model.js).
#define DEV_LIB_BASE 64
enum LvmSource : uint8_t { LVM_SRC_BOARD = 0, LVM_SRC_LIB = 1, LVM_SRC_DEV = 2 };
struct LvmInput { uint16_t slot; uint8_t source; uint8_t index; uint16_t number; uint8_t mode; uint8_t invert; uint8_t range; uint8_t flags; };
struct LvmOutput { uint16_t slot; uint8_t source; uint8_t index; uint16_t number; uint8_t mode; uint8_t invert; uint8_t range; uint8_t flags; };
struct LvmDev { uint16_t slot; uint16_t src; };
// An analog or pulse pin. kind: LVM_AIO_*. Slots used: analog in/out 1, pulse in 3 (count, FREQ as float, WIDTH us),
// pulse out 2 (duty 0..100, FREQ Hz). flags: bits 0-1 pull (0 none, 1 up, 2 down), bits 2-3 edge (0 rising, 1 falling,
// 2 both), bit 4 invert. param: pulse in noise filter (us), pulse out start frequency (Hz).
enum LvmAioKind : uint8_t { LVM_AIO_AIN = 1, LVM_AIO_AOUT = 2, LVM_AIO_PIN = 3, LVM_AIO_POUT = 4 };
struct LvmAio { uint16_t slot; uint8_t source; uint8_t index; uint16_t number; uint8_t kind; uint8_t flags; uint8_t range; uint8_t pad; uint32_t param; };
struct LvmInit { uint16_t slot; int32_t value; };
struct LvmLib { char name[24]; uint32_t hash; uint8_t nArgs; int32_t args[LVM_LIB_CFG]; };
struct LvmArg { int32_t i; const char* s; };
struct LvmRoutine { uint8_t mode; uint32_t intervalMs; uint16_t off; uint16_t len; };

struct LvmProgram {
  uint16_t scanMs;
  uint16_t nSlots;
  uint16_t nIn, nOut, nProg, nDev;
  uint16_t nInit;
  LvmInput in[LVM_MAX_IN];
  LvmOutput out[LVM_MAX_OUT];
  LvmDev dev[LVM_MAX_DEV];
  uint16_t nAio;
  LvmAio aio[LVM_MAX_AIO];
  LvmInit init[LVM_MAX_INIT];
  LvmRoutine prog[LVM_MAX_PROG];
  uint16_t nLib;
  LvmLib lib[LVM_MAX_LIB];
  uint16_t strLen;
  const uint8_t* strings;  // points into the owned buffer below
  uint16_t nRetain;
  uint16_t retainPeriodS;
  uint16_t retain[LVM_MAX_RETAIN];
  uint16_t codeLen;
  uint8_t* code;  // owned, release with lvm_free (string constants follow the code)
};

// Per program run state (timer based routines and the start-once flag).
struct LvmRuntime {
  bool started;
  uint32_t acc[LVM_MAX_PROG];
  // Own run time of each program in microseconds (calls into other programs are counted for the callee), measured only when a clock is set.
  uint32_t accUs[LVM_MAX_PROG];  // being added up during the current scan
  uint32_t us[LVM_MAX_PROG];     // last scan in which the program ran
  uint32_t usMax[LVM_MAX_PROG];  // longest since load
  uint16_t ran;                  // bit per program that ran in the current scan
};
// Optional microsecond clock. With it set, lvm_scan fills LvmRuntime::us and usMax. Two clock reads per program run.
void lvm_set_clock(uint32_t (*fn)(void));

uint32_t lvm_crc32(const uint8_t* data, size_t len);
// Parses and statically verifies a package into *p. LvmProgram is large (about 12 KB): never put one on a task's stack.
// Returns LVM_OK or an LvmErr (LVM_E_OLD for LDR3, LDR4 and LDR5: the editor wrote the program for an older espLadder).
int lvm_parse(const uint8_t* buf, size_t len, LvmProgram* p);
void lvm_free(LvmProgram* p);
// Clears the data table, applies initial values and resets the runtime. Call after loading and on restart.
void lvm_reset(const LvmProgram* p, int32_t* dt, LvmRuntime* rt);
// Bumpless program change: like lvm_reset but keeps the values of the first oldSlots slots and the runtime state.
void lvm_keep(const LvmProgram* p, int32_t* dt, LvmRuntime* rt, int oldSlots);
// Runs one scan. elapsedMs is the time since the previous scan. The program must have passed lvm_parse.
void lvm_scan(const LvmProgram* p, int32_t* dt, LvmRuntime* rt, uint32_t elapsedMs);
// Writes every force into the data table. Mirrors applyForces in editor/js/vm.js.
// Call it twice per scan: after the inputs are read (so the program sees the forced value) and again
// after lvm_scan, before the outputs are written (so a forced output reaches the pin).
void lvm_apply_forces(int32_t* dt, const LvmForce* f, int n, int nSlots);

// Library hooks. The firmware gets them from the generated lib_glue.cpp, tests provide their own.
// lvm_lib_attach: create the instance (inst = index in the package's library table), 0 or an LvmErr.
int lvm_lib_attach(int inst, const LvmLib* lib);
void lvm_lib_detach(void);
// Called for a LIB instruction whose rung is true. ret gets the result bits (int, or float bits).
void lvm_lib_call(int inst, int fn, const LvmArg* args, int nArgs, int32_t* ret);
// Called once after each scan (flush the display, and so on).
void lvm_lib_post(void);
// Detaches old instances and attaches the program's libraries. Returns 0 or an LvmErr.
int lvm_libs_attach(const LvmProgram* p);
