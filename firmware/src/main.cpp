// espLadder runtime. Core 1: scan task. Core 0: web server.
#include <Arduino.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include <DNSServer.h>
#include <WebServer.h>
#include <LittleFS.h>
#include <Preferences.h>
#include <Update.h>
#include <esp_system.h>
#include <esp_freertos_hooks.h>
#include <WiFiClient.h>
#if ESP_ARDUINO_VERSION_MAJOR >= 3
#include <esp_netif.h>
#else
#include <tcpip_adapter.h>
#endif
#include "board.h"
#if BOARD_NET_ETH
#include <ETH.h>
#endif
#include <Wire.h>
#include "ladder_vm.h"
#include "pinrt_core.h"
#include "retain_core.h"
#include "ioext.h"
#include "mqtt.h"
#include "trend_core.h"
#include "load_core.h"
#include "usbhttp.h"
// Serial is the chip's own USB port (S3, C3, C6 and the like), not a UART or the USB-OTG one
#if ESP_ARDUINO_VERSION_MAJOR >= 3 && SOC_USB_SERIAL_JTAG_SUPPORTED && ARDUINO_USB_CDC_ON_BOOT && ARDUINO_USB_MODE
#define USB_KICK 1
#include "hal/usb_serial_jtag_ll.h"
#endif
#include "embedded_program.h"  // empty unless the editor exported a project or built a binary
#include "lib_glue.h"  // generated: which libraries this firmware contains (LIB_JSON)

#define FW_VERSION "0.6.0"
#define PROGRAM_PATH "/program.ldr"
#define FORCE_PATH "/forces.txt"
#define PROJECT_PATH "/project.bin"  // the editor's project file, see "stored project" below
#define PROJECT_TMP "/project.tmp"
#define EDITOR_PATH "/editor.bin"   // the gzipped editor page the board serves at "/" (see "board served editor" below)
#define EDITOR_TMP "/editor.tmp"
static size_t fsFree();
static size_t projectSize();
static size_t editorSize();

static int32_t dt[LVM_DT_SIZE];  // data table, one 32 bit slot per tag (REAL values share the slots as floats)
static LvmRuntime rt;
static LvmProgram prog;
static bool progValid = false;
static volatile bool running = false;
static volatile uint32_t scanUs = 0, scanMaxUs = 0, scanCount = 0;
static volatile uint32_t scanAvgUs = 0, overrunCount = 0;
static volatile bool overrunNow = false;
static SemaphoreHandle_t progLock;
static TrendCore trend;               // scan-exact trend recorder (see trend_core.h)
static int32_t* trendBuf = nullptr;
static WebServer server(80);
static char devName[24] = "espLadder";  // espLadder-xxxxxx (last 3 MAC bytes), set in startNetwork()
static Preferences prefs;
static bool apMode = false;
static bool netUp = false;     // a network interface was started (the board definition lists one): the web server serves it, MQTT runs
static volatile bool uhActive = false;   // a web request that came over USB is in progress (see "web requests over USB")
static bool webOnly = false;   // no network in the board definition: the web server still runs, for requests that come over USB (127.0.0.1)
#if BOARD_NET_ETH
static volatile bool ethUp = false;  // wired Ethernet has an address
#endif
static String apName;
static DNSServer dnsServer;    // answers every name with the board's own address while its own network is up
static bool dnsOn = false;
static String hostName;        // mDNS (name.local) and DHCP host name
static uint8_t apCfgMode = 0;  // 0 join WiFi, own network if that fails, 1 own network only, 2 both
static uint32_t progCrc = 0;

// ---------- forces ----------
// A force holds one data table slot at a value whatever the ladder does. The editor sends the list
// (POST /api/force), it is kept in LittleFS so it survives a power cycle, and the scan task writes it
// twice per scan: after the inputs are read and again after the scan, before the outputs are driven.
static LvmForce forces[LVM_MAX_FORCE];
static int nForces = 0;
static bool forcesOn = true;
static void applyForcesNow();  // defined with the other force helpers below, used by loadProgram

// Retain: tag values saved to NVS ("retain" namespace, key = slot as decimal string) every retainPeriodS.
// loadRetain() restores them on boot; clearRetain() wipes the namespace on a full download;
// saveRetain() runs from loop() periodically.
static RetainGate retainGate;
static void loadRetain() {  // call from within progLock on boot
  if (!prog.nRetain || !prog.retainPeriodS) return;
  Preferences rp;
  rp.begin("retain", true);
  for (int i = 0; i < prog.nRetain; i++) {
    uint16_t s = prog.retain[i];
    if (s < LVM_DT_SIZE) { char key[8]; itoa(s, key, 10); if (rp.isKey(key)) dt[s] = rp.getInt(key, dt[s]); }
  }
  rp.end();
  retainGate.prime(&prog, dt);  // what was just restored is what flash holds
}
static void clearRetain() {  // call outside progLock on a full download
  Preferences rp; rp.begin("retain", false); rp.clear(); rp.end();
  retainGate.reset(millis());
}
static void saveRetain() {  // call from loop(); picks the values under lock, writes NVS without lock (retain_core.h says which and when)
  if (!progValid || !prog.nRetain || !prog.retainPeriodS) return;
  int32_t vals[LVM_MAX_RETAIN]; uint16_t slots[LVM_MAX_RETAIN]; uint16_t idx[LVM_MAX_RETAIN]; int n;
  xSemaphoreTake(progLock, portMAX_DELAY);
  n = retainGate.due(&prog, dt, millis(), idx);
  for (int i = 0; i < n; i++) { slots[i] = prog.retain[idx[i]]; vals[i] = dt[slots[i]]; }
  xSemaphoreGive(progLock);
  if (!n) return;
  Preferences rp; rp.begin("retain", false);
  for (int i = 0; i < n; i++) { char key[8]; itoa(slots[i], key, 10); rp.putInt(key, vals[i]); }
  rp.end();
}

// ---------- helpers ----------
static int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}
static bool hexToBytes(const String& s, uint8_t** out, size_t* len) {
  if (s.length() < 2 || (s.length() & 1)) return false;
  size_t n = s.length() / 2;
  uint8_t* b = (uint8_t*)malloc(n);
  if (!b) return false;
  for (size_t i = 0; i < n; i++) {
    int h = hexVal(s[i * 2]), l = hexVal(s[i * 2 + 1]);
    if (h < 0 || l < 0) { free(b); return false; }
    b[i] = (uint8_t)(h << 4 | l);
  }
  *out = b; *len = n;
  return true;
}
static String bytesToHex(const uint8_t* b, size_t n) {
  String s; s.reserve(n * 2);
  const char* d = "0123456789abcdef";
  for (size_t i = 0; i < n; i++) { s += d[b[i] >> 4]; s += d[b[i] & 15]; }
  return s;
}

// ---------- I/O ----------
// A pin entry of the program is a GPIO of the board (source 0) or a pin a library supplies (source 1), see ladder_vm.h.
// Library pins are read once before a scan and written once after it, a chip at a time (pinrt_core.h), not one pin at a time.
// espLadder owns the I2C bus and hands it to the libraries: they never start Wire themselves.
// Two I2C buses at most (one on the ESP32-C3 and C6: SOC_HP_I2C_NUM; SOC_I2C_NUM also counts the C6's low power one, which Wire does not drive), 400 kHz, a 10 ms timeout, and one lock per bus held for one
// transfer at a time, so the scan and the background retry of a lost chip never mix two transfers on the wires.
#if defined(SOC_HP_I2C_NUM)
  #define I2C_BUSES SOC_HP_I2C_NUM
#elif defined(SOC_I2C_NUM)
  #define I2C_BUSES SOC_I2C_NUM
#else
  #define I2C_BUSES 1
#endif
#if I2C_BUSES > 1
  #define PIN_BUSES 2
  #define WIRE_SECOND (&Wire1)
#else
  #define PIN_BUSES 1
  #define WIRE_SECOND (&Wire)   // never used: only one bus
#endif
struct WireBus : PinBus {
  TwoWire* w = nullptr; SemaphoreHandle_t lock = nullptr;
  int sda = -1, scl = -1; bool used = false;
  bool write(uint8_t addr, const uint8_t* buf, uint8_t n) override {
    xSemaphoreTake(lock, portMAX_DELAY);
    w->beginTransmission(addr); w->write(buf, n); bool ok = w->endTransmission() == 0;
    xSemaphoreGive(lock);
    return ok;
  }
  bool read(uint8_t addr, int reg, uint8_t* buf, uint8_t n) override {
    xSemaphoreTake(lock, portMAX_DELAY);
    bool ok = true;
    if (reg >= 0) { w->beginTransmission(addr); w->write((uint8_t)reg); ok = w->endTransmission(false) == 0; }
    if (ok) ok = w->requestFrom((int)addr, (int)n) == n;
    if (ok) for (uint8_t i = 0; i < n; i++) buf[i] = (uint8_t)w->read();
    xSemaphoreGive(lock);
    return ok;
  }
};
static WireBus wireBus[2];
struct NoBus : PinBus {   // for a library with no wires (the RGB light): every transfer does nothing and fails, the library does not use it
  bool write(uint8_t, const uint8_t*, uint8_t) override { return false; }
  bool read(uint8_t, int, uint8_t*, uint8_t) override { return false; }
};
static NoBus noBus;
static PinBus* busFor(const PinWiring& w) {  // the bus a library is wired to: the same two wires are one bus, started when first asked for
  if (w.sda < 0 && w.scl < 0 && w.sck < 0 && w.miso < 0 && w.mosi < 0 && w.cs < 0) return &noBus;   // no wire roles at all: nothing to start
  if (w.sda < 0 || w.scl < 0) return nullptr;   // SPI has no bus yet
  for (int i = 0; i < PIN_BUSES; i++) if (wireBus[i].sda == w.sda && wireBus[i].scl == w.scl) { wireBus[i].used = true; return &wireBus[i]; }
  for (int i = 0; i < PIN_BUSES; i++) if (!wireBus[i].used) {   // a free bus: start it on these wires
    WireBus& b = wireBus[i];
    if (!b.lock) b.lock = xSemaphoreCreateMutex();
    b.w = i == 0 ? &Wire : WIRE_SECOND;
    if (b.sda >= 0) b.w->end();
    b.w->begin(w.sda, w.scl); b.w->setClock(400000); b.w->setTimeOut(10);
    b.sda = w.sda; b.scl = w.scl; b.used = true;
    return &b;
  }
  return nullptr;   // the editor refuses a project that needs more buses than the chip has
}
static PinRuntime pinrt;
static SemaphoreHandle_t pinLock;   // a program load and the background retry of a lost chip never touch the library objects together
static void pinsBind() {  // after the libraries of the program are attached
  for (int i = 0; i < PIN_BUSES; i++) wireBus[i].used = false;
  for (int i = 0; i < prog.nLib; i++) {
    PinWiring w;
    PinLib* pl = lvm_pinlib(i, &w);
    pinrt.bind(i, pl, pl ? busFor(w) : nullptr, w.background);
  }
  for (int i = 0; i < PIN_BUSES; i++) if (!wireBus[i].used && wireBus[i].sda >= 0) { wireBus[i].w->end(); wireBus[i].sda = wireBus[i].scl = -1; }  // no library uses it any more
}
static inline bool ioHolds(const LvmInput& e) { return e.source != LVM_SRC_LIB || pinrt.holds(e.index, e.number); }  // false: a retained input of a lost chip keeps its tag value
static inline int ioRead(const LvmInput& e) { return e.source == LVM_SRC_LIB ? (pinrt.get(e.index, e.number) ? 1 : 0) : digitalRead(e.number); }
static inline void ioWrite(const LvmOutput& e, int v) {
  if (e.source == LVM_SRC_LIB) pinrt.put(e.index, e.number, v != 0);
  else digitalWrite(e.number, v ? HIGH : LOW);
}
static void ioModes(bool keepOutputs) {  // the program's pins: GPIO modes now, library pins when they are started
  for (int i = 0; i < prog.nIn; i++) if (prog.in[i].source == LVM_SRC_BOARD) {
    int m = prog.in[i].mode;
    pinMode(prog.in[i].number, m == 1 ? INPUT_PULLUP : m == 2 ? INPUT_PULLDOWN : INPUT);
  }
  for (int i = 0; i < prog.nOut; i++) if (prog.out[i].source == LVM_SRC_BOARD) pinMode(prog.out[i].number, OUTPUT);
  pinrt.configure(&prog, keepOutputs);
}
static void outputsOff() {
  for (int i = 0; i < prog.nOut; i++) if (prog.out[i].source == LVM_SRC_BOARD) ioWrite(prog.out[i], prog.out[i].invert ? 1 : 0);
  xSemaphoreTakeRecursive(pinLock, portMAX_DELAY);   // a background chip is written by its own task: not at the same time
  pinrt.outputsOff(&prog);
  xSemaphoreGiveRecursive(pinLock);
  aio_off(&prog);
}
static void applyIo() {
  ioModes(false);
  for (int i = 0; i < prog.nOut; i++) if (prog.out[i].source == LVM_SRC_BOARD) ioWrite(prog.out[i], prog.out[i].invert ? 1 : 0);
  pinrt.startAll();  // each chip: outputs off first, then enabled
  outputsOff();
}

