// Board definitions (skill espladder-board-definition). Shared by the editor and the helper.
// There are no boards built into espLadder: every board, and everything it has, comes from its definition.
// Everything below "pins" and "reserved" is optional, and a board has a feature only when its definition lists it.
// Format (JSON):
// { "format": "espladder-board", "id": "my_board", "name": "My board (ESP32-S3)", "chip": "ESP32-S3",
//   "pins": [ { "pin": 4, "caps": "i", "name": "DI1", "warn": "opto input", "invert": true, "pull": "up" },
//             { "pin": 0, "caps": "io", "warn": "BOOT button" } ],      // caps: io, i (input only) or o (output only)
//   "reserved": [ { "pin": 6, "why": "Flash" } ],
//   "network": ["wifi"],                                  // wifi, ethernet, both, or [] / left out: no network (USB only)
//   "ethernet": { "chip": "w5500", "cs": 16, "sck": 15, "miso": 14, "mosi": 13, "int": 12, "rst": 39 }
//            or { "chip": "lan8720", "mdc": 23, "mdio": 18, "power": 12, "addr": 0, "clock": "gpio17_out" },
//   "led": 2  or  { "pin": 38, "type": "rgb" },           // a status LED: a plain pin, or one RGB LED (WS2812) on a data pin
//   "battery": { "pin": 1, "ratio": 4.9, "enable": 37, "enableLevel": 0 },   // battery voltage = pin millivolts x ratio
//   "i2c": { "sda": 42, "scl": 41 },                      // the bus the expanders are on
//   "expanders": [ { "chip": "tca9554", "address": 32, "pins": [ { "pin": 0, "caps": "o", "name": "RELAY1" } ] } ],
//   "pio": { "board": "esp32dev", "flags": ["-DARDUINO_USB_CDC_ON_BOOT=0"], "extra": ["board_build.partitions = default_8MB.csv"],
//            "platform": "espressif32@6.9.0" },
//   "requires": [ "some_lib", { "id": "some_lib", "version": "1.0.0", "settings": { "address": 32 },
//                  "pins": [ { "ch": 0, "number": 101, "name": "RELAY1", "invert": false, "pull": "up" } ] } ] }
//   "i2c" on its own fills in SDA and SCL of the libraries the board requires; "pins" numbers and names the pins a library supplies (ch counts from 0).
// Expander pins become ordinary input and output pins. They are numbered 64 + 16 x (expander number) + (pin on the expander),
// so the first expander's pin 0 is pin 64. The firmware reads and writes them every scan, like a GPIO pin.
// A requires entry is a library id, or { id, version (a minimum like "1.0.0"), settings (default values for the instance) }.

import { LIMITS } from './package.js';

export const CHIPS = ['ESP32', 'ESP32-S2', 'ESP32-S3', 'ESP32-C3', 'ESP32-C6', 'ESP32-H2', 'ESP32-P4'];
export const EXPANDER_CHIPS = { pcf8574: 8, pcf8575: 16, tca9554: 8, tca9555: 16, mcp23017: 16 };
export const EXP_PIN_BASE = 64;           // pin number of the first expander's pin 0
export const MAX_EXPANDERS = 4;
export const NETWORKS = ['wifi', 'ethernet'];
const ETH_CLOCKS = ['gpio0_in', 'gpio0_out', 'gpio16_out', 'gpio17_out'];
const isPin = (n) => Number.isInteger(n) && n >= 0 && n <= 54;
const SAFE_FLAG = /^-D[A-Za-z0-9_]+(=[A-Za-z0-9_.\-]+)?$/;
const REQ_ID = /^[a-z][a-z0-9_]{1,39}$/i;
const REQ_VERSION = /^\d+(\.\d+){0,2}$/;
const SAFE_EXTRA = /^(board_[a-z_.]+|upload_[a-z_]+|monitor_[a-z_]+) *= *[A-Za-z0-9_.,:\/\\\- ]{1,120}$/;
const SAFE_PLATFORM = /^(espressif32(@\d+\.\d+\.\d+)?|https:\/\/github\.com\/pioarduino\/platform-espressif32\/releases\/download\/[A-Za-z0-9_.\-]{1,40}\/platform-espressif32\.zip)$/;
const PIN_NAME = /^[A-Za-z][A-Za-z0-9_.\-]{0,15}$/;

