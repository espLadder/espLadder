#include <Arduino.h>
#include <string.h>
#include "ioext.h"

// Analog in: calibrated millivolts (analogReadMilliVolts), average of 4 readings.
// Analog out: millivolts 0..3300. A DAC pin (ESP32 25 and 26, ESP32-S2 17 and 18) gets that voltage; any other pin gets
//   PWM at 5 kHz with the same average voltage.
// Pulse in: an interrupt on every edge (PulseCore). The tag holds the count; a value the program writes (MOV 0) becomes
//   the new count. FREQ (float, Hz) and WIDTH (us of the last pulse) follow it.
// Pulse out: duty 0..100 % at FREQ Hz; a FREQ the program writes changes the frequency.

#define AOUT_HZ 5000
#define AOUT_BITS 12

struct AioState {
  PulseCore core;     // pulse in
  uint8_t pin, invert, kind, active;
  int32_t offset;     // pulse in: count shown = core.count - offset
  int32_t put;        // pulse in: count written before the scan; pulse out: duty written last
  int32_t hz;         // pulse out: frequency now
  int bits;           // PWM resolution in use
};
static AioState st[LVM_MAX_AIO];
static int nSt = 0;

static bool isDac(int pin) {
#if defined(CONFIG_IDF_TARGET_ESP32)
  return pin == 25 || pin == 26;
#elif defined(CONFIG_IDF_TARGET_ESP32S2)
  return pin == 17 || pin == 18;
#else
  (void)pin;
  return false;
#endif
}
static void dacOut(int pin, int32_t mv) {
#if defined(CONFIG_IDF_TARGET_ESP32) || defined(CONFIG_IDF_TARGET_ESP32S2)
  dacWrite(pin, iox_mv_dac(mv));
#else
  (void)pin; (void)mv;
#endif
}

// LEDC (PWM). Arduino core 3 addresses it by pin, core 2 by channel.
#if !defined(ESP_ARDUINO_VERSION_MAJOR) || ESP_ARDUINO_VERSION_MAJOR < 3
static uint8_t chOf[64];
static int nextCh = 0;
#endif
static void pwmStart(AioState& s, uint32_t hz, int bits) {
  s.bits = bits;
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(s.pin, hz, bits);
#else
  chOf[s.pin] = (uint8_t)(nextCh++ % 16);
  ledcSetup(chOf[s.pin], hz, bits);
  ledcAttachPin(s.pin, chOf[s.pin]);
#endif
}
static void pwmFreq(AioState& s, uint32_t hz, int bits) {
  s.bits = bits;
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcChangeFrequency(s.pin, hz, bits);
#else
  ledcChangeFrequency(chOf[s.pin], hz, bits);
#endif
}
static void pwmDuty(AioState& s, uint32_t duty) {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(s.pin, duty);
#else
  ledcWrite(chOf[s.pin], duty);
#endif
}
static void pwmStop(AioState& s) {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcDetach(s.pin);
#else
  ledcDetachPin(s.pin);
#endif
}

static void IRAM_ATTR pulseIsr(void* a) {
  AioState* s = (AioState*)a;
  s->core.onEdge((digitalRead(s->pin) != 0) != (s->invert != 0), micros());
}
static int32_t clampHz(int32_t hz) { return hz < 1 ? 1 : hz > 40000000 ? 40000000 : hz; }
static int32_t f2i(float f) { int32_t v; memcpy(&v, &f, 4); return v; }

void aio_begin(const LvmProgram* p, int32_t* dt) {
  nSt = p->nAio;
  for (int i = 0; i < nSt; i++) {
    const LvmAio& a = p->aio[i];
    AioState& s = st[i];
    memset((void*)&s, 0, sizeof s);
    if (a.source != LVM_SRC_BOARD) continue;   // a pin a library supplies is the library's (pinrt_core.h)
    s.pin = (uint8_t)a.number; s.kind = a.kind; s.invert = (a.flags >> 4) & 1;
    switch (a.kind) {
      case LVM_AIO_AIN:
        break;  // analogReadMilliVolts sets the pin up on first use
      case LVM_AIO_AOUT:
        if (!isDac(a.number)) { pwmStart(s, AOUT_HZ, AOUT_BITS); pwmDuty(s, 0); }
        else dacOut(a.number, 0);
        break;
      case LVM_AIO_PIN: {
        int pull = a.flags & 3;
        s.core.init((uint8_t)((a.flags >> 2) & 3), a.param);
        s.offset = -dt[a.slot];  // an online change keeps the count the program had
        s.put = dt[a.slot];
        pinMode(a.number, pull == 1 ? INPUT_PULLUP : pull == 2 ? INPUT_PULLDOWN : INPUT);
        attachInterruptArg(digitalPinToInterrupt(a.number), pulseIsr, &s, CHANGE);
        break;
      }
      case LVM_AIO_POUT:
        s.hz = clampHz(dt[a.slot + 1] > 0 ? dt[a.slot + 1] : (int32_t)a.param);
        dt[a.slot + 1] = s.hz;
        pwmStart(s, (uint32_t)s.hz, iox_pwm_bits((uint32_t)s.hz));
        pwmDuty(s, s.invert ? iox_pct_duty(100, s.bits) : 0);
        break;
    }
    s.active = 1;
  }
}