// ---------- program load/save ----------

static int loadProgram(const uint8_t* buf, size_t len, bool persist, bool keep = false) {
  // An LvmProgram is far too big for a task's stack, so the new program is parsed into the heap and moved into `prog`.
  LvmProgram* npp = (LvmProgram*)malloc(sizeof(LvmProgram));
  if (!npp) return LVM_E_MEM;
  int e = lvm_parse(buf, len, npp);
  if (e) { free(npp); return e; }
  LvmProgram& np = *npp;
  xSemaphoreTake(progLock, portMAX_DELAY);
  xSemaphoreTakeRecursive(pinLock, portMAX_DELAY);
  int oldSlots = progValid ? prog.nSlots : 0;
  bool bumpless = keep && progValid;
  if (progValid) {
    if (bumpless) {  // GPIO outputs the new program no longer drives go off, the others keep their state
      for (int i = 0; i < prog.nOut; i++) if (prog.out[i].source == LVM_SRC_BOARD) {
        bool still = false;
        for (int j = 0; j < np.nOut; j++) if (np.out[j].source == LVM_SRC_BOARD && np.out[j].number == prog.out[i].number) still = true;
        if (!still) ioWrite(prog.out[i], prog.out[i].invert ? 1 : 0);
      }
    } else outputsOff();
    pinrt.save(&prog);  // library pins: what an online edit must not lose (the same rule, in pinrt.configure)
    aio_end();  // analog and pulse pins of the old program: interrupts and PWM released
    lvm_free(&prog); progValid = false;
  }
  pinrt.unbindAll();  // the library objects are made again below
  int le = lvm_libs_attach(&np);  // creates the library objects, refuses a library this firmware lacks or that differs
  if (le) { lvm_free(&np); free(npp); running = false; xSemaphoreGiveRecursive(pinLock); xSemaphoreGive(progLock); return le; }
  prog = np;
  free(npp);  // the code buffer now belongs to `prog`
  retainGate.forget();
  progValid = true;
  pinsBind();
  if (bumpless) {
    lvm_keep(&prog, dt, &rt, oldSlots);  // online edit: values, timers and start-once flag survive
    ioModes(true);  // GPIO: no write, the next scan sets them. Library chips are set up again with the levels they had
    pinrt.startAll();
  } else {
    lvm_reset(&prog, dt, &rt);  // a normal download clears the data table and applies initial values
    if (!persist) loadRetain();  // boot from LittleFS: restore saved values over the inits
    applyIo();
    scanCount = 0; scanMaxUs = 0; scanAvgUs = 0; overrunCount = 0; overrunNow = false;
  }
  aio_begin(&prog, dt);  // after the data table is set: a kept pulse count carries on
  progCrc = lvm_crc32(buf, len - 4);
  applyForcesNow();  // a download must not leave a forced slot showing the program's value
  xSemaphoreGiveRecursive(pinLock);
  xSemaphoreGive(progLock);
  if (persist) {
    if (!bumpless) clearRetain();  // new slot layout: wipe stale NVS data
    File f = LittleFS.open(PROGRAM_PATH, "w");
    if (f) { f.write(buf, len); f.close(); }
    LittleFS.remove(PROJECT_PATH);  // a stored project describes the OLD program, the editor sends the new one next
  }
  return 0;
}
static void loadStored() {
  File f = LittleFS.open(PROGRAM_PATH, "r");
  if (!f) return;
  size_t n = f.size();
  uint8_t* b = (uint8_t*)malloc(n);
  if (b && f.read(b, n) == n) loadProgram(b, n, false);
  if (b) free(b);
  f.close();
}
static void setRun(bool on) {
  if (on && !progValid) return;
  xSemaphoreTake(progLock, portMAX_DELAY);
  running = on;
  if (!on && progValid) outputsOff();
  xSemaphoreGive(progLock);
  prefs.begin("run", false);
  prefs.putBool("auto", on);
  prefs.end();
}

// ---------- device tags ----------
// Tags of kind "device" (editor: DEVICE_SOURCES) are kept up to date here. Source ids match editor/js/model.js.
static int32_t floatBits(float f) { int32_t v; memcpy(&v, &f, 4); return v; }
#ifdef BATTERY_PIN
static float readBatteryV() {  // board definition "battery": a divider on BATTERY_PIN, switched on by BATTERY_EN_PIN if it has one
#ifdef BATTERY_EN_PIN
  pinMode(BATTERY_EN_PIN, OUTPUT); digitalWrite(BATTERY_EN_PIN, BATTERY_EN_LEVEL); delayMicroseconds(200);
#endif
  analogReadResolution(12);
  uint32_t mv = analogReadMilliVolts(BATTERY_PIN);
#ifdef BATTERY_EN_PIN
  digitalWrite(BATTERY_EN_PIN, !BATTERY_EN_LEVEL);
#endif
  return mv * BATTERY_RATIO / 1000.0f;
}
#endif
// Core 0 load, source 13: see load_core.h for what it measures and why. 100 us is the cutoff between "the idle
// task went round again" and "something else ran in between".
static LoadCore core0;
// The return value is NOT "may the core sleep". It is how often the idle task calls this back: true means once
// per tick or interrupt, false means as fast as the idle loop can go. It has to be false, because the gap
// between two calls is the whole measurement; with true every gap is a tick long and the core reads 100% busy.
// The cost is that core 0's idle task spins instead of waiting on an interrupt, so the core never idles down.
static bool core0IdleHook() { core0.idle((uint32_t)micros()); return false; }

// Slow values (about once a second, from loop(), so they cost the scan nothing).
static void updateSlowDevTags() {
  if (!progValid || !prog.nDev) return;
  int32_t v[18] = {0};
  bool want[18] = {false};
  for (int i = 0; i < prog.nDev; i++) if (prog.dev[i].src < 18) want[prog.dev[i].src] = true;
#if BOARD_NET_WIFI
  bool wifi = !apMode && WiFi.status() == WL_CONNECTED;
#else
  bool wifi = false;
#endif
  v[5] = ESP.getFreeHeap(); v[6] = ESP.getMinFreeHeap(); v[7] = millis() / 1000;
#if BOARD_NET_WIFI
  v[8] = wifi ? WiFi.RSSI() : 0;
#endif
  v[9] = wifi ? 1 : 0; v[10] = (int)esp_reset_reason();
  if (want[11]) v[11] = floatBits(temperatureRead());
#ifdef BATTERY_PIN
  if (want[12]) v[12] = floatBits(readBatteryV());
#endif
  v[13] = core0.read((uint32_t)micros());  // always, so its window keeps a steady one second whether or not a tag reads it
  v[14] = mqtt_ready() ? 1 : 0; v[15] = mqtt_connected() ? 1 : 0; v[16] = mqtt_last_error(); v[17] = mqtt_sp_online() ? 1 : 0;
  xSemaphoreTake(progLock, portMAX_DELAY);
  for (int i = 0; i < prog.nDev; i++) {
    uint16_t src = prog.dev[i].src;
    if (src >= 5 && src < 18) dt[prog.dev[i].slot] = v[src];
    else if (src >= DEV_LIB_BASE && src < DEV_LIB_BASE + LVM_MAX_LIB) dt[prog.dev[i].slot] = pinrt.answering(src - DEV_LIB_BASE) ? 1 : 0;   // "<library> answering"
  }
  xSemaphoreGive(progLock);
}

// ---------- forces ----------
// Text format, one line each (the same text GET /api/force returns):
//   on 1          master switch, 1 or 0
//   f <slot> <v>  one force, v is the raw int32 written into the slot (a REAL force sends its float bits)
// The caller holds progLock while the table is changed, because the scan task reads it.
static void applyForcesNow() {
  lvm_apply_forces(dt, forces, forcesOn ? nForces : 0, progValid ? prog.nSlots : LVM_DT_SIZE);
}
static String forceTextOut() {
  String s = String("on ") + (forcesOn ? "1" : "0") + "\n";
  for (int i = 0; i < nForces; i++) s += String("f ") + forces[i].slot + " " + forces[i].value + "\n";
  return s;
}
static void saveForces() {
  File f = LittleFS.open(FORCE_PATH, "w");
  if (!f) return;
  f.print(forceTextOut());
  f.close();
}
// Replaces the whole table. Lines that make no sense are skipped; returns false only when nothing could be read.
static bool parseForceText(const String& body) {
  LvmForce nf[LVM_MAX_FORCE];
  int n = 0;
  bool on = true, sawOn = false;
  int pos = 0;
  while (pos < (int)body.length()) {
    int e = body.indexOf('\n', pos); if (e < 0) e = body.length();
    String ln = body.substring(pos, e); ln.trim(); pos = e + 1;
    if (!ln.length() || ln[0] == '#') continue;
    if (ln.startsWith("on ")) { on = ln.substring(3).toInt() != 0; sawOn = true; continue; }
    if (!ln.startsWith("f ")) return false;
    int sp = ln.indexOf(' ', 2); if (sp < 0) return false;
    long slot = ln.substring(2, sp).toInt();
    long v = strtol(ln.substring(sp + 1).c_str(), nullptr, 10);
    if (slot < 0 || slot >= LVM_DT_SIZE) return false;
    if (n >= LVM_MAX_FORCE) return false;
    nf[n].slot = (uint16_t)slot;
    nf[n].value = (int32_t)v;
    n++;
  }
  if (!sawOn && n == 0 && body.length() > 2) return false;
  xSemaphoreTake(progLock, portMAX_DELAY);
  memcpy(forces, nf, sizeof(LvmForce) * (size_t)n);
  nForces = n;
  forcesOn = on;
  applyForcesNow();
  xSemaphoreGive(progLock);
  return true;
}
static void loadStoredForces() {
  File f = LittleFS.open(FORCE_PATH, "r");
  if (!f) return;
  String body = f.readString();
  f.close();
  parseForceText(body);
}

// ---------- scan task (core 1) ----------
// A lost library chip is tried again here, once a second, apart from the scan (pinrt_core.h). Its changes also go to USB as
// "ESPLADDER-IO LOST <library number>" and "ESPLADDER-IO BACK <library number>"; the editor words them for the Console.
static void pinTask(void*) {
  uint16_t shown = 0;
  for (;;) {
    xSemaphoreTakeRecursive(pinLock, portMAX_DELAY);
    bool did = pinrt.bgStep(millis());   // chips that are read and written here, not in the scan ("scan": "background")
    pinrt.retry(millis());
    xSemaphoreGiveRecursive(pinLock);
    while (shown != pinrt.evSeq) {
      uint16_t behind = (uint16_t)(pinrt.evSeq - shown);
      if (behind > PIN_EVENTS) shown = (uint16_t)(pinrt.evSeq - PIN_EVENTS);
      const PinEvt& e = pinrt.ev[shown % PIN_EVENTS];
      Serial.printf("ESPLADDER-IO %s %d\n", e.kind == PEV_LOST ? "LOST" : "BACK", (int)e.inst);
      shown++;
    }
    vTaskDelay(pdMS_TO_TICKS(did ? 2 : 100));
  }
}
static void ladderTask(void*) {
  TickType_t last = xTaskGetTickCount();
  uint32_t lastMs = millis();
  for (;;) {
    bool overran = false;
    if (running && progValid) {
      uint32_t t0 = micros();
      uint32_t nowMs = millis(), elapsed = nowMs - lastMs;
      lastMs = nowMs;
      if (elapsed > 1000) elapsed = prog.scanMs;  // first scan after a stop
      xSemaphoreTake(progLock, portMAX_DELAY);
      pinrt.clock(nowMs);
      pinrt.readAll();
      for (int i = 0; i < prog.nIn; i++) {
        if (!ioHolds(prog.in[i])) continue;
        int v = ioRead(prog.in[i]);
        dt[prog.in[i].slot] = (prog.in[i].invert ? !v : v) ? 1 : 0;
      }
      aio_read(&prog, dt);
      pinrt.readAio(&prog, dt);
      if (forcesOn && nForces) lvm_apply_forces(dt, forces, nForces, prog.nSlots);  // forced inputs reach the program
      lvm_scan(&prog, dt, &rt, elapsed);
      if (forcesOn && nForces) lvm_apply_forces(dt, forces, nForces, prog.nSlots);  // forced outputs reach the pins
      for (int i = 0; i < prog.nOut; i++) {
        int v = dt[prog.out[i].slot] ? 1 : 0;
        ioWrite(prog.out[i], (prog.out[i].invert ? !v : v) ? 1 : 0);
      }
      pinrt.writeAio(&prog, dt);
      pinrt.flush();
      aio_write(&prog, dt);
      trend.sample(dt, micros());
      uint32_t us = micros() - t0;
      bool over = us > (uint32_t)prog.scanMs * 1000u;
      if (over) overrunCount++;
      overrunNow = over;
      overran = over;
      scanAvgUs = scanCount ? (uint32_t)((int32_t)scanAvgUs + ((int32_t)us - (int32_t)scanAvgUs) / 16) : us;
      if (us > scanMaxUs) scanMaxUs = us;
      scanUs = us;
      for (int i = 0; i < prog.nDev; i++) {  // fast device tags: the scan statistics, ready for the next scan
        switch (prog.dev[i].src) {
          case 0: dt[prog.dev[i].slot] = (int32_t)scanUs; break;
          case 1: dt[prog.dev[i].slot] = (int32_t)scanMaxUs; break;
          case 2: dt[prog.dev[i].slot] = (int32_t)scanAvgUs; break;
          case 3: dt[prog.dev[i].slot] = over ? 1 : 0; break;
          case 4: dt[prog.dev[i].slot] = (int32_t)overrunCount; break;
          default: break;
        }
      }
      xSemaphoreGive(progLock);
      scanCount++;
    }
    if (!running) lastMs = millis();
    uint32_t ms = progValid ? prog.scanMs : 10;
    if (overran) {
      // The scan took longer than its period, so vTaskDelayUntil would not sleep at all and this higher priority task
      // would starve loop() (MQTT, USB) and the net task. Give way for one tick and restart the schedule from now.
      vTaskDelay(1);
      last = xTaskGetTickCount();
    } else vTaskDelayUntil(&last, pdMS_TO_TICKS(ms));
  }
}

