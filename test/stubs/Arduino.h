#pragma once
#include <stdint.h>
#include <stdio.h>
#include <string.h>
class String { public: const char* s; String(const char* x) : s(x) {} };
// pieces used by firmware/src/ioext.cpp (syntax check only)
#define IRAM_ATTR
#define INPUT 0
#define INPUT_PULLUP 1
#define INPUT_PULLDOWN 2
#define CHANGE 3
typedef int adc_attenuation_t;
static inline void pinMode(int, int) {}
static inline int digitalRead(int) { return 0; }
static inline int digitalPinToInterrupt(int p) { return p; }
static inline void attachInterruptArg(int, void (*)(void*), void*, int) {}
static inline void detachInterrupt(int) {}
static inline uint32_t micros() { return 0; }
static inline uint32_t millis() { return 0; }
static inline int analogRead(int) { return 0; }
static inline uint32_t analogReadMilliVolts(int) { return 0; }
static inline void analogSetPinAttenuation(int, adc_attenuation_t) {}
static inline double ledcSetup(int, double, int) { return 0; }
static inline void ledcAttachPin(int, int) {}
static inline void ledcDetachPin(int) {}
static inline void ledcWrite(int, uint32_t) {}
static inline void dacWrite(int, uint8_t) {}
static inline uint32_t ledcChangeFrequency(int, uint32_t, int) { return 0; }
static inline bool ledcAttach(int, uint32_t, int) { return true; }
static inline bool ledcDetach(int) { return true; }
