---
name: "espladder-library-manifest"
description: "Turn an Arduino/PlatformIO library, or an idea with no library yet, into an espLadder library manifest (and library files if needed) with clear ladder instructions."
---

# espLadder library manifest writer

Use this when someone using espLadder (the tag based ladder editor for ESP32) wants hardware or code to be usable from ladder logic: an Arduino or PlatformIO library, a chip with no library, or an idea ("a moving average"). You write ONE JSON manifest. The user pastes it into Add library > Add your own > "Paste a library definition..." (the app calls it a "library definition"; use that name with the user) and the next Download builds it into the firmware. Never ask the user to change editor or firmware code. espLadder has no built-in libraries: every chip, screen or sensor is a library.

## Pick the kind first
- **Functions library**: ladder instructions that call code (a sensor read, a filter). Most Arduino libraries. Sections 1 to 3.
- **Pins library** (`"pins"`): a chip that adds pins (relay or input expander, ADC, DAC, PWM chip). The user numbers the pins (100 to 9999) and puts tags on them like on the board's own pins. No ladder instructions are needed. Section 4.
- Analog in, analog out, pulse in and pulse out on a GPIO of the board are tag kinds, not libraries.

## Inputs and output
Input: a library name, URL, or pasted header and README. Read the README, the main header and one example; if you cannot, say so and ask. Never guess what an argument does from its name.
Output: one fenced JSON block (nothing else inside), then a short list: PlatformIO dependency, settings to set, anything not exposed and why, anything unverified. No em dashes.

## 1. Manifest format
```
{ "id": "dht", "name": "DHT temperature and humidity",
  "description": "Reads temperature and humidity from a DHT11 or DHT22 sensor on one pin.",
  "version": "1.0.0",                        // x.y.z, raise it on every change
  "changes": [ { "version": "1.0.0", "notes": "First version." } ],   // newest first
  "include": ["DHT.h"], "deps": ["adafruit/DHT sensor library"],   // exact PlatformIO registry names
  "preamble": "",                             // optional file level C++
  "files": {},                                // optional, a library you wrote, see section 5
  "type": "DHT",                              // C++ class, required with "new"
  "settings": [ {"name":"pin","type":"pin","label":"Data pin"} ],  // per instance, set in the app, no rebuild
  "new": "new DHT(pin, model)",               // settings are in scope by name
  "init": "{obj}.begin();",                   // optional, once when a program loads
  "post": "",                                 // optional, after a scan in which a function of the instance ran
  "functions": [ { "id":"tc", "name":"DHT_TEMP_C", "label":"Result is the temperature in degrees C",
      "args": [], "ret": "float", "expr": "{obj}.readTemperature(false)" } ] }
```
`description`, `version`, `changes` are always written. When changing a library the user has, raise `version` (last number a fix, middle new instructions or settings, first one removed or changed meaning), keep old `changes` and add one on top saying what changed and what the user must do.
Argument: `name` (C++ name), `type` (int, float, bool, string), `default` (string; empty means the user must fill it), `label`, `unit`, `help`, `choices` (`[{"v":"0","t":"Celsius"},...]`, at least two, `default` one of them).
Function: `id` (unique), `name`, `label`, `args`, `ret` (float, int, bool, null), and exactly one of `expr` (returns `ret`) or `code` (statements). Optional `off` (statements, no arguments in scope): what to do when the rung is no longer true, run once. Needed for anything that must not stay on (output, relay, PWM). Say so in the label.

## 2. C++ rules in code and expr
- `{obj}` is a REFERENCE: `{obj}.method()`, never `->`. It exists only with `new`. A library with only static or global calls omits `new` and `type`.
- Settings are `int` variables in scope inside `new`; a `pin` is the GPIO number (-1 when unset; Download stops on that). Arguments: float is `float`, int is `int32`, bool `bool`, string `const char*`.
- A function runs every scan while its rung is true: never block (no delay()). For slow calls, cache the value and refresh on a timer.
- Returns are numbers only. Turn pointers, strings, enums into numbers; for a failed read return a sentinel and name it in the label.