// ---------- web API ----------
// A route that restarts the board has sent its answer. A request that came over USB still has to carry that answer to the
// computer, so wait for it (the answer is a few lines) before the restart.
static void restartSoon(uint32_t ms) {
  delay(ms);
  for (uint32_t t = millis(); uhActive && millis() - t < 3000;) delay(10);
  Serial.flush();
  ESP.restart();
}
static void cors() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Private-Network", "true");
  server.sendHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  server.sendHeader("Cache-Control", "no-store");
}
static void sendJson(int code, const String& body) { cors(); server.send(code, "application/json", body); }

static String ipString() {
#if BOARD_NET_ETH
  if (ethUp) return ETH.localIP().toString();
#endif
#if BOARD_NET_WIFI
  return WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString() : WiFi.softAPIP().toString();
#else
  return String(BOARD_HAS_NET ? "no address" : "USB only");
#endif
}
static String macString() {  // the base MAC from eFuse, readable with no radio started
  uint64_t m = ESP.getEfuseMac();
  char b[18];
  snprintf(b, sizeof b, "%02X:%02X:%02X:%02X:%02X:%02X", (int)(m & 0xff), (int)((m >> 8) & 0xff), (int)((m >> 16) & 0xff), (int)((m >> 24) & 0xff), (int)((m >> 32) & 0xff), (int)((m >> 40) & 0xff));
  return String(b);
}