void aio_end() {
  for (int i = 0; i < nSt; i++) {
    AioState& s = st[i];
    if (!s.active) continue;
    if (s.kind == LVM_AIO_PIN) detachInterrupt(digitalPinToInterrupt(s.pin));
    else if (s.kind == LVM_AIO_POUT || (s.kind == LVM_AIO_AOUT && !isDac(s.pin))) { pwmDuty(s, 0); pwmStop(s); }
    else if (s.kind == LVM_AIO_AOUT) dacOut(s.pin, 0);
    s.active = 0;
  }
  nSt = 0;
}

void aio_read(const LvmProgram* p, int32_t* dt) {
  uint32_t now = micros();
  for (int i = 0; i < nSt && i < p->nAio; i++) {
    const LvmAio& a = p->aio[i];
    AioState& s = st[i];
    if (a.source != LVM_SRC_BOARD) continue;
    if (a.kind == LVM_AIO_AIN) {
      uint32_t sum = 0;
      for (int k = 0; k < 4; k++) sum += analogReadMilliVolts(a.number);
      dt[a.slot] = (int32_t)(sum / 4);
    } else if (a.kind == LVM_AIO_PIN) {
      s.put = (int32_t)s.core.count - s.offset;
      dt[a.slot] = s.put;
      dt[a.slot + 1] = f2i(s.core.hz(now));
      dt[a.slot + 2] = (int32_t)(s.invert ? s.core.lowUs : s.core.highUs);
    }
  }
}

void aio_write(const LvmProgram* p, int32_t* dt) {
  for (int i = 0; i < nSt && i < p->nAio; i++) {
    const LvmAio& a = p->aio[i];
    AioState& s = st[i];
    if (a.source != LVM_SRC_BOARD) continue;
    if (a.kind == LVM_AIO_PIN) {
      if (dt[a.slot] != s.put) s.offset = (int32_t)(s.put + s.offset) - dt[a.slot];  // the program wrote a new count
    } else if (a.kind == LVM_AIO_AOUT) {
      if (isDac(a.number)) dacOut(a.number, dt[a.slot]);
      else pwmDuty(s, iox_mv_duty(dt[a.slot], AOUT_BITS));
    } else if (a.kind == LVM_AIO_POUT) {
      int32_t hz = clampHz(dt[a.slot + 1]);
      if (hz != s.hz) { s.hz = hz; pwmFreq(s, (uint32_t)hz, iox_pwm_bits((uint32_t)hz)); s.put = -1; }
      int32_t d = dt[a.slot] < 0 ? 0 : dt[a.slot] > 100 ? 100 : dt[a.slot];
      if (d != s.put) { s.put = d; pwmDuty(s, iox_pct_duty(s.invert ? 100 - d : d, s.bits)); }
    }
  }
}

void aio_off(const LvmProgram* p) {
  for (int i = 0; i < nSt && i < p->nAio; i++) {
    const LvmAio& a = p->aio[i];
    AioState& s = st[i];
    if (a.source != LVM_SRC_BOARD) continue;
    if (a.kind == LVM_AIO_AOUT) { if (isDac(a.number)) dacOut(a.number, 0); else pwmDuty(s, 0); }
    else if (a.kind == LVM_AIO_POUT) { s.put = -1; pwmDuty(s, s.invert ? iox_pct_duty(100, s.bits) : 0); }
  }
}

bool aio_uses_pin(const LvmProgram* p, int pin) {
  for (int i = 0; i < p->nAio; i++) if (p->aio[i].source == LVM_SRC_BOARD && p->aio[i].number == pin) return true;
  return false;
}
bool aio_read_only(const LvmProgram* p, int slot) {
  for (int i = 0; i < p->nAio; i++) {
    const LvmAio& a = p->aio[i];
    if (a.kind == LVM_AIO_AIN && slot == a.slot) return true;
    if (a.kind == LVM_AIO_PIN && (slot == a.slot + 1 || slot == a.slot + 2)) return true;
  }
  return false;
}