// The pin number an expander pin gets, and back.
export const expPin = (k, j) => EXP_PIN_BASE + 16 * k + j;
export const isExpPin = (n) => Number.isInteger(n) && n >= EXP_PIN_BASE && n < EXP_PIN_BASE + 16 * MAX_EXPANDERS;
// How a pin is shown: its name from the board definition, else GPIO n (or X1.3 for an expander pin).
export function pinLabel(board, pin) {
  if (pin === null || pin === undefined || pin === '') return '';
  const n = +pin, p = board?.pins?.find((x) => x.pin === n);
  if (p?.name) return p.name;
  return isExpPin(n) ? `X${Math.floor((n - EXP_PIN_BASE) / 16) + 1}.${(n - EXP_PIN_BASE) % 16}` : `GPIO ${n}`;
}
export const boardNetworks = (b) => (b && Array.isArray(b.network) ? b.network : []);
export const hasWifi = (b) => boardNetworks(b).includes('wifi');
export const hasEthernet = (b) => boardNetworks(b).includes('ethernet');

// One pin entry of "pins" or of an expander's "pins". Returns the cleaned entry, or null after reporting the problem.
function cleanPin(p, where, e, { maxPin, pullOk }) {
  if (!p || typeof p !== 'object' || !Number.isInteger(p.pin) || p.pin < 0 || p.pin > maxPin) { e(`${where} needs a "pin" number from 0 to ${maxPin}`); return null; }
  const at = `${where.replace(/\[\d+\]$/, '')} pin ${p.pin}`;
  let bad = false;
  if (!['io', 'i', 'o'].includes(p.caps)) { e(`${at}: "caps" must be "io", "i" or "o"`); bad = true; }
  if (p.warn !== undefined && (typeof p.warn !== 'string' || p.warn.length > 80)) { e(`${at}: "warn" must be short text`); bad = true; }
  if (p.name !== undefined && (typeof p.name !== 'string' || !PIN_NAME.test(p.name))) { e(`${at}: "name" must be up to 16 letters, digits, _ . or - and start with a letter`); bad = true; }
  if (p.invert !== undefined && typeof p.invert !== 'boolean') { e(`${at}: "invert" must be true or false`); bad = true; }
  if (p.pull !== undefined && !(pullOk.includes(p.pull))) { e(`${at}: "pull" must be ${pullOk.map((x) => `"${x}"`).join(' or ')}${pullOk.length ? '' : ' left out (this chip has no pull resistors)'}`); bad = true; }
  if ((p.pull !== undefined) && p.caps === 'o') { e(`${at}: an output only pin has no "pull"`); bad = true; }
  if (bad) return null;
  return { pin: p.pin, caps: p.caps, ...(p.name ? { name: p.name } : {}), ...(p.warn ? { warn: p.warn } : {}), ...(p.invert ? { invert: true } : {}), ...(p.pull && p.pull !== 'none' ? { pull: p.pull } : {}) };
}