// ---------- OTA firmware update: POST /api/ota (multipart file, optional ?pw=), POST /api/otapass ----------
static bool otaOk = false;
static String otaErr;
static bool otaPassSet() {
  prefs.begin("ota", true);
  bool s = prefs.getString("pass", "").length() > 0;
  prefs.end();
  return s;
}
static bool otaPassOk(const String& given) {
  prefs.begin("ota", true);
  String p = prefs.getString("pass", "");
  prefs.end();
  return p.length() == 0 || p == given;
}
static bool otaFirst = true;
static void handleOtaUpload() {
  HTTPUpload& u = server.upload();
  if (u.status == UPLOAD_FILE_START) {
    otaOk = false; otaErr = ""; otaFirst = true;
    if (!otaPassOk(server.arg("pw"))) { otaErr = "bad password"; return; }
    xSemaphoreTake(progLock, portMAX_DELAY);  // stop scanning and drop the outputs while flashing (auto-run resumes after the reboot)
    running = false;
    if (progValid) outputsOff();
    xSemaphoreGive(progLock);
    if (!Update.begin(UPDATE_SIZE_UNKNOWN)) otaErr = String("begin: ") + Update.errorString();
  } else if (u.status == UPLOAD_FILE_WRITE) {
    if (otaErr.length()) return;
    if (otaFirst && u.currentSize > 0) {  // check only the first chunk (totalSize is not reliable across library versions)
      otaFirst = false;
      if (u.buf[0] != 0xE9) { otaErr = "not an ESP32 app image (.bin from the export, not a merged or bootloader image)"; Update.abort(); return; }
    }
    if (Update.write(u.buf, u.currentSize) != u.currentSize) otaErr = String("write: ") + Update.errorString();
  } else if (u.status == UPLOAD_FILE_END) {
    if (otaErr.length()) { Update.abort(); return; }
    if (Update.end(true)) otaOk = true; else otaErr = String("end: ") + Update.errorString();
  } else if (u.status == UPLOAD_FILE_ABORTED) {
    Update.abort();
    otaErr = "upload aborted";
  }
}
static void handleOtaDone() {
  if (!otaOk) { sendJson(400, "{\"ok\":false,\"err\":\"" + (otaErr.length() ? otaErr : String("no file")) + "\"}"); return; }
  sendJson(200, "{\"ok\":true,\"rebooting\":true}");
  restartSoon(300);
}
// ---------- restart: POST /api/restart ----------
static void handleRestart() {
  cors();
  sendJson(200, "{\"ok\":true,\"rebooting\":true}");
  restartSoon(300);
}
// ---------- Update page: GET /update (pick a firmware .bin and upload it, no editor needed) ----------
static const char UPDATE_PAGE[] PROGMEM = R"UPD(<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>espLadder update</title>
<style>:root{--bg:#f6f7f9;--pn:#fff;--tx:#1b1f24;--mu:#5d6773;--ac:#475569;--on:#fff;--bd:#d5dae1;--ok:#1a7f4b;--er:#b3261e}
@media(prefers-color-scheme:dark){:root{--bg:#09090b;--pn:#131417;--tx:#e8eaed;--mu:#9aa3ad;--ac:#9fb0c4;--on:#09090b;--bd:#2a2d33;--ok:#5cc58f;--er:#f08a82}}
body{margin:0;background:var(--bg);color:var(--tx);font:15px/1.45 system-ui,sans-serif}main{max-width:460px;margin:8vh auto;padding:0 16px}
.c{background:var(--pn);border:1px solid var(--bd);border-radius:10px;padding:20px}h1{font-size:18px;margin:0 0 4px}p{margin:6px 0;color:var(--mu);font-size:13px}
input{width:100%;box-sizing:border-box;margin:8px 0;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);color:var(--tx)}
button{width:100%;margin-top:8px;padding:10px;border:0;border-radius:6px;background:var(--ac);color:var(--on);font:inherit;font-weight:600;cursor:pointer}button:disabled{opacity:.5}
progress{width:100%;margin-top:10px;display:none}#m{margin-top:10px;min-height:20px;font-size:13px}.ok{color:var(--ok)}.er{color:var(--er)}</style></head><body><main><div class="c">
<h1>espLadder firmware update</h1><p id="i">Reading the board...</p>
<p>Choose the firmware .bin built for this board type. The program stops while it loads and the board restarts when done.</p>
<input type="file" id="f" accept=".bin"><input type="password" id="p" placeholder="OTA password" hidden>
<button id="b">Upload and restart</button><progress id="g" max="100" value="0"></progress><div id="m"></div></div></main>
<script>
var $=function(i){return document.getElementById(i)};
function msg(t,c){var m=$('m');m.textContent=t;m.className=c||''}
fetch('/api/info').then(function(r){return r.json()}).then(function(j){
  $('i').textContent=(j.name||'espLadder')+', firmware '+j.fw+', board '+j.board+(j.prog?', program: '+j.prog:'');
  if(j.otaPass)$('p').hidden=false;
}).catch(function(){$('i').textContent='Could not read the board info.'});
function back(n){fetch('/api/info').then(function(r){return r.json()}).then(function(j){msg('Done. Firmware '+j.fw+' is running.','ok');$('b').disabled=false})
  .catch(function(){if(n>0)setTimeout(function(){back(n-1)},2000);else{msg('Sent. The board did not answer yet; give it a few more seconds and reload.','er');$('b').disabled=false}})}
$('b').onclick=function(){
  var f=$('f').files[0];if(!f){msg('Choose a .bin file first.','er');return}
  var fd=new FormData();fd.append('firmware',f,f.name);
  var x=new XMLHttpRequest();x.open('POST','/api/ota?pw='+encodeURIComponent($('p').value));
  $('b').disabled=true;$('g').style.display='block';msg('Uploading...');
  x.upload.onprogress=function(e){if(e.lengthComputable)$('g').value=100*e.loaded/e.total};
  x.onload=function(){var j={};try{j=JSON.parse(x.responseText)}catch(e){}
    if(x.status===200&&j.ok){msg('Uploaded. The board is restarting...');setTimeout(function(){back(15)},4000)}
    else{msg('Rejected: '+(j.err||x.status),'er');$('b').disabled=false}};
  x.onerror=function(){msg('Lost the connection. If the board restarted, reload and check the firmware version.','er');$('b').disabled=false};
  x.send(fd)};
</script></body></html>)UPD";
static void handleUpdatePage() {
  server.send_P(200, "text/html", UPDATE_PAGE);
}
static void handleOtaPass() {  // body = new password (empty clears it); ?pw= is the current one when set
  if (!otaPassOk(server.arg("pw"))) { sendJson(403, "{\"ok\":false,\"err\":\"bad password\"}"); return; }
  String np = server.arg("plain");
  np.trim();
  if (np.length() > 63) { sendJson(400, "{\"ok\":false,\"err\":\"too long\"}"); return; }
  prefs.begin("ota", false);
  prefs.putString("pass", np);
  prefs.end();
  sendJson(200, String("{\"ok\":true,\"otaPass\":") + (np.length() ? "true" : "false") + "}");
}

static const char* resetReasonName() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "power on";
    case ESP_RST_SW: return "software restart";
    case ESP_RST_PANIC: return "crash (panic)";
    case ESP_RST_INT_WDT: return "interrupt watchdog";
    case ESP_RST_TASK_WDT: return "task watchdog";
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_BROWNOUT: return "brownout (power dip)";
    case ESP_RST_DEEPSLEEP: return "deep sleep";
    default: return "other";
  }
}
// Name of the project that was last loaded (sent by the editor with the program, shown next to the board in the editor list).
static String progName;
static String cleanName(String n) {
  String o;
  for (size_t i = 0; i < n.length() && o.length() < 32; i++) { char c = n[i]; if ((uint8_t)c >= 32 && c != '"' && c != '\\' && c != 127) o += c; }
  o.trim();
  return o;
}
static void setProgName(const String& n) {
  progName = cleanName(n);
  mqtt_set_name(progName.c_str());
  prefs.begin("run", false);
  prefs.putString("pname", progName);
  prefs.end();
}
// Saved WiFi login (the "net" ssid) and whether it is joined: the editor asks before Download whether WiFi still needs sending.
static String wifiInfo() {
#if BOARD_NET_WIFI
  prefs.begin("net", true);
  bool set = prefs.getString("ssid", "").length() > 0;
  prefs.end();
  return String(",\"wifiset\":") + (set ? "true" : "false") + ",\"joined\":" + (WiFi.status() == WL_CONNECTED ? "true" : "false");
#else
  return String(",\"wifiset\":false,\"joined\":false");
#endif
}
static String infoJson() {
  String s = String("{\"app\":\"espLadder\",\"bin\":true,\"name\":\"") + devName + "\",\"prog\":\"" + progName + "\",\"fw\":\"" FW_VERSION "\",\"board\":\"" BOARD_ID "\",\"chip\":\"" BOARD_CHIP "\",\"ip\":\"" + ipString() +
             "\",\"ap\":" + (apMode ? "true" : "false") + ",\"apmode\":" + String(apCfgMode) + ",\"apssid\":\"" + apName + "\",\"apip\":\"" + (((int)WiFi.getMode() & (int)WIFI_MODE_AP) ? WiFi.softAPIP().toString() : String("")) + "\",\"host\":\"" + hostName + "\",\"run\":" + (running ? "true" : "false") +
             ",\"mqtt\":{\"on\":" + String(mqtt_enabled() ? "true" : "false") + ",\"connected\":" + String(mqtt_connected() ? "true" : "false") + "},\"otaPass\":" + String(otaPassSet() ? "true" : "false") + ",\"libs\":" LIB_JSON ",\"hasProgram\":" + (progValid ? "true" : "false") + ",\"scanMs\":" + String(progValid ? prog.scanMs : 0) +
             ",\"forces\":" + String(nForces) + ",\"forcesOn\":" + (forcesOn ? "true" : "false") + ",\"proj\":" + String(projectSize()) + ",\"ed\":" + String(editorSize()) + ",\"fsFree\":" + String(fsFree()) +
             ",\"crc\":" + String(progCrc) + ",\"mac\":\"" + macString() + "\",\"net\":\"" + (BOARD_NET_WIFI ? (BOARD_NET_ETH ? "wifi,ethernet" : "wifi") : (BOARD_NET_ETH ? "ethernet" : "")) + "\",\"freeHeap\":" + String(ESP.getFreeHeap()) + ",\"maxAlloc\":" + String(ESP.getMaxAllocHeap()) + ",\"minHeap\":" + String(ESP.getMinFreeHeap()) + ",\"uptime\":" + String(millis() / 1000) + ",\"reset\":\"" + resetReasonName() + "\",\"usbhttp\":true" + wifiInfo() + "}";
  return s;
}
static void handleInfo() { sendJson(200, infoJson()); }
static void handleState() {
  // the data table as hex: 8 characters per slot (little endian int32), nSlots slots
  int n = progValid ? prog.nSlots : 0;
  String s = "{\"run\":" + String(running ? "true" : "false") + ",\"scanUs\":" + String(scanUs) + ",\"scanMaxUs\":" + String(scanMaxUs) +
             ",\"scans\":" + String(scanCount) + ",\"n\":" + String(n) + ",\"over\":" + String(overrunCount) + ",\"avgUs\":" + String(scanAvgUs) + ",\"pus\":[";
  int np = progValid ? prog.nProg : 0;
  for (int i = 0; i < np; i++) { if (i) s += ","; s += String(rt.us[i]); }  // last run time of each program, microseconds
  s += "],\"pmax\":[";
  for (int i = 0; i < np; i++) { if (i) s += ","; s += String(rt.usMax[i]); }
  s += "],\"ev\":[";
  { int ne = pinrt.evSeq < PIN_EVENTS ? pinrt.evSeq : PIN_EVENTS; for (int k = 0; k < ne; k++) { const PinEvt& e = pinrt.ev[(uint16_t)(pinrt.evSeq - ne + k) % PIN_EVENTS]; if (k) s += ","; s += "[" + String(e.seq) + "," + String(e.inst) + "," + String(e.kind) + "]"; } }
  s += "],\"data\":\"" + bytesToHex((const uint8_t*)dt, (size_t)n * 4) + "\"}";
  sendJson(200, s);
}
static void handlePostProgram() {
  uint8_t* b = nullptr; size_t n = 0;
  if (!hexToBytes(server.arg("plain"), &b, &n)) { sendJson(400, "{\"ok\":false,\"err\":\"bad hex\"}"); return; }
  int e = loadProgram(b, n, true, server.arg("keep") == "1");
  free(b);
  if (e) { sendJson(400, "{\"ok\":false,\"err\":" + String(e) + "}"); return; }
  if (server.hasArg("name")) setProgName(server.arg("name"));
  sendJson(200, "{\"ok\":true,\"crc\":" + String(progCrc) + ",\"keep\":" + (server.arg("keep") == "1" ? "true" : "false") + "}");
}
// Binary program upload (multipart, streamed): needs only the program size in RAM. The older hex body
// (POST /api/program) needs about 5 times as much and can run a small board out of memory on a big program.
static uint8_t* pbBuf = nullptr; static size_t pbLen = 0, pbCap = 0; static bool pbBad = false;
static const size_t PB_MAX = 66000;
// The buffer grows with what actually arrives. It used to claim all PB_MAX up front, which fails on a
// board with a fragmented heap: plenty free in total, but no single 66 KB block (seen on an ESP32-WROOM-DA
// with 161 KB free and a largest block of 65,524), so even a 2 KB program was refused.
static void handleProgBinUpload() {
  HTTPUpload& u = server.upload();
  if (u.status == UPLOAD_FILE_START) {
    if (pbBuf) { free(pbBuf); pbBuf = nullptr; }
    pbLen = 0; pbCap = 0; pbBad = false;
  } else if (u.status == UPLOAD_FILE_WRITE) {
    if (pbBad) return;
    if (pbLen + u.currentSize > PB_MAX) { pbBad = true; return; }
    if (pbLen + u.currentSize > pbCap) {
      size_t want = pbCap ? pbCap * 2 : 4096;
      while (want < pbLen + u.currentSize) want *= 2;
      if (want > PB_MAX) want = PB_MAX;
      uint8_t* nb = (uint8_t*)realloc(pbBuf, want);
      if (!nb) { pbBad = true; return; }
      pbBuf = nb; pbCap = want;
    }
    memcpy(pbBuf + pbLen, u.buf, u.currentSize); pbLen += u.currentSize;
  } else if (u.status == UPLOAD_FILE_ABORTED) { pbBad = true; }
}
static void handleProgBinDone() {
  if (pbBad || !pbBuf || pbLen < 24) { if (pbBuf) { free(pbBuf); pbBuf = nullptr; } pbCap = 0; sendJson(400, "{\"ok\":false,\"err\":\"upload failed (out of memory or too large)\"}"); return; }
  bool keep = server.arg("keep") == "1";
  int e = loadProgram(pbBuf, pbLen, true, keep);
  free(pbBuf); pbBuf = nullptr; pbCap = 0;
  if (e) { sendJson(400, "{\"ok\":false,\"err\":" + String(e) + "}"); return; }
  if (server.hasArg("name")) setProgName(server.arg("name"));
  sendJson(200, "{\"ok\":true,\"crc\":" + String(progCrc) + ",\"keep\":" + (keep ? "true" : "false") + "}");
}
static void handleGetProgram() {
  File f = LittleFS.open(PROGRAM_PATH, "r");
  if (!f) { sendJson(404, "{\"ok\":false,\"err\":\"none\"}"); return; }
  size_t n = f.size();
  uint8_t* b = (uint8_t*)malloc(n);
  if (!b || f.read(b, n) != n) { f.close(); if (b) free(b); sendJson(500, "{\"ok\":false}"); return; }
  f.close();
  String hex = bytesToHex(b, n);
  free(b);
  sendJson(200, "{\"ok\":true,\"hex\":\"" + hex + "\"}");
}
// ---------- stored project (GET/POST /api/project) ----------
// The board runs compiled bytecode, which has no tag names, comments or library manifests, so on its own it
// cannot be turned back into something editable. The editor therefore sends the project file itself right after
// every program download and the board keeps it as one opaque blob in LittleFS (the editor compresses it, the
// board never looks inside). A new program download deletes the stored copy first, so the copy can never
// belong to an older program than the one running; the editor then sends the new one. If the copy does not fit
// the board says so and the program is untouched: this file is never allowed to take room the program,
// forces or MQTT files need.
static const size_t PROJ_MAX = 300000;      // largest copy accepted
static const size_t FS_RESERVE = 96000;     // always left free for program.ldr, forces.txt and the MQTT files
static File projFile;
static size_t projLen = 0;
static const char* projErr = nullptr;       // set by the upload handler, reported when the request finishes
static size_t fsFree() { size_t t = LittleFS.totalBytes(), u = LittleFS.usedBytes(); return t > u ? t - u : 0; }
static size_t projectSize() {
  File f = LittleFS.open(PROJECT_PATH, "r");
  if (!f) return 0;
  size_t n = f.size(); f.close();
  return n;
}
static void handleProjectUpload() {
  HTTPUpload& u = server.upload();
  if (u.status == UPLOAD_FILE_START) {
    if (projFile) projFile.close();
    LittleFS.remove(PROJECT_TMP);
    projErr = nullptr; projLen = 0;
    projFile = LittleFS.open(PROJECT_TMP, "w");
    if (!projFile) projErr = "could not open the file";
  } else if (u.status == UPLOAD_FILE_WRITE) {
    if (projErr || !projFile) return;
    if (projLen + u.currentSize > PROJ_MAX) { projErr = "project too big"; return; }
    if (fsFree() < FS_RESERVE + u.currentSize) { projErr = "not enough free space on the board"; return; }
    if (projFile.write(u.buf, u.currentSize) != u.currentSize) { projErr = "write failed"; return; }
    projLen += u.currentSize;
  } else if (u.status == UPLOAD_FILE_END) {
    if (projFile) projFile.close();
  } else if (u.status == UPLOAD_FILE_ABORTED) {
    if (projFile) projFile.close();
    projErr = "upload aborted";
  }
}
static void handleProjectDone() {
  if (projErr || projLen == 0) {
    LittleFS.remove(PROJECT_TMP);
    sendJson(400, String("{\"ok\":false,\"err\":\"") + (projErr ? projErr : "no data") + "\"}");
    return;
  }
  LittleFS.remove(PROJECT_PATH);
  if (!LittleFS.rename(PROJECT_TMP, PROJECT_PATH)) { LittleFS.remove(PROJECT_TMP); sendJson(500, "{\"ok\":false,\"err\":\"could not save\"}"); return; }
  sendJson(200, String("{\"ok\":true,\"bytes\":") + projLen + ",\"fsFree\":" + fsFree() + "}");
}
static void handleProjectGet() {
  File f = LittleFS.open(PROJECT_PATH, "r");
  if (!f) { sendJson(404, "{\"ok\":false,\"err\":\"none\"}"); return; }
  cors();
  server.streamFile(f, "application/octet-stream");
  f.close();
}
// ---------- board served editor (POST /api/editor, GET /) ----------
// The editor page itself, gzipped by the editor's own tools (tools/build_board_editor.mjs) and sent here once from a
// computer. From then on a phone or tablet on the board's network opens the board's address and gets the editor,
// which talks to this same address. Stored as one opaque file in LittleFS; OTA does not touch it. POST with
// delete=1 removes it. Like the project copy it never takes the room the program, forces or MQTT files need.
static const size_t ED_MAX = 450000;
static File edFile;
static size_t edLen = 0;
static const char* edErr = nullptr;
static size_t editorSize() {
  File f = LittleFS.open(EDITOR_PATH, "r");
  if (!f) return 0;
  size_t n = f.size(); f.close();
  return n;
}
static void handleEditorUpload() {
  HTTPUpload& u = server.upload();
  if (u.status == UPLOAD_FILE_START) {
    if (edFile) edFile.close();
    LittleFS.remove(EDITOR_TMP);
    edErr = nullptr; edLen = 0;
    edFile = LittleFS.open(EDITOR_TMP, "w");
    if (!edFile) edErr = "could not open the file";
  } else if (u.status == UPLOAD_FILE_WRITE) {
    if (edErr || !edFile) return;
    if (edLen + u.currentSize > ED_MAX) { edErr = "editor too big"; return; }
    if (fsFree() < FS_RESERVE + u.currentSize) { edErr = "not enough free space on the board"; return; }
    if (edFile.write(u.buf, u.currentSize) != u.currentSize) { edErr = "write failed"; return; }
    edLen += u.currentSize;
  } else if (u.status == UPLOAD_FILE_END) {
    if (edFile) edFile.close();
  } else if (u.status == UPLOAD_FILE_ABORTED) {
    if (edFile) edFile.close();
    edErr = "upload aborted";
  }
}
static void handleEditorDone() {
  if (server.hasArg("delete")) { LittleFS.remove(EDITOR_PATH); sendJson(200, String("{\"ok\":true,\"fsFree\":") + fsFree() + "}"); return; }
  if (edErr || edLen == 0) {
    LittleFS.remove(EDITOR_TMP);
    sendJson(400, String("{\"ok\":false,\"err\":\"") + (edErr ? edErr : "no data") + "\"}");
    return;
  }
  // a gzip file starts 1f 8b; refuse anything else so "/" can never serve garbage
  File t = LittleFS.open(EDITOR_TMP, "r");
  bool gz = t && t.size() > 2 && t.read() == 0x1f && t.read() == 0x8b;
  if (t) t.close();
  if (!gz) { LittleFS.remove(EDITOR_TMP); sendJson(400, "{\"ok\":false,\"err\":\"not a gzip file\"}"); return; }
  LittleFS.remove(EDITOR_PATH);
  if (!LittleFS.rename(EDITOR_TMP, EDITOR_PATH)) { LittleFS.remove(EDITOR_TMP); sendJson(500, "{\"ok\":false,\"err\":\"could not save\"}"); return; }
  sendJson(200, String("{\"ok\":true,\"bytes\":") + edLen + ",\"fsFree\":" + fsFree() + "}");
}
// ---------- trend (scan-exact capture) ----------
// POST /api/trend: lines "every N", "pre N", "post N", "trig <slot> <none|rise|fall|change|true|false>",
// "ch <slot>" (up to 16), "run 1" plus "cap N" for a free running trend, or "stop".
static void handleTrendPost() {
  String body = server.arg("plain");
  uint32_t every = 1, pre = 0, post = 100; int tSlot = -1, tMode = TM_NONE, nch = 0; uint16_t slots[TREND_MAXCH];
  bool stopReq = false, runReq = false;
  uint32_t runCap = 300;
  int pos = 0;
  while (pos < (int)body.length()) {
    int e = body.indexOf('\n', pos); if (e < 0) e = body.length();
    String ln = body.substring(pos, e); ln.trim(); pos = e + 1;
    if (ln == "stop") stopReq = true;
    else if (ln.startsWith("every ")) every = ln.substring(6).toInt();
    else if (ln.startsWith("pre ")) pre = ln.substring(4).toInt();
    else if (ln.startsWith("post ")) post = ln.substring(5).toInt();
    else if (ln.startsWith("run ")) runReq = ln.substring(4).toInt() != 0;
    else if (ln.startsWith("cap ")) runCap = ln.substring(4).toInt();
    else if (ln.startsWith("ch ")) { int v = ln.substring(3).toInt(); if (nch < TREND_MAXCH && v >= 0 && v < LVM_DT_SIZE) slots[nch++] = (uint16_t)v; }
    else if (ln.startsWith("trig ")) {
      int sp = ln.indexOf(' ', 5); if (sp < 0) continue;
      tSlot = ln.substring(5, sp).toInt(); String m = ln.substring(sp + 1);
      tMode = m == "rise" ? TM_RISE : m == "fall" ? TM_FALL : m == "change" ? TM_CHANGE : m == "true" ? TM_TRUE : m == "false" ? TM_FALSE : TM_NONE;
      if (tSlot < 0 || tSlot >= LVM_DT_SIZE) tSlot = -1, tMode = TM_NONE;
    }
  }
  if (stopReq) { xSemaphoreTake(progLock, portMAX_DELAY); trend.stop(); xSemaphoreGive(progLock); sendJson(200, "{\"ok\":true}"); return; }
  if (nch < 1) { sendJson(400, "{\"ok\":false,\"err\":\"no channels\"}"); return; }
  if (every < 1) every = 1;
  if (runReq && (runCap < 10 || runCap > 20000)) { sendJson(400, "{\"ok\":false,\"err\":\"bad cap\"}"); return; }
  size_t words = runReq ? (size_t)runCap * (1 + nch) : (size_t)(pre + 1 + post) * (1 + nch);
  if (!runReq && (pre > 20000 || post > 20000)) { sendJson(400, "{\"ok\":false,\"err\":\"too many samples (max 24000 words)\"}"); return; }
  if (words > 24000) { sendJson(400, "{\"ok\":false,\"err\":\"too many samples (max 24000 words)\"}"); return; }
  xSemaphoreTake(progLock, portMAX_DELAY);
  trend.state = TR_IDLE;  // the scan task ignores the buffer while idle
  int32_t* nb = (int32_t*)realloc(trendBuf, words * sizeof(int32_t));
  if (!nb) { xSemaphoreGive(progLock); sendJson(500, "{\"ok\":false,\"err\":\"out of memory\"}"); return; }
  trendBuf = nb;
  if (runReq) trend.armRun(trendBuf, nch, slots, every, runCap);
  else trend.arm(trendBuf, nch, slots, every, pre, post, tSlot, tMode);
  xSemaphoreGive(progLock);
  sendJson(200, String("{\"ok\":true,\"cap\":") + String(trend.cap) + "}");
}
// GET /api/trend, or GET /api/trend?from=<sample number> while a running trend is going.
// A running trend answers with the samples from the cursor on: "first" is the oldest still in the ring
// (a cursor below it means the editor was away too long and lost some) and "written" is the next cursor.
// At most TREND_MAX_SEND rows go out at a time, so one answer never gets huge.
#define TREND_MAX_SEND 600
static void handleTrendGet() {
  cors();
  const bool running = trend.freeRun;
  const bool done = trend.state == TR_DONE;
  uint32_t n = 0, from = 0, first = 0;
  if (running && server.hasArg("from")) {
    first = trend.firstAbs();
    from = (uint32_t)server.arg("from").toInt();
    if (from < first) from = first;              // the editor fell behind, start it again at the oldest kept
    if (from > trend.written) from = trend.written;
    n = trend.written - from;
    if (n > TREND_MAX_SEND) n = TREND_MAX_SEND;
  } else if (done) n = trend.count();
  String h = String("{\"state\":") + trend.state + ",\"nch\":" + trend.nch + ",\"every\":" + trend.every + ",\"got\":" + (trend.written < trend.cap ? trend.written : trend.cap) +
             ",\"cap\":" + trend.cap + ",\"n\":" + n + ",\"trig\":" + (done && !running ? trend.trigPos() : -1) +
             ",\"first\":" + first + ",\"from\":" + from + ",\"written\":" + trend.written +
             ",\"scanMs\":" + String(progValid ? prog.scanMs : 0) + ",\"data\":\"";
  server.setContentLength(CONTENT_LENGTH_UNKNOWN);
  server.send(200, "application/json", "");
  server.sendContent(h);
  size_t rw = 1 + trend.nch;
  if (running && server.hasArg("from")) {
    for (uint32_t i = 0; i < n; i++) { String chunk = bytesToHex((const uint8_t*)trend.rowAbs(from + i), rw * 4); server.sendContent(chunk); }
  } else if (done) {
    for (uint32_t i = 0; i < n; i++) { String chunk = bytesToHex((const uint8_t*)trend.row(i), rw * 4); server.sendContent(chunk); }
  }
  server.sendContent("\"}");
}
static void handleRun() {
  bool on = server.arg("plain").startsWith("1");
  setRun(on);
  sendJson(200, "{\"ok\":true,\"run\":" + String(running ? "true" : "false") + "}");
}
static void handleMqttGet() { sendJson(200, mqtt_config_json()); }
static void handleMqttPost() {
  if (!mqtt_set_config(server.arg("plain"))) { sendJson(400, "{\"ok\":false,\"err\":\"bad settings\"}"); return; }
  sendJson(200, mqtt_config_json());
}
static void handleMqttTplGet() { cors(); server.send(200, "text/plain", mqtt_get_template()); }
static void handleMqttTplPost() {
  if (!mqtt_set_template(server.arg("plain"))) { sendJson(400, "{\"ok\":false,\"err\":\"template too long (1500 bytes) or not saved\"}"); return; }
  sendJson(200, "{\"ok\":true}");
}
// GET /api/force: the force list as text. POST /api/force: replace it (same text), saved in LittleFS.
static void handleForceGet() {
  cors();
  server.send(200, "text/plain", forceTextOut());
}
static void handleForcePost() {
  if (!parseForceText(server.arg("plain"))) { sendJson(400, "{\"ok\":false,\"err\":\"bad force list\"}"); return; }
  saveForces();
  sendJson(200, "{\"ok\":true,\"forces\":" + String(nForces) + ",\"forcesOn\":" + (forcesOn ? "true" : "false") + "}");
}
// POST /api/set, body "<slot> <value>": one write into the data table that is not kept. The editor sends it for a
// double-click on a contact or coil, so the program is free to change the value on the next scan. Input slots (the
// pin is read again every scan) and device slots are refused, because the write would be gone within a scan.
static void handleSet() {
  String body = server.arg("plain"); body.trim();
  int sp = body.indexOf(' ');
  if (sp < 1) { sendJson(400, "{\"ok\":false,\"err\":\"bad request\"}"); return; }
  long slot = body.substring(0, sp).toInt();
  long v = strtol(body.substring(sp + 1).c_str(), nullptr, 10);
  if (!progValid || slot < 0 || slot >= prog.nSlots) { sendJson(400, "{\"ok\":false,\"err\":\"no such slot\"}"); return; }
  bool refused = false;
  xSemaphoreTake(progLock, portMAX_DELAY);
  for (int i = 0; i < prog.nIn; i++) if (prog.in[i].slot == slot) refused = true;
  for (int i = 0; i < prog.nDev; i++) if (prog.dev[i].slot == slot) refused = true;
  if (aio_read_only(&prog, (int)slot)) refused = true;
  if (!refused) dt[slot] = (int32_t)v;
  xSemaphoreGive(progLock);
  if (refused) { sendJson(400, "{\"ok\":false,\"err\":\"input or device slot\"}"); return; }
  sendJson(200, "{\"ok\":true}");
}
static void handleMqttMap() {
  if (!mqtt_set_map(server.arg("plain"))) { sendJson(400, "{\"ok\":false,\"err\":\"bad map\"}"); return; }
  sendJson(200, "{\"ok\":true,\"tags\":" + String(mqtt_map_count()) + "}");
}
// ---------- WiFi login over USB ----------
// One line on the USB serial port: "ESPLADDER-WIFI <ssid as hex> <password as hex, or - for an open network>".
// Hex, so a name with spaces or any other character arrives unchanged. It goes into the same store as
// POST /api/wifi and the board restarts to join. The answer is "ESPLADDER-WIFI OK" or "ESPLADDER-WIFI ERR <why>".
// editor/js/usbwifi.js is the sender. Needs no network, which is the point: it is how a board that cannot be
// reached any other way gets its first WiFi.
static bool hexDecode(const String& h, String& out) {
  if (h.length() % 2) return false;
  out = "";
  for (unsigned i = 0; i < h.length(); i += 2) {
    int v = 0;
    for (int k = 0; k < 2; k++) {
      char c = h[i + k];
      int n = (c >= '0' && c <= '9') ? c - '0' : (c >= 'a' && c <= 'f') ? c - 'a' + 10 : (c >= 'A' && c <= 'F') ? c - 'A' + 10 : -1;
      if (n < 0) return false;
      v = v * 16 + n;
    }
    out += (char)v;
  }
  return true;
}
static void serialWifiLine(String line) {
  static const char TAG[] = "ESPLADDER-WIFI ";
  if (!line.startsWith(TAG)) return;
#if !BOARD_NET_WIFI
  Serial.println("ESPLADDER-WIFI ERR nowifi");  // the board definition lists no WiFi
  return;
#endif
  String rest = line.substring(sizeof(TAG) - 1);
  rest.trim();
  int sp = rest.indexOf(' ');
  String ssid, pass;
  if (sp < 1 || !hexDecode(rest.substring(0, sp), ssid)) { Serial.println("ESPLADDER-WIFI ERR format"); return; }
  String ph = rest.substring(sp + 1);
  ph.trim();
  if (ph != "-" && !hexDecode(ph, pass)) { Serial.println("ESPLADDER-WIFI ERR format"); return; }
  if (ssid.length() < 1 || ssid.length() > 32) { Serial.println("ESPLADDER-WIFI ERR ssid"); return; }
  if (pass.length() && (pass.length() < 8 || pass.length() > 63)) { Serial.println("ESPLADDER-WIFI ERR password"); return; }
  // Its own Preferences object: the shared `prefs` is also used by the web server's task, and begin() on a handle that
  // is already open does nothing, so the login would be dropped while the answer still said OK. Read back before OK.
  Preferences np;
  bool saved = np.begin("net", false);
  if (saved) { np.putString("ssid", ssid); np.putString("pass", pass); saved = np.getString("ssid", "") == ssid && np.getString("pass", "") == pass; np.end(); }
  if (!saved) { Serial.println("ESPLADDER-WIFI ERR store"); return; }
  Serial.println("ESPLADDER-WIFI OK");
  Serial.flush();
  delay(300);
  ESP.restart();
}
// ---------- program over USB ----------
// The same serial port takes a compiled program, for a board that is not on any network. Lines, each answered:
//   ESPLADDER-PROG BEGIN <length> <name as hex, or ->   -> READY (the buffer is allocated)
//   ESPLADDER-PROG DATA <offset> <hex>                  -> ACK <bytes so far> (a repeated chunk is acknowledged, not added twice)
//   ESPLADDER-PROG END                                  -> OK <crc> after the program is loaded and saved, or ERR <why>
// ERR is a word (size, memory, format, order, short, none) or the number loadProgram returned (9 or 10 are library errors, 11 an older program format).
// One chunk per line and an ACK before the next keeps the 256 byte serial buffer from overflowing while loop() is busy.
// A transfer that goes quiet for 10 s is dropped. editor/js/usbprog.js is the sender. Unlike a WiFi download it does
// not store the project copy, the MQTT map or forces (those are HTTP routes).
static uint8_t* spBuf = nullptr;
static size_t spLen = 0, spWant = 0;
static String spName;
static bool spHasName = false;
static uint32_t spLast = 0;
static void spDrop() { if (spBuf) free(spBuf); spBuf = nullptr; spLen = spWant = 0; }
static void spReply(const String& r) { Serial.print("ESPLADDER-PROG "); Serial.println(r); }
static int hexNibble(char c) { return (c >= '0' && c <= '9') ? c - '0' : (c >= 'a' && c <= 'f') ? c - 'a' + 10 : (c >= 'A' && c <= 'F') ? c - 'A' + 10 : -1; }
static void serialProgLine(String rest) {
  rest.trim();
  int sp = rest.indexOf(' ');
  String verb = sp < 0 ? rest : rest.substring(0, sp);
  String args = sp < 0 ? String("") : rest.substring(sp + 1);
  spLast = millis();
  if (verb == "BEGIN") {
    spDrop();
    int a = args.indexOf(' ');
    long len = args.toInt();
    String nm = a < 0 ? String("-") : args.substring(a + 1);
    nm.trim();
    if (len < 24 || len > (long)PB_MAX) { spReply("ERR size"); return; }
    spHasName = nm != "-" && nm.length() > 0;
    if (spHasName && !hexDecode(nm, spName)) { spReply("ERR format"); return; }
    spBuf = (uint8_t*)malloc((size_t)len);
    if (!spBuf) { spReply("ERR memory"); return; }
    spWant = (size_t)len; spLen = 0;
    spReply("READY");
  } else if (verb == "DATA") {
    if (!spBuf) { spReply("ERR none"); return; }
    int a = args.indexOf(' ');
    if (a < 1) { spReply("ERR format"); return; }
    long off = args.substring(0, a).toInt();
    String h = args.substring(a + 1);
    h.trim();
    if (h.length() % 2 || h.length() == 0) { spDrop(); spReply("ERR format"); return; }
    size_t n = h.length() / 2;
    if (off >= 0 && (size_t)off + n == spLen) { spReply("ACK " + String((unsigned)spLen)); return; }   // the editor repeated a chunk we already have
    if (off < 0 || (size_t)off != spLen) { spDrop(); spReply("ERR order"); return; }
    if (spLen + n > spWant) { spDrop(); spReply("ERR size"); return; }
    for (size_t i = 0; i < n; i++) {
      int hi = hexNibble(h[2 * i]), lo = hexNibble(h[2 * i + 1]);
      if (hi < 0 || lo < 0) { spDrop(); spReply("ERR format"); return; }
      spBuf[spLen + i] = (uint8_t)(hi * 16 + lo);
    }
    spLen += n;
    spReply("ACK " + String((unsigned)spLen));
  } else if (verb == "END") {
    if (!spBuf) { spReply("ERR none"); return; }
    if (spLen != spWant) { spDrop(); spReply("ERR short"); return; }
    int e = loadProgram(spBuf, spWant, true, false);
    spDrop();
    if (e) { spReply("ERR " + String(e)); return; }
    if (spHasName) setProgName(spName);
    spReply("OK " + String(progCrc));
  }
}
// Reads the stored project copy over USB, for a board with no WiFi to ask:
//   ESPLADDER-PROJ INFO          -> ESPLADDER-PROJ INFO <has program 0|1> <program crc> <project bytes> <firmware>
//   ESPLADDER-PROJ GET <off> <n> -> ESPLADDER-PROJ DATA <off> <hex>    (n up to PR_CHUNK; fewer at the end of the file)
// or ESPLADDER-PROJ ERR format|range. The editor asks for one piece at a time, so nothing is buffered here.
static const size_t PR_CHUNK = 192;
static uint32_t prLast = 0;
static void prReply(const char* r) { Serial.print("ESPLADDER-PROJ "); Serial.println(r); }
static void serialProjLine(String rest) {
  rest.trim();
  prLast = millis();
  if (rest == "INFO") {
    Serial.print("ESPLADDER-PROJ INFO "); Serial.print(progValid ? 1 : 0); Serial.print(' '); Serial.print((unsigned long)progCrc);
    Serial.print(' '); Serial.print((unsigned)projectSize()); Serial.print(' '); Serial.println(FW_VERSION);
    return;
  }
  if (!rest.startsWith("GET ")) { prReply("ERR format"); return; }
  String a = rest.substring(4);
  a.trim();
  int sp = a.indexOf(' ');
  if (sp < 1) { prReply("ERR format"); return; }
  long off = a.substring(0, sp).toInt(), n = a.substring(sp + 1).toInt();
  if (off < 0 || n < 1 || n > (long)PR_CHUNK) { prReply("ERR format"); return; }
  size_t size = projectSize();
  if ((size_t)off >= size) { prReply("ERR range"); return; }
  File f = LittleFS.open(PROJECT_PATH, "r");
  if (!f || !f.seek((size_t)off)) { if (f) f.close(); prReply("ERR range"); return; }
  uint8_t b[PR_CHUNK];
  size_t want = (size_t)n < size - (size_t)off ? (size_t)n : size - (size_t)off;
  size_t got = f.read(b, want);
  f.close();
  static const char HX[] = "0123456789abcdef";
  char hx[2 * PR_CHUNK + 1];
  for (size_t i = 0; i < got; i++) { hx[2 * i] = HX[b[i] >> 4]; hx[2 * i + 1] = HX[b[i] & 15]; }
  hx[2 * got] = 0;
  Serial.print("ESPLADDER-PROJ DATA "); Serial.print((unsigned)off); Serial.print(' '); Serial.println(hx);
}
// ---------- web requests over USB ----------
// ESPLADDER-HTTP lines (the format is in usbhttp.h) carry a web request to this board's own web server through a socket to
// 127.0.0.1, so every route works over USB with no change to its handler. The handlers run in netTask as for any client:
// loop() only moves bytes, in small steps that never wait for the server, so MQTT, the status light and the retain save keep
// running. Nothing is held whole: a chunk of the body goes straight on, the answer leaves in parts.
static UhReq uh;
static UhResp uhResp;
static UhBody uhBody;
static WiFiClient uhCli;
static bool uhHead = false;      // the RES line went out
static size_t uhTxCap = 0;       // the most Serial can hold when empty (0: it does not say)
static char uhOut[UH_OUT_MAX];   // only loop() writes lines
// Room in the serial send buffer. When the computer stops reading, the buffer fills and the request waits (and times out)
// instead of blocking the board.
static bool uhRoom(size_t n) {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  size_t need = n < uhTxCap ? n : uhTxCap;
  return (size_t)Serial.availableForWrite() >= need;
#else
  (void)n;
  return true;
#endif
}
// A line goes out in one write, so a log line from another task cannot land in the middle of it.
static void uhSend(size_t n) { if (n && uhRoom(n)) Serial.write((const uint8_t*)uhOut, n); }
static void uhEmit(void*, uint32_t off, const uint8_t* p, size_t n) { uhSend(uh_l_part(uh.id, off, p, n, uhOut)); }
static void uhEnd() { uhCli.stop(); uh_reset(uh); uhActive = false; }
static void uhFail(const char* word) { uhSend(uh_l_err(uh.id, word, uhOut)); uhEnd(); }
static void uhReply(const UhAct& a) {
  if (a.reply == UH_A_READY) uhSend(uh_l_ready(a.id, uhOut));
  else if (a.reply == UH_A_ACK) uhSend(uh_l_ack(a.id, a.n, uhOut));
  else if (a.reply == UH_A_ERR) uhSend(uh_l_err(a.id, a.err, uhOut));
}
static bool uhStart() {   // connect and send the head. False: the request is over (ERR sent)
  uhCli.stop();
  uh_resp_reset(uhResp); uh_body_reset(uhBody); uhHead = false;
  if (!(netUp || webOnly)) { uhFail("server"); return false; }
  if (!uhCli.connect(IPAddress(127, 0, 0, 1), 80, 1000)) { uhFail("server"); return false; }
  uhCli.setNoDelay(true);
  char h[UH_PATH_MAX + UH_TYPE_MAX + 128];
  size_t n = uh_head(uh, h, sizeof h);
  if (!n) { uhFail("format"); return false; }
  if (uhCli.write((const uint8_t*)h, n) != n) { uhFail("server"); return false; }
  return true;
}
static void uhLine(const char* l, size_t n) {
  UhMsg m;
  if (uh_parse(l, n, m) == UH_L_OTHER) return;
  UhAct a;
  uh_line(uh, m, millis(), a);
  if (a.dropOld) uhCli.stop();
  if (a.start) { uhActive = true; if (!uhStart()) return; }
  if (a.fwdN && uhCli.write(a.fwd, a.fwdN) != a.fwdN) { uhFail("server"); return; }
  uhReply(a);
  uhActive = uh.st != UH_IDLE;
}
// Called from loop(): bring the answer back, a part at a time, and drop a request that went quiet.
static void uhStep() {
  if (uh.st == UH_IDLE) return;
  uint32_t now = millis();
  UhAct a;
  if (uh_tick(uh, now, a)) { uhCli.stop(); uhReply(a); uhActive = false; return; }
  if (uh.st != UH_RUN) return;
  for (int round = 0; round < 6; round++) {
    if (!uhRoom(2 * UH_OUT_MAX)) return;   // RES and a part, or the last part and DONE
    int av = uhCli.available();
    bool over = uhHead && uhResp.hasLen && uhBody.total >= uhResp.len;
    if (av > 0 && !over) {
      uint8_t t[UH_PART_MAX];
      size_t n = (size_t)av < sizeof t ? (size_t)av : sizeof t;
      if (uhHead && n > UH_PART_MAX - uhBody.n) n = UH_PART_MAX - uhBody.n;   // at most one part comes out of one read
      int got = uhCli.read(t, n);
      if (got <= 0) return;
      uh.last = now;
      const uint8_t* b = nullptr; size_t bn = 0;
      int q = uh_resp_feed(uhResp, t, (size_t)got, &b, &bn);
      if (q == UH_R_BAD) { uhFail("server"); return; }
      if (q == UH_R_HEAD) { uhHead = true; uhSend(uh_l_res(uh.id, uhResp.status, uhResp.type, uhOut)); }
      if (q == UH_R_HEAD || q == UH_R_BODY) uh_body_add(uhBody, b, bn, uhEmit, nullptr);
      continue;
    }
    over = uhHead && uhResp.hasLen && uhBody.total >= uhResp.len;
    if (over || (av <= 0 && !uhCli.connected())) {
      if (!uhHead) { uhFail("server"); return; }
      uh_body_flush(uhBody, uhEmit, nullptr);
      uhSend(uh_l_done(uh.id, uhBody.total, uhBody.crc, uhOut));
      uhEnd();
      return;
    }
    return;   // the server has not answered yet
  }
}
// USB without a network: the same facts as GET /api/info, and run or stop.
//   ESPLADDER-INFO        -> ESPLADDER-INFO {json}
//   ESPLADDER-RUN 0|1     -> ESPLADDER-RUN OK 0|1
static void serialLine(String l) {
  l.trim();
  if (l == "ESPLADDER-INFO") { Serial.print("ESPLADDER-INFO "); Serial.println(infoJson()); return; }
  if (l == "ESPLADDER-RUN 0" || l == "ESPLADDER-RUN 1") { setRun(l.endsWith("1")); Serial.print("ESPLADDER-RUN OK "); Serial.println(running ? 1 : 0); return; }
  if (l.startsWith("ESPLADDER-PROG ")) serialProgLine(l.substring(15));
  else if (l.startsWith("ESPLADDER-PROJ ")) serialProjLine(l.substring(15));
  else serialWifiLine(l);
}
// The serial buffers are made bigger before Serial starts: a whole line has to fit in the receive buffer between two looks of
// loop(), and a few answer lines in the send buffer. Not every Serial class has both calls, so the ones it lacks are skipped.
template <class S> static auto uhRx(S& s, size_t n, int) -> decltype(s.setRxBufferSize(n), void()) { s.setRxBufferSize(n); }
template <class S> static void uhRx(S&, size_t, long) {}
template <class S> static auto uhTx(S& s, size_t n, int) -> decltype(s.setTxBufferSize(n), void()) { s.setTxBufferSize(n); }
template <class S> static void uhTx(S&, size_t, long) {}
static void uhSetBuffers() { uhRx(Serial, 2048, 0); uhTx(Serial, 2048, 0); }
// The core's USB driver can miss the "sent" interrupt, and then a finished line stays in the send buffer until something else is
// written (seen on a real S3: one write in three stalled). loop() asks for the interrupt again while bytes are waiting.
static void usbKick() {
#ifdef USB_KICK
  if (uhTxCap && (size_t)Serial.availableForWrite() < uhTxCap) {
    usb_serial_jtag_ll_txfifo_flush();
    usb_serial_jtag_ll_ena_intr_mask(USB_SERIAL_JTAG_INTR_SERIAL_IN_EMPTY);
  }
#endif
}
static void serialPoll() {
  static char line[UH_LINE_MAX + 1];   // the longest line is a web request line (usbhttp.h)
  static size_t ln = 0;
  static bool over = false;            // the line is too long: skip the rest of it
  if (spBuf && millis() - spLast > 10000) spDrop();
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n' || c == '\r') {
      size_t n = ln; ln = 0;
      if (over) { over = false; continue; }
      if (!n) continue;
      line[n] = 0;
      if (n >= sizeof(UH_PREFIX) - 1 && !memcmp(line, UH_PREFIX, sizeof(UH_PREFIX) - 1)) uhLine(line, n);
      else serialLine(String(line));
      continue;
    }
    if (ln < UH_LINE_MAX) line[ln++] = c; else over = true;   // far longer than a valid line: drop it
  }
}
static void handleWifi() {
#if !BOARD_NET_WIFI
  sendJson(400, "{\"ok\":false,\"err\":\"nowifi\"}");  // the board definition lists no WiFi
  return;
#endif
  String ssid = server.arg("ssid"), pass = server.arg("pass");
  if (!ssid.length()) { sendJson(400, "{\"ok\":false,\"err\":\"ssid\"}"); return; }
  prefs.begin("net", false);
  prefs.putString("ssid", ssid);
  prefs.putString("pass", pass);
  prefs.end();
  sendJson(200, "{\"ok\":true,\"note\":\"restarting\"}");
  restartSoon(500);
}
// ---------- own network (access point) settings: GET/POST /api/ap, EMBED_AP from a built .bin ----------
static bool okText(const String& s, size_t mn, size_t mx) {
  if (s.length() < mn || s.length() > mx) return false;
  for (size_t i = 0; i < s.length(); i++) { char c = s[i]; if (c < 32 || c > 126 || c == '"' || c == '\\') return false; }
  return true;
}
static bool okHost(const String& s) {
  if (s.length() < 1 || s.length() > 32 || s[0] == '-' || s[s.length() - 1] == '-') return false;
  for (size_t i = 0; i < s.length(); i++) { char c = s[i]; if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return false; }
  return true;
}
static bool parseIp(const String& s, IPAddress& out) {
  int a, b, c, d; char tail;
  if (sscanf(s.c_str(), "%d.%d.%d.%d%c", &a, &b, &c, &d, &tail) != 4) return false;
  if (a < 1 || a > 223 || a == 127 || b < 0 || b > 255 || c < 0 || c > 255 || d < 1 || d > 254) return false;
  out = IPAddress(a, b, c, d);
  return true;
}
static bool parseMask(const String& s, IPAddress& out) {
  int a, b, c, d; char tail;
  if (sscanf(s.c_str(), "%d.%d.%d.%d%c", &a, &b, &c, &d, &tail) != 4) return false;
  if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) return false;
  uint32_t m = ((uint32_t)a << 24) | ((uint32_t)b << 16) | ((uint32_t)c << 8) | (uint32_t)d, inv = ~m;
  if (m == 0 || (inv & (inv + 1)) != 0) return false;
  out = IPAddress(a, b, c, d);
  return true;
}
static uint32_t ipInt(const IPAddress& a) { return ((uint32_t)a[0] << 24) | ((uint32_t)a[1] << 16) | ((uint32_t)a[2] << 8) | (uint32_t)a[3]; }
// text = "key=value" lines (mode ssid pass ip host; fixed fip fgw fmask fdns for a fixed address on the joined WiFi). Missing keys keep their value; an empty pass keeps the password,
// an empty ssid, ip or host goes back to the default. Returns "" when stored, else what was wrong.
static String applyApText(const String& text) {
  prefs.begin("ap", true);
  uint8_t mode = prefs.getUChar("mode", 0);
  String ssid = prefs.getString("ssid", ""), pass = prefs.getString("pass", ""), ip = prefs.getString("ip", ""), host = prefs.getString("host", "");
  uint8_t fixed = prefs.getUChar("fix", 0);
  String fip = prefs.getString("fip", ""), fgw = prefs.getString("fgw", ""), fmask = prefs.getString("fmask", ""), fdns = prefs.getString("fdns", "");
  prefs.end();
  String wssid = "", wpass = "";  // router login, stored in the "net" namespace only when an ssid is given
  int p = 0;
  while (p < (int)text.length()) {
    int e = text.indexOf('\n', p);
    if (e < 0) e = text.length();
    String ln = text.substring(p, e);
    p = e + 1;
    ln.trim();
    int q = ln.indexOf('=');
    if (q <= 0) continue;
    String k = ln.substring(0, q), v = ln.substring(q + 1);
    if (k == "mode") mode = (uint8_t)v.toInt();
    else if (k == "ssid") ssid = v;
    else if (k == "pass") { if (v.length()) pass = v; }
    else if (k == "ip") ip = v;
    else if (k == "host") host = v;
    else if (k == "fixed") fixed = v.toInt() ? 1 : 0;
    else if (k == "fip") fip = v;
    else if (k == "fgw") fgw = v;
    else if (k == "fmask") fmask = v;
    else if (k == "fdns") fdns = v;
    else if (k == "wssid") wssid = v;
    else if (k == "wpass") wpass = v;
  }
  IPAddress tmp;
  if (mode > 2) return "mode";
  if (ssid.length() && !okText(ssid, 1, 32)) return "network name";
  if (pass.length() && !okText(pass, 8, 63)) return "password (8 to 63 characters)";
  if (ip.length() && !parseIp(ip, tmp)) return "board address";
  if (host.length() && !okHost(host)) return "web name";
  if (wssid.length() && !okText(wssid, 1, 32)) return "WiFi name";
  if (wssid.length() && wpass.length() && !okText(wpass, 8, 63)) return "WiFi password (8 to 63 characters)";
  IPAddress fi, fg, fm, fd;
  if (fip.length() && !parseIp(fip, fi)) return "fixed address";
  if (fgw.length() && !parseIp(fgw, fg)) return "gateway";
  if (fmask.length() && !parseMask(fmask, fm)) return "subnet mask";
  if (fdns.length() && !parseIp(fdns, fd)) return "DNS";
  if (fixed) {
    if (!fip.length() || !fgw.length()) return "fixed address needs the address and the gateway";
    uint32_t mk = fmask.length() ? ipInt(fm) : 0xFFFFFF00u;
    if ((ipInt(fi) & mk) != (ipInt(fg) & mk) || ipInt(fi) == ipInt(fg)) return "fixed address and gateway are not on the same network";
  }
  prefs.begin("ap", false);
  prefs.putUChar("mode", mode);
  prefs.putString("ssid", ssid);
  prefs.putString("pass", pass);
  prefs.putString("ip", ip);
  prefs.putString("host", host);
  prefs.putUChar("fix", fixed);
  prefs.putString("fip", fip);
  prefs.putString("fgw", fgw);
  prefs.putString("fmask", fmask);
  prefs.putString("fdns", fdns);
  prefs.end();
  if (wssid.length()) {
    prefs.begin("net", false);
    prefs.putString("ssid", wssid);
    prefs.putString("pass", wpass);
    prefs.end();
  }
  return "";
}
static void handleApGet() {
  prefs.begin("ap", true);
  String ssid = prefs.getString("ssid", ""), ip = prefs.getString("ip", ""), host = prefs.getString("host", "");
  bool hasPass = prefs.getString("pass", "").length() > 0;
  uint8_t mode = prefs.getUChar("mode", 0);
  uint8_t fixed = prefs.getUChar("fix", 0);
  String fip = prefs.getString("fip", ""), fgw = prefs.getString("fgw", ""), fmask = prefs.getString("fmask", ""), fdns = prefs.getString("fdns", "");
  prefs.end();
  bool joined = WiFi.status() == WL_CONNECTED;
  if (joined && !fip.length()) {  // not set yet: show what the router gave, so the editor can prefill a fixed address
    fip = WiFi.localIP().toString(); fgw = WiFi.gatewayIP().toString(); fmask = WiFi.subnetMask().toString(); fdns = WiFi.dnsIP().toString();
  }
  uint64_t em = ESP.getEfuseMac();
  char def[24];
  snprintf(def, sizeof def, "espLadder-%02X%02X", (int)((em >> 32) & 0xff), (int)((em >> 40) & 0xff));
  sendJson(200, String("{\"mode\":") + mode + ",\"ssid\":\"" + ssid + "\",\"ip\":\"" + ip + "\",\"host\":\"" + host + "\",\"hasPass\":" + (hasPass ? "true" : "false") + ",\"fixed\":" + (fixed ? "true" : "false") + ",\"fip\":\"" + fip + "\",\"fgw\":\"" + fgw +
                    "\",\"fmask\":\"" + fmask + "\",\"fdns\":\"" + fdns + "\",\"joined\":" + (joined ? "true" : "false") +
                    ",\"defaultSsid\":\"" + def + "\",\"activeIp\":\"" + ipString() + "\"}");
}
static void handleApPost() {
  String err = applyApText(server.arg("plain"));
  if (err.length()) { sendJson(400, "{\"ok\":false,\"err\":\"" + err + "\"}"); return; }
  sendJson(200, "{\"ok\":true,\"note\":\"restarting\"}");
  restartSoon(500);
}
static void handleRoot() {
  // With the editor on the board, the page the board serves IS the editor (same address, so no CORS and no PC).
  File ed = LittleFS.open(EDITOR_PATH, "r");
  if (ed && ed.size() > 0) {
    cors();
    server.sendHeader("Content-Encoding", "gzip");   // set here, not left to the web library: the file name has no .gz on purpose
    server.sendHeader("Cache-Control", "no-cache");
    server.streamFile(ed, "text/html");
    ed.close();
    return;
  }
  if (ed) ed.close();
  cors();
  server.send(200, "text/html",
              "<html><body style='font-family:sans-serif'><h3>espLadder runtime " FW_VERSION "</h3>"
              "<p>Board " BOARD_ID ". Open espLadder and set the device address to <b>" + ipString() + "</b>.</p><p><a href='/update'>Update the firmware</a></p></body></html>");
}
// Phones test a new WiFi network by asking a well known address (Android generate_204, Apple hotspot-detect, Windows ncsi).
// With the board's DNS answering every name, these land here. Answering them the way the real site would makes the phone
// treat the network as connected, so it stays on it (no jump to mobile data, no sign-in pop-up). Never redirect.
static void handleProbe204() { server.send(204, "text/plain", ""); }
static void handleProbeApple() { server.send(200, "text/html", "<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>"); }
static void handleProbeNcsi() { server.send(200, "text/plain", "Microsoft NCSI"); }
static void handleProbeConnect() { server.send(200, "text/plain", "Microsoft Connect Test"); }
static void handleNotFound() {
  cors();
  if (server.method() == HTTP_OPTIONS) server.send(204);
  else if (server.uri().startsWith("/api/")) server.send(404, "text/plain", "not found");  // the editor relies on 404 for endpoints an older firmware lacks
  else server.send(204, "text/plain", "");  // any other address a phone tries: no redirect, no pop-up
}
static void netTask(void*) {
  for (;;) {
    if (!netUp && !webOnly) { vTaskDelay(pdMS_TO_TICKS(100)); continue; }
    server.handleClient();
    if (dnsOn) dnsServer.processNextRequest();
    vTaskDelay(pdMS_TO_TICKS(2));
  }
}