## 3. Naming and style
- Instruction: UPPER_CASE `LIBRARY_THING`, 2 to 24 chars, one meaning each (DHT_TEMP_C and DHT_TEMP_F, not a flag). Reads are nouns, actions verbs.
- Label: one plain sentence for a controls tech. Reads start "Result is ..." with units; actions start with a verb.
- Every argument has a `label`, a `unit` if any, a sensible `default`, `choices` for pick lists. Fix hidden arguments in the code.
- 2 to 6 instructions, not the whole API. At most 8 settings. Every GPIO is a `"type": "pin"` setting (no `default` unless the chip has a normal one), never `int`.
- id: short lowercase, unique, not `mqtt`. Say roughly what the library adds to flash when over a few KB (the board's app slot has about 400 KB left on a 4 MB board).

## 4. Pins libraries
Add `pins` to the manifest. Example, the TCA9554 (8 pins on an I2C chip):
```
{ "id": "tca9554", "name": "TCA9554 digital I/O chip", "version": "1.0.0",
  "description": "8 digital pins on an I2C chip, each an input or an output.",
  "changes": [ { "version": "1.0.0", "notes": "First version." } ],
  "include": ["pinlib.h"], "deps": [],
  "preamble": "class Tca9554Pins : public PinLib { public: explicit Tca9554Pins(int addr) : addr_((uint8_t)addr) { n = 8; } bool setup(PinBus& bus) override {...} bool readInputs(PinBus& bus) override {...} bool writeOutputs(PinBus& bus) override {...} bool enable(PinBus& bus) override {...} private: uint8_t addr_; };",
  "type": "Tca9554Pins", "new": "new Tca9554Pins(addr)",
  "settings": [ {"name":"sda","type":"pin","role":"sda","label":"SDA pin"}, {"name":"scl","type":"pin","role":"scl","label":"SCL pin"},
                {"name":"addr","type":"int","role":"address","label":"Address","default":32} ],
  "pins": [ { "count": 8, "kinds": ["input","output"] } ] }
```
The method bodies are cut short in the example; write each in full (a few lines of register writes and reads).
- `pins`: up to 4 groups `{ "count", "kinds", "pull", "ranges", "sharedFreq" }`, 64 channels in all, numbered from 0 across the groups. `kinds`: `input`, `output`, `analogIn`, `analogOut`, `pulseIn`, `pulseOut`. `pull`: `["up","down"]` if the chip has them. A pins library needs no `functions`.
- `role` on a setting tells espLadder where the library is wired: `sda`, `scl`, `address` (type int), `sck`, `miso`, `mosi`, `cs`, `freq`. It checks wires (two chips may share SDA and SCL, nothing else) and fills them from the board's `i2c`. A role is not a function argument.
- `ranges` (analog groups, 1 to 3): `[ { "unit": "V", "min": 0, "max": 10 }, { "unit": "mA", "min": 4, "max": 20 } ]`. The tag picks one in Tag properties (the first is the default); the order is the number the C++ sees in `range[ch]`. A range is a program setting: changing it needs a Download, not a firmware build. An analog value is the unit x 1000 as an int (12.5 mA is 12500, -4.56 mV is -4560) and is held to its range. An analog out goes to 0 at stop, or to the range's lowest value when 0 is outside it.
- `sharedFreq: true` (on a `pulseOut` group): the chip has one PWM frequency for all pins. Add a setting with `"role": "freq"` and pass it to the constructor; `.FREQ` of the tags is then read only. A pulse out value is the duty 0 to 100.
- `scan`: `"background"` for a slow chip (an ADC conversion takes milliseconds): a task on core 0 reads and writes it and the scan uses the latest values. Leave it out for chips that answer in under a millisecond or so.
- The class derives from `PinLib` (include `pinlib.h`), sets `n` (channels) in the constructor and overrides what the chip needs. It never starts Wire or SPI: espLadder gives each call a `PinBus& bus` (`bus.write(addr, buf, n)`, `bus.read(addr, reg, buf, n)`, both return true when the chip answered).
  - `setup`: everything except turning outputs on (polarity, modes). `readInputs`: fill `val[ch]` for channels with `kind[ch] == PIN_DIN / PIN_AIN / PIN_PIN`. `writeOutputs`: send `val[ch]` of `PIN_DOUT / PIN_AOUT / PIN_POUT` channels (inversion and range are already applied; `freq[ch]` is the asked frequency). `enable`: make output channels outputs.
  - Power-up order is done for you: `setup`, then `writeOutputs` (everything off), then `enable`. Do not call them yourself. A chip whose output register powers up high must be written off before its direction is set.
  - `range[ch]` is the tag's range number, `pull[ch]` 0 none, 1 up, 2 down.
- Numbers (100 to 9999) and names are not in the manifest. The user gives them when adding the library, or a board gives them in `requires`. Pins that tags use are checked for kind and range.
- Never work from memory for a chip: use the data sheet's register map and say which values came from it, or say the driver is unverified.

## 5. When there is no existing library
Say which mode you picked and why. **Preamble mode** (about 40 lines, no hardware driver): the code goes in `preamble`, leave `include` and `deps` empty unless you need core headers. **Library mode** (stateful, longer, any chip driver, reuse): you write a real Arduino library and a thin manifest wrapping it. The files go INSIDE the manifest in a `files` block:
```
"include": ["TankLevel.h"], "deps": [], "type": "TankLevel",
"files": { "TankLevel/library.json": "{\n \"name\": \"TankLevel\",\n \"version\": \"0.1.0\",\n \"frameworks\": \"arduino\",\n \"platforms\": \"espressif32\"\n}\n",
           "TankLevel/src/TankLevel.h": "#pragma once\n...", "TankLevel/src/TankLevel.cpp": "#include \"TankLevel.h\"\n..." }
```
- Every path starts with the folder: `LibName/library.json`, `LibName/src/LibName.h`. Forward slashes, 4 levels at most, 120 characters. The folder name is CamelCase, starts with a letter, letters, digits, underscore (32), not a registry library name (not DHT or Adafruit_x), not `src`, `include`, `lib`.
- Every folder has its own `library.json` as above. Only `.h .hpp .hh .c .cc .cpp .json .md .txt`; at most 24 files, 4 folders, 128 KB a file, 512 KB in all. `deps` is `[]`.
- Contents are JSON strings (`\n`, escaped quotes). Real, complete code, never a placeholder. Also give each file as an ordinary code block after the manifest and say the manifest is the copy that counts.
- Never tell the user a path: the app shows the real folder on the Libraries page. A folder espLadder did not create is not overwritten without asking.
- Code you write: the constructor only stores values; hardware work goes in `begin()` which `init` calls. Never block; timing is a small state machine on `millis()`. Numbers only across the ladder boundary. No Serial.print, String or heap in the scan path.

## Checks before you answer
If the repo is available, load `checkManifest` from `editor/js/libs.js`. Otherwise by hand:
- Valid JSON without comments. id, name present; a functions library has functions, a pins library has `pins`. Function ids and names unique, names match `^[A-Z][A-Z0-9_]{1,23}$`, each has a label and one of expr or code (expr needs ret).
- `off` is non empty, uses no arguments, and is on one of the first 32 functions.
- `{obj}` only with `new` and `type`, with `.`. Every identifier exists in the header, `include` is right, `deps` is the exact registry name.
- A pins library: every group has `count` and `kinds`; analog groups have `ranges`; `sharedFreq` has a `freq` role setting; roles are on `pin` settings (`address` and `freq` on `int`).
- With `files`: paths, `library.json`, extensions as in section 5.
- Say plainly what you could not verify (not compiled, not tried on hardware). Never claim it ran on a board. A typo shows as a build error at Download; offer to fix it if they paste the error.

## After the manifest
Tell the user: Add library > Add your own > Paste a library definition... > OK, set the pins and settings in the form that opens, then Download, which builds the library into the firmware once (later downloads need no reflash). For a pins library they also number the pins there, or a board definition does it.