// Returns { errors: [text], board } (board is the cleaned definition when there are no errors).
// The cleaned board lists the expander pins in "pins" too (numbered from 64, marked "exp"), so the rest of the editor
// treats them like any other pin. Checking a cleaned board again drops those and builds them from "expanders" again.
export function checkBoard(def) {
  const errors = [];
  const e = (m) => errors.push(m);
  if (!def || typeof def !== 'object' || Array.isArray(def)) return { errors: ['Not a board definition (expected a JSON object)'] };
  if (def.format !== 'espladder-board') e('"format" must be "espladder-board"');
  if (typeof def.id !== 'string' || !/^[a-z0-9_]{3,40}$/.test(def.id)) e('"id" needs 3 to 40 lowercase letters, digits or underscores');
  if (typeof def.name !== 'string' || !def.name.trim() || def.name.length > 80) e('"name" is missing or too long');
  if (!CHIPS.includes(def.chip)) e(`"chip" must be one of ${CHIPS.join(', ')}`);

  // GPIO pins (expander pins of a cleaned board are dropped here and rebuilt from "expanders")
  const used = new Map();   // pin -> what uses it, for the overlap checks
  const pins = [];
  const gpioIn = Array.isArray(def.pins) ? def.pins.filter((p) => !(p && p.exp)) : null;
  const anyExp = Array.isArray(def.expanders) && def.expanders.length > 0;
  if (!gpioIn || (!gpioIn.length && !anyExp)) e('"pins" must list the usable GPIO pins');
  else gpioIn.forEach((p, i) => {
    const c = cleanPin(p, `pins[${i}]`, e, { maxPin: 54, pullOk: ['up', 'down', 'none'] });
    if (!c) return;
    if (used.has(c.pin)) return e(`pin ${c.pin} is listed twice`);
    used.set(c.pin, 'pins'); pins.push(c);
  });
  const reserved = [];
  if (!Array.isArray(def.reserved)) e('"reserved" must be a list (it can be empty)');
  else def.reserved.forEach((p, i) => {
    if (!p || !isPin(p.pin) || typeof p.why !== 'string' || !p.why.trim() || p.why.length > 80) return e(`reserved[${i}] needs "pin" and a short "why"`);
    if (used.get(p.pin) === 'pins') return e(`pin ${p.pin} is both usable and reserved`);
    reserved.push({ pin: p.pin, why: p.why });
  });
  const usable = new Set(pins.map((p) => p.pin));
  // A pin a feature drives itself must not also be offered for tags.
  const own = (pin, what) => {
    if (!isPin(pin)) { e(`${what} must be a GPIO number`); return false; }
    if (usable.has(pin)) { e(`${what} (GPIO ${pin}) is also in "pins": take it out of "pins" (or put it in "reserved")`); return false; }
    return true;
  };

  // network
  let network = [];
  if (def.network !== undefined) {
    if (!Array.isArray(def.network) || def.network.some((n) => !NETWORKS.includes(n)) || new Set(def.network).size !== def.network.length) e('"network" must be a list of "wifi" and/or "ethernet" (or an empty list for a board with no network)');
    else network = NETWORKS.filter((n) => def.network.includes(n));
  }
  if (network.includes('wifi') && ['ESP32-H2', 'ESP32-P4'].includes(def.chip)) e(`"network" lists wifi, but the ${def.chip} has no WiFi radio`);
  let ethernet;
  if (network.includes('ethernet')) {
    const x = def.ethernet;
    if (!x || typeof x !== 'object' || Array.isArray(x)) e('"network" lists ethernet, so "ethernet" must say which chip and pins');
    else if (x.chip === 'w5500') {
      ethernet = { chip: 'w5500' };
      for (const k of ['cs', 'sck', 'miso', 'mosi']) if (own(x[k], `"ethernet.${k}"`)) ethernet[k] = x[k];
      for (const k of ['int', 'rst']) if (x[k] !== undefined && own(x[k], `"ethernet.${k}"`)) ethernet[k] = x[k];
    } else if (x.chip === 'lan8720') {
      if (def.chip !== 'ESP32') e('"ethernet" lan8720 needs the ESP32 chip (the only one with a wired Ethernet port); use a w5500 on other chips');
      ethernet = { chip: 'lan8720' };
      for (const k of ['mdc', 'mdio']) if (own(x[k], `"ethernet.${k}"`)) ethernet[k] = x[k];
      if (x.power !== undefined && own(x.power, '"ethernet.power"')) ethernet.power = x.power;
      if (x.addr !== undefined && !(Number.isInteger(x.addr) && x.addr >= 0 && x.addr <= 31)) e('"ethernet.addr" must be 0 to 31'); else ethernet.addr = x.addr ?? 0;
      if (!ETH_CLOCKS.includes(x.clock)) e(`"ethernet.clock" must be one of ${ETH_CLOCKS.join(', ')}`); else ethernet.clock = x.clock;
    } else e('"ethernet.chip" must be "w5500" or "lan8720"');
  } else if (def.ethernet !== undefined && def.ethernet !== null) e('"ethernet" is set but "network" does not list ethernet');

  // status LED
  let led;
  if (def.led !== undefined && def.led !== null) {
    if (Number.isInteger(def.led)) {
      if (!isPin(def.led)) e('"led" must be a GPIO number');
      else if (!usable.has(def.led)) e(`"led" pin ${def.led} is not in "pins"`);
      else led = def.led;
    } else if (typeof def.led === 'object' && !Array.isArray(def.led) && (def.led.type === 'rgb' || def.led.type === 'plain')) {
      if (!isPin(def.led.pin)) e('"led.pin" must be a GPIO number');
      else if (def.led.type === 'plain') { if (!usable.has(def.led.pin)) e(`"led" pin ${def.led.pin} is not in "pins"`); else led = def.led.pin; }
      else led = { pin: def.led.pin, type: 'rgb' };
    } else e('"led" must be a GPIO number, or { "pin": n, "type": "rgb" } for an RGB LED, or left out');
  }

  // battery
  let battery;
  if (def.battery !== undefined && def.battery !== null) {
    const b = def.battery;
    if (typeof b !== 'object' || Array.isArray(b)) e('"battery" must be { pin, ratio } (enable and enableLevel optional)');
    else {
      battery = {};
      if (!isPin(b.pin)) e('"battery.pin" must be a GPIO number'); else battery.pin = b.pin;
      if (!(typeof b.ratio === 'number' && b.ratio >= 0.5 && b.ratio <= 50)) e('"battery.ratio" must be a number from 0.5 to 50 (battery volts = pin volts x ratio)'); else battery.ratio = b.ratio;
      if (b.enable !== undefined) { if (own(b.enable, '"battery.enable"')) battery.enable = b.enable; battery.enableLevel = b.enableLevel === 1 ? 1 : 0; if (b.enableLevel !== undefined && b.enableLevel !== 0 && b.enableLevel !== 1) e('"battery.enableLevel" must be 0 or 1'); }
    }
  }

  // I2C expanders
  let i2c, expanders;
  if (def.expanders !== undefined && def.expanders !== null && !(Array.isArray(def.expanders) && !def.expanders.length)) {
    if (!Array.isArray(def.expanders) || def.expanders.length > MAX_EXPANDERS) e(`"expanders" must be a list of at most ${MAX_EXPANDERS}`);
    else {
      const bus = def.i2c;
      if (!bus || typeof bus !== 'object' || !isPin(bus.sda) || !isPin(bus.scl)) e('"i2c" must give the "sda" and "scl" pins of the expander bus');
      else {
        if (usable.has(bus.sda) || usable.has(bus.scl)) e('the "i2c" pins are also in "pins": take them out of "pins"');
        i2c = { sda: bus.sda, scl: bus.scl };
      }
      expanders = [];
      const addrs = new Set();
      def.expanders.forEach((x, k) => {
        const at = `expanders[${k}]`;
        if (!x || typeof x !== 'object' || !(x.chip in EXPANDER_CHIPS)) return e(`${at}: "chip" must be one of ${Object.keys(EXPANDER_CHIPS).join(', ')}`);
        if (!(Number.isInteger(x.address) && x.address >= 8 && x.address <= 119)) return e(`${at}: "address" must be the I2C address as a number (for example 32 for 0x20)`);
        if (addrs.has(x.address)) return e(`${at}: two expanders use address ${x.address}`);
        addrs.add(x.address);
        const n = EXPANDER_CHIPS[x.chip];
        const xp = [];
        if (!Array.isArray(x.pins) || !x.pins.length) return e(`${at}: "pins" must list the pins of the expander that are used`);
        const seen = new Set();
        x.pins.forEach((p, i) => {
          const c = cleanPin(p, `${at}.pins[${i}]`, e, { maxPin: n - 1, pullOk: x.chip === 'mcp23017' ? ['up', 'none'] : [] });
          if (!c) return;
          if (seen.has(c.pin)) return e(`${at}: pin ${c.pin} is listed twice`);
          seen.add(c.pin); xp.push(c);
        });
        expanders.push({ chip: x.chip, address: x.address, pins: xp });
      });
    }
  } else if (def.i2c !== undefined && def.i2c !== null) {
    // The I2C wires of the board, on their own: they fill in SDA and SCL of the libraries the board asks for (requires).
    const bus = def.i2c;
    if (!bus || typeof bus !== 'object' || !isPin(bus.sda) || !isPin(bus.scl) || bus.sda === bus.scl) e('"i2c" must give the "sda" and "scl" pins');
    else if (usable.has(bus.sda) || usable.has(bus.scl)) e('the "i2c" pins are also in "pins": take them out of "pins"');
    else i2c = { sda: bus.sda, scl: bus.scl };
  }

  // build settings
  const pio = def.pio;
  if (!pio || typeof pio !== 'object') e('"pio" is missing (the PlatformIO board name and build flags)');
  else {
    if (typeof pio.board !== 'string' || !/^[A-Za-z0-9_.\-]{2,60}$/.test(pio.board)) e('"pio.board" must be a PlatformIO board name like esp32dev');
    if (pio.flags !== undefined && (!Array.isArray(pio.flags) || pio.flags.some((f) => typeof f !== 'string' || !SAFE_FLAG.test(f)))) e('"pio.flags" must be a list of -DNAME or -DNAME=value flags');
    if (pio.extra !== undefined && (!Array.isArray(pio.extra) || pio.extra.some((f) => typeof f !== 'string' || !SAFE_EXTRA.test(f)))) e('"pio.extra" lines must look like "board_build.partitions = default_8MB.csv" (board_*, upload_* or monitor_* keys only)');
    if (pio.platform !== undefined && (typeof pio.platform !== 'string' || !SAFE_PLATFORM.test(pio.platform))) e('"pio.platform" must be espressif32, espressif32@x.y.z, or a pioarduino platform-espressif32.zip release link');
  }

  const requires = checkRequires(def.requires, e);
  if (errors.length) return { errors };
  const expPins = (expanders || []).flatMap((x, k) => x.pins.map((p) => ({ ...p, pin: expPin(k, p.pin), exp: true })));
  const board = {
    format: 'espladder-board', // keeps the cleaned board valid when it is checked again (the build hook sends it to the helper)
    id: def.id, name: def.name.trim(), chip: def.chip,
    pioEnv: def.id,           // the PlatformIO env the helper writes for this board
    network,
    ...(ethernet ? { ethernet } : {}),
    ...(led !== undefined ? { led } : {}),
    ...(battery ? { battery } : {}),
    ...(i2c ? { i2c } : {}),
    ...(expanders && expanders.length ? { expanders } : {}),
    pins: [...pins, ...expPins],
    reserved,
    pio: { board: pio.board, flags: pio.flags || [], extra: pio.extra || [], ...(pio.platform ? { platform: pio.platform } : {}) },
    ...(requires && requires.length ? { requires } : {}),
  };
  return { errors: [], board };
}