// ---------- network ----------
// The board definition says which network the board has ("network": wifi, ethernet, both, or none). With none, the
// board is reached over USB only: no web server, no MQTT. Nothing is guessed from the chip.
static void nameFromMac() {
  uint64_t m = ESP.getEfuseMac();
  uint8_t mac[6]; for (int i = 0; i < 6; i++) mac[i] = (uint8_t)(m >> (8 * i));
  snprintf(devName, sizeof devName, "espLadder-%02x%02x%02x", mac[3], mac[4], mac[5]);
}
#if BOARD_NET_ETH
static void onEthEvent(arduino_event_id_t ev) {
  if (ev == ARDUINO_EVENT_ETH_GOT_IP) ethUp = true;
  else if (ev == ARDUINO_EVENT_ETH_DISCONNECTED || ev == ARDUINO_EVENT_ETH_STOP) ethUp = false;
}
static void startEthernet() {
  WiFi.onEvent(onEthEvent);
#if defined(ETH_W5500)
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  SPI.begin(ETH_SCK, ETH_MISO, ETH_MOSI);
  ETH.begin(ETH_PHY_W5500, 1, ETH_CS, ETH_INT, ETH_RST, SPI);
#else
  #error "A W5500 Ethernet board needs the Arduino ESP32 core 3: give the board definition a pio.platform from pioarduino"
#endif
#else  // LAN8720 on the ESP32's own Ethernet port
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ETH.begin(ETH_PHY_LAN8720, ETH_ADDR, ETH_MDC, ETH_MDIO, ETH_POWER, ETH_CLK);
#else
  ETH.begin(ETH_ADDR, ETH_POWER, ETH_MDC, ETH_MDIO, ETH_PHY_LAN8720, ETH_CLK);
#endif
#endif
  ETH.setHostname(hostName.c_str());
  uint32_t t = millis();
  while (!ethUp && millis() - t < 6000) delay(100);
}
#endif
static void startNetwork() {
  nameFromMac();
  // settings baked into a .bin by the editor apply once, the first time that image boots with different settings
  if (strlen(EMBED_AP) > 0) {
    uint32_t fp = 2166136261u;
    for (const char* c = EMBED_AP; *c; c++) { fp ^= (uint8_t)*c; fp *= 16777619u; }
    prefs.begin("ap", true);
    uint32_t last = prefs.getUInt("fp", 0);
    prefs.end();
    if (fp != last) {
      applyApText(String(EMBED_AP));
      prefs.begin("ap", false);
      prefs.putUInt("fp", fp);  // remembered even when invalid, so a bad one is not retried at every boot
      prefs.end();
    }
  }
  prefs.begin("net", true);
  String ssid = prefs.getString("ssid", ""), pass = prefs.getString("pass", "");
  prefs.end();
  prefs.begin("ap", true);
  apCfgMode = prefs.getUChar("mode", 0);
  String aSsid = prefs.getString("ssid", ""), aPass = prefs.getString("pass", ""), aIp = prefs.getString("ip", ""), aHost = prefs.getString("host", "");
  uint8_t aFix = prefs.getUChar("fix", 0);
  String aFip = prefs.getString("fip", ""), aFgw = prefs.getString("fgw", ""), aFmask = prefs.getString("fmask", ""), aFdns = prefs.getString("fdns", "");
  prefs.end();
  if (apCfgMode > 2) apCfgMode = 0;
  uint64_t em = ESP.getEfuseMac();
  hostName = aHost.length() ? aHost : String(devName);
  hostName.toLowerCase();
  char nm[24];
  snprintf(nm, sizeof nm, "espLadder-%02X%02X", (int)((em >> 32) & 0xff), (int)((em >> 40) & 0xff));
#if !BOARD_HAS_NET
  (void)ssid; (void)pass; (void)aIp; (void)aFix; (void)nm;
  // No network in the board definition: USB only. The network stack still starts, with no WiFi and no Ethernet, so 127.0.0.1
  // works and the web server can answer requests that come over USB. The board is on no network and offers nothing on one.
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  esp_netif_init();
#else
  tcpip_adapter_init();
#endif
  webOnly = true;
  return;
#else
#if BOARD_NET_ETH
  startEthernet();
#endif
#if BOARD_NET_WIFI
  bool wired = false;
#if BOARD_NET_ETH
  wired = ethUp;
#endif
  apName = aSsid.length() ? aSsid : String(nm);
  String apPass = aPass.length() ? aPass : String("ladder123");
  IPAddress apIp(192, 168, 4, 1);
  if (aIp.length()) parseIp(aIp, apIp);
  if (wired && !ssid.length() && apCfgMode == 0) WiFi.mode(WIFI_OFF);  // on the wire, and no WiFi to join
  else {
  WiFi.mode(apCfgMode == 1 ? WIFI_AP : (apCfgMode == 2 ? WIFI_AP_STA : WIFI_STA));
  WiFi.setHostname(hostName.c_str());
  bool tryJoin = apCfgMode != 1 && ssid.length();
  if (tryJoin && aFix) {  // fixed address on the router's network (validated when stored)
    IPAddress fi, fg, fm(255, 255, 255, 0), fd;
    if (parseIp(aFip, fi) && parseIp(aFgw, fg)) {
      if (aFmask.length()) parseMask(aFmask, fm);
      if (!(aFdns.length() && parseIp(aFdns, fd))) fd = fg;
      WiFi.config(fi, fg, fm, fd);
    }
  }
  if (tryJoin) {
    WiFi.begin(ssid.c_str(), pass.c_str());
    uint32_t t = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - t < 15000) delay(250);
  }
  bool joined = tryJoin && WiFi.status() == WL_CONNECTED;
  if (apCfgMode != 0 || !joined) {
    if (apCfgMode == 0) WiFi.mode(WIFI_AP);
    if (joined) {  // the own network must not share a subnet with the network this board joined
      IPAddress s = WiFi.localIP();
      if (s[0] == apIp[0] && s[1] == apIp[1] && s[2] == apIp[2]) apIp = IPAddress(apIp[0], apIp[1], (uint8_t)(s[2] + 1), apIp[3]);
    }
    WiFi.softAPConfig(apIp, apIp, IPAddress(255, 255, 255, 0));
    WiFi.softAP(apName.c_str(), apPass.c_str());
    WiFi.setSleep(false);  // modem power save makes pages slow on the board's own network
    dnsServer.setErrorReplyCode(DNSReplyCode::NoError);
    dnsOn = dnsServer.start(53, "*", apIp);
  }
  apMode = !joined && !wired;  // the board's address is its own network when it did not join one
  }
