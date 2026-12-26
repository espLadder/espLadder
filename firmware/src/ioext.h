// Analog and pulse pins of the loaded program: the tag kinds analog in, analog out, pulse in and pulse out
// (package table "aio", see editor/js/package.js). main.cpp calls these around every scan.
#pragma once
#include <stdint.h>
#include "ladder_vm.h"
#include "ioext_core.h"

void aio_begin(const LvmProgram* p, int32_t* dt);   // after a load: set the pins up (aio_end first when reloading)
void aio_end();                                      // release the pins (interrupts, PWM) of the program before
void aio_read(const LvmProgram* p, int32_t* dt);    // before a scan: analog in and pulse in values into the data table
void aio_write(const LvmProgram* p, int32_t* dt);   // after a scan: analog out and pulse out from the data table
void aio_off(const LvmProgram* p);                   // outputs to 0 (program stopped)
bool aio_uses_pin(const LvmProgram* p, int pin);
bool aio_read_only(const LvmProgram* p, int slot);   // a slot the board overwrites every scan (analog in, pulse FREQ and WIDTH)