// requires: optional, kept as a normalised list of { id, version?, settings? }
function checkRequires(list, e) {
  if (list === undefined) return undefined;
  if (!Array.isArray(list) || list.length > LIMITS.libs) { e(`"requires" must be a list of at most ${LIMITS.libs} library ids`); return undefined; }
  const requires = [];
  const ids = new Set();
  list.forEach((r, i) => {
    const o = typeof r === 'string' ? { id: r } : r;
    if (!o || typeof o !== 'object' || Array.isArray(o) || typeof o.id !== 'string' || !REQ_ID.test(o.id)) return e(`requires[${i}] needs a library "id" (letters, digits, underscore)`);
    if (ids.has(o.id)) return e(`requires lists "${o.id}" twice`);
    ids.add(o.id);
    const out = { id: o.id };
    if (o.pins !== undefined) {   // the numbers and names of the pins the library supplies on this board
      if (!Array.isArray(o.pins) || !o.pins.length || o.pins.length > 64) e(`requires "${o.id}": "pins" must be a list of pins like { "ch": 0, "number": 101, "name": "RELAY1" }`);
      else {
        out.pins = [];
        const chs = new Set();
        o.pins.forEach((p, k) => {
          const at = `requires "${o.id}" pins[${k}]`;
          if (!p || typeof p !== 'object' || !Number.isInteger(p.ch) || p.ch < 0 || p.ch > 63) return e(`${at}: "ch" is the pin's place on the library, 0 and up`);
          if (chs.has(p.ch)) return e(`${at}: ch ${p.ch} is listed twice`);
          chs.add(p.ch);
          if (!Number.isInteger(p.number) || p.number < 100 || p.number > 9999) return e(`${at}: "number" must be 100 to 9999`);
          if (p.name !== undefined && (typeof p.name !== 'string' || !PIN_NAME.test(p.name))) return e(`${at}: "name" must be up to 16 letters, digits, _ . or - and start with a letter`);
          if (p.invert !== undefined && typeof p.invert !== 'boolean') return e(`${at}: "invert" must be true or false`);
          if (p.pull !== undefined && !['up', 'down'].includes(p.pull)) return e(`${at}: "pull" must be "up" or "down", or left out`);
          out.pins.push({ ch: p.ch, number: p.number, ...(p.name ? { name: p.name } : {}), ...(p.invert ? { invert: true } : {}), ...(p.pull ? { pull: p.pull } : {}) });
        });
        const nums = out.pins.map((p) => p.number), names = out.pins.filter((p) => p.name).map((p) => p.name.toLowerCase());
        if (new Set(nums).size !== nums.length) e(`requires "${o.id}": two pins have the same number`);
        if (new Set(names).size !== names.length) e(`requires "${o.id}": two pins have the same name`);
      }
    }
    if (o.version !== undefined) {
      if (typeof o.version !== 'string' || !REQ_VERSION.test(o.version)) e(`requires "${o.id}": "version" must be a minimum like 1.0.0`);
      else out.version = o.version;
    }
    if (o.settings !== undefined) {
      const st = o.settings;
      if (!st || typeof st !== 'object' || Array.isArray(st) || Object.keys(st).length > 16) e(`requires "${o.id}": "settings" must be an object of numbers`);
      else {
        out.settings = {};
        for (const [k, v] of Object.entries(st)) {
          if (!/^[A-Za-z_]\w{0,31}$/.test(k) || !(typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))) e(`requires "${o.id}": setting "${k}" must be a number or true/false`);
          else out.settings[k] = typeof v === 'boolean' ? (v ? 1 : 0) : v;
        }
      }
    }
    requires.push(out);
  });
  return requires;
}