#endif
  netUp = true;
  MDNS.begin(hostName.c_str());
  MDNS.addService("http", "tcp", 80);
#endif
}

// ---------- status LED ----------
// Board definition "led": a plain LED is on while the program runs and blinks slowly while it is stopped; an RGB LED shows
// green running, amber stopped, red with forces on, dim blue with no program. Left alone when the program uses the pin.
#if defined(LED_PIN) || defined(STATUS_RGB_PIN)
static void statusLed() {
#ifdef LED_PIN
  const int pin = LED_PIN;
#else
  const int pin = STATUS_RGB_PIN;
#endif
  static uint32_t last = 0;
  static int lastKey = -1;
  if (millis() - last < 100) return;
  last = millis();
  if (progValid) for (int i = 0; i < prog.nOut; i++) if (prog.out[i].source == LVM_SRC_BOARD && prog.out[i].number == pin) { lastKey = -1; return; }
  if (progValid && aio_uses_pin(&prog, pin)) { lastKey = -1; return; }
  if (progValid && lvm_lib_uses_pin(pin)) { lastKey = -1; return; }   // a library holds the pin in a setting
  bool blink = (millis() / 500) & 1;
  int key = !progValid ? 0 : running ? ((forcesOn && nForces) ? 3 : 1) : (blink ? 2 : 4);
  if (key == lastKey) return;
  lastKey = key;
#ifdef LED_PIN
  pinMode(pin, OUTPUT);
  digitalWrite(pin, (key == 1 || key == 3 || key == 2) ? HIGH : LOW);
#else
  static const uint8_t rgb[5][3] = { { 0, 0, 8 }, { 0, 24, 0 }, { 24, 12, 0 }, { 24, 0, 0 }, { 0, 0, 0 } };
#ifdef STATUS_RGB_ORDER_RGB
  const int cr = 1, cg = 0;   // the board's light has red and green the other way round: swap the arguments
#else
  const int cr = 0, cg = 1;
#endif
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  rgbLedWrite(pin, rgb[key][cr], rgb[key][cg], rgb[key][2]);
#else
  neopixelWrite(pin, rgb[key][cr], rgb[key][cg], rgb[key][2]);
#endif
#endif
}
#else
static void statusLed() {}
#endif

void setup() {
  uhSetBuffers();
  Serial.begin(115200);
  uhTxCap = (size_t)Serial.availableForWrite();
  progLock = xSemaphoreCreateMutex();
  pinLock = xSemaphoreCreateRecursiveMutex();
  memset(&prog, 0, sizeof(prog));
  LittleFS.begin(true);
  loadStoredForces();  // forces survive a power cycle, so they are in place before the first scan
  loadStored();
  if (EMBED_LEN > 0) {  // a program exported from the editor: load it when it is new (or nothing is stored), then run it
    prefs.begin("run", true);
    uint32_t lastEmbed = prefs.getUInt("embcrc", 0);
    prefs.end();
    if (lastEmbed != EMBED_CRC || !progValid) {
      if (loadProgram(EMBED_PROG, EMBED_LEN, true) == 0) {
        mqtt_set_map(String(EMBED_MQTT));
        prefs.begin("run", false);
        prefs.putUInt("embcrc", EMBED_CRC);
        prefs.putBool("auto", true);
        prefs.end();
        setProgName(String(EMBED_NAME));
      }
    }
  }
  prefs.begin("run", true);
  bool autoRun = prefs.getBool("auto", false);
  progName = cleanName(prefs.getString("pname", ""));
  mqtt_set_name(progName.c_str());
  prefs.end();
  if (progValid && autoRun) running = true;

  startNetwork();
  mqtt_begin(dt);  // reads its settings; it only connects while there is a network (mqtt_loop below)
  server.on("/", HTTP_GET, handleRoot);
  server.on("/api/info", HTTP_GET, handleInfo);
  server.on("/api/state", HTTP_GET, handleState);
  server.on("/api/program", HTTP_POST, handlePostProgram);
  server.on("/api/program", HTTP_GET, handleGetProgram);
  server.on("/api/programbin", HTTP_POST, handleProgBinDone, handleProgBinUpload);
  server.on("/api/project", HTTP_POST, handleProjectDone, handleProjectUpload);
  server.on("/api/project", HTTP_GET, handleProjectGet);
  server.on("/api/editor", HTTP_POST, handleEditorDone, handleEditorUpload);
  server.on("/api/trend", HTTP_POST, handleTrendPost);
  server.on("/api/trend", HTTP_GET, handleTrendGet);
  server.on("/api/run", HTTP_POST, handleRun);
  server.on("/api/wifi", HTTP_POST, handleWifi);
  server.on("/api/mqtt", HTTP_GET, handleMqttGet);
  server.on("/api/mqtt", HTTP_POST, handleMqttPost);
  server.on("/api/mqttmap", HTTP_POST, handleMqttMap);
  server.on("/api/force", HTTP_GET, handleForceGet);
  server.on("/api/force", HTTP_POST, handleForcePost);
  server.on("/api/set", HTTP_POST, handleSet);
  server.on("/api/mqtttpl", HTTP_GET, handleMqttTplGet);
  server.on("/api/mqtttpl", HTTP_POST, handleMqttTplPost);
  server.on("/api/ota", HTTP_POST, handleOtaDone, handleOtaUpload);
  server.on("/api/otapass", HTTP_POST, handleOtaPass);
  server.on("/update", HTTP_GET, handleUpdatePage);
  server.on("/generate_204", HTTP_GET, handleProbe204);
  server.on("/gen_204", HTTP_GET, handleProbe204);
  server.on("/favicon.ico", HTTP_GET, handleProbe204);
  server.on("/hotspot-detect.html", HTTP_GET, handleProbeApple);
  server.on("/library/test/success.html", HTTP_GET, handleProbeApple);
  server.on("/ncsi.txt", HTTP_GET, handleProbeNcsi);
  server.on("/connecttest.txt", HTTP_GET, handleProbeConnect);
  server.on("/api/ap", HTTP_GET, handleApGet);
  server.on("/api/ap", HTTP_POST, handleApPost);
  server.on("/api/restart", HTTP_POST, handleRestart);
  server.onNotFound(handleNotFound);
  if (netUp || webOnly) server.begin();

  lvm_set_clock([]() -> uint32_t { return (uint32_t)micros(); });
  xTaskCreatePinnedToCore(ladderTask, "ladder", 8192, nullptr, 5, nullptr, 1);
  xTaskCreatePinnedToCore(netTask, "net", 8192, nullptr, 1, nullptr, 0);
  xTaskCreatePinnedToCore(pinTask, "pins", 4096, nullptr, 1, nullptr, 0);
  core0.init(100);
  esp_register_freertos_idle_hook_for_cpu(core0IdleHook, 0);  // feeds device tag source 13, core 0 load
  Serial.printf("IP %s, board %s\n", ipString().c_str(), BOARD_ID);
}

void loop() {
  if (netUp) mqtt_loop();
  serialPoll();
  uhStep();
  usbKick();
  statusLed();
  static uint32_t lastSlow = 0;
  if (millis() - lastSlow > 1000) { lastSlow = millis(); updateSlowDevTags(); }
  saveRetain();
  delay(spBuf || millis() - prLast < 3000 || uh.st != UH_IDLE ? 1 : 20);   // a program is arriving, or the project is being read, or a web request is going, over USB: poll the serial port quickly
}