// The definition as the user would write it: the cleaned board without what checkBoard adds (expander pins in "pins", pioEnv).
// Used to fill the Edit board box.
export function boardSource(b) {
  const { pioEnv, ...rest } = b;
  const out = { ...rest, pins: (b.pins || []).filter((p) => !p.exp) };
  return out;
}

// firmware/include/board_custom.h for a definition
const ETH_CLOCK_DEF = { gpio0_in: 'ETH_CLOCK_GPIO0_IN', gpio0_out: 'ETH_CLOCK_GPIO0_OUT', gpio16_out: 'ETH_CLOCK_GPIO16_OUT', gpio17_out: 'ETH_CLOCK_GPIO17_OUT' };
const EXP_DEF = { pcf8574: 'EXP_PCF8574', pcf8575: 'EXP_PCF8575', tca9554: 'EXP_TCA9554', tca9555: 'EXP_TCA9555', mcp23017: 'EXP_MCP23017' };
export function boardHeader(b) {
  const L = [`// GENERATED by espLadder from the board definition "${b.name.replace(/[^\x20-\x7e]/g, '?')}". Do not edit, the next build overwrites it.`, '#pragma once'];
  const d = (k, v) => L.push(`#define ${k} ${v}`);
  d('BOARD_ID', JSON.stringify(b.id));
  d('BOARD_CHIP', JSON.stringify(b.chip));
  const net = boardNetworks(b);
  d('BOARD_NET_WIFI', net.includes('wifi') ? 1 : 0);
  d('BOARD_NET_ETH', net.includes('ethernet') ? 1 : 0);
  if (b.ethernet) {
    const x = b.ethernet;
    if (x.chip === 'w5500') { d('ETH_W5500', 1); d('ETH_CS', x.cs); d('ETH_SCK', x.sck); d('ETH_MISO', x.miso); d('ETH_MOSI', x.mosi); d('ETH_INT', x.int ?? -1); d('ETH_RST', x.rst ?? -1); }
    else { d('ETH_LAN8720', 1); d('ETH_MDC', x.mdc); d('ETH_MDIO', x.mdio); d('ETH_POWER', x.power ?? -1); d('ETH_ADDR', x.addr ?? 0); d('ETH_CLK', ETH_CLOCK_DEF[x.clock]); }
  }
  if (Number.isInteger(b.led)) d('LED_PIN', b.led);
  else if (b.led && b.led.type === 'rgb') d('STATUS_RGB_PIN', b.led.pin);
  if (b.battery) {
    d('BATTERY_PIN', b.battery.pin); d('BATTERY_RATIO', `${/[.e]/.test(String(b.battery.ratio)) ? b.battery.ratio : b.battery.ratio + '.0'}f`);
    if (b.battery.enable !== undefined) { d('BATTERY_EN_PIN', b.battery.enable); d('BATTERY_EN_LEVEL', b.battery.enableLevel ? 1 : 0); }
  }
  const xs = b.expanders || [];
  d('BOARD_EXP_COUNT', xs.length);
  if (xs.length) {
    d('BOARD_I2C_SDA', b.i2c.sda); d('BOARD_I2C_SCL', b.i2c.scl);
    // { chip, address, pins used as inputs (bit mask), pins used with a pull-up (bit mask) }; outputs are set by the program
    d('BOARD_EXPANDERS', `{ ${xs.map((x) => `{ ${EXP_DEF[x.chip]}, ${x.address} }`).join(', ')} }`);
  }
  return L.join('\n') + '\n';
}

// The platformio.ini section between BOARD-BEGIN and BOARD-END
export function boardIni(b) {
  return `[env:${b.pioEnv || b.id}]
${b.pio.platform ? `platform = ${b.pio.platform}\n` : ''}board = ${b.pio.board}
${b.pio.extra.map((x) => x + '\n').join('')}build_flags =
    \${env.build_flags}
${b.pio.flags.map((f) => `    ${f}\n`).join('')}`;
}
