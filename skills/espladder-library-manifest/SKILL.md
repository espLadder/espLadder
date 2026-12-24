---
name: "espladder-library-manifest"
description: "Turn an Arduino/PlatformIO library, or an idea with no library yet, into an espLadder library manifest (and library files if needed) with clear ladder instructions."
---

# espLadder library manifest writer

Use this when someone using espLadder (the tag based ladder editor for ESP32) gives you an Arduino or PlatformIO library and wants to call it from ladder logic, or describes something that has no library yet (see "When there is no existing library" below). You read the library and write ONE JSON manifest. The espLadder app does not import or scan libraries for this flow. The user pastes your manifest into Add library > Add your own > "Paste a library definition..." (the app calls a manifest a "library definition"; use that name when you talk to the user), and the next Download builds it into the firmware. Never ask the user to change editor or firmware code.

## Inputs
A library name, a GitHub or PlatformIO registry URL, or pasted header/source/README. If you have web access, read the README, the main header, the .cpp and one example. If you cannot read the library, say so and ask for the header and README. Do not guess method behavior from names alone: read what each argument really does (for DHT, `readTemperature(bool S)` means S = Fahrenheit).

## Output
1. One fenced JSON block with the whole manifest (and nothing else inside it).
2. Then a short list: PlatformIO dependency name, which settings to set after adding (pin and so on), anything not exposed and why, anything unverified.
No em dashes in prose. Keep notes brief.

## Manifest format
```
{ "id": "dht", "name": "DHT temperature and humidity",
  "description": "Reads temperature and humidity from a DHT11 or DHT22 sensor on one pin.",   // one or two plain sentences
  "version": "1.0.0",                        // x.y.z, raise it on every change
  "changes": [ { "version": "1.0.0", "notes": "First version." } ],   // newest first, one entry per version
  "include": ["DHT.h"],                      // headers
  "deps": ["adafruit/DHT sensor library"],   // PlatformIO lib_deps names, exact registry name
  "preamble": "",                             // optional C++ at file level (helpers, defines)
  "files": {},                                // optional, a library you wrote yourself, see "When there is no existing library"
  "type": "DHT",                              // C++ class, required when "new" is used
  "settings": [ {"name":"pin","type":"pin","label":"Data pin"} ],  // per instance, int, bool or pin, set in the app, no rebuild
  "new": "new DHT(pin, model)",               // settings are in scope by name
  "init": "{obj}.begin();",                   // optional, runs once when a program loads
  "post": "",                                 // optional, runs after a scan in which any function of the instance ran
  "functions": [ { "id":"tc", "name":"DHT_TEMP_C", "label":"Result is the temperature in degrees C",
      "args": [], "ret": "float", "expr": "{obj}.readTemperature(false)" } ] }
```
`description`, `version` and `changes` are what the user sees in the Add library list and when a newer version is offered as an update. Always write all three. When you change a library the user already has, raise `version` (the last number for a fix, the middle one for new instructions or settings, the first one when an instruction or setting is removed or changes meaning), keep the old `changes` entries and add a new one at the top that says in plain words what changed and what the user has to do (for example "Added DHT_DEW_POINT. Fixed humidity reading 0 on a DHT11."). The app shows the notes, and a +/- list of instructions and settings added and removed, before the user updates.

Argument fields: `name` (valid C++ name, in scope in the code), `type` (int, float, bool, string), `default` (string, may be empty meaning the user must fill it), `label` (plain words shown in the popup, use this instead of cryptic names), `unit` (ms, %, Hz), `help` (one extra sentence), `choices` (`[{"v":"0","t":"Celsius"},{"v":"1","t":"Fahrenheit"}]`, at least two, `default` must be one of the v values).
Function: `id` (letters, digits, underscore, unique), `name` (the ladder instruction), `label`, `args`, `ret` (float, int, bool or null), and exactly one of `expr` (a C++ expression returning `ret`, requires `ret`) or `code` (statements).

Optional `off` (statements, same `{obj}` rules, no arguments in scope): what to do when the rung that called the function is no longer true. A function only runs while its rung is true, so anything that should not stay on after the rung goes false (an output level, a relay, a motor, a PWM duty) needs an `off`, for example `"off": "{obj}.set(0);"`. It runs once when the function stops being called, not on every scan, and not while another rung still calls the same function. Say so in the `label` ("... Output goes to 0 when the rung is false"). Leave it out for functions that only read something or do a one time action.

## C++ rules inside code and expr
- `{obj}` expands to a REFERENCE to the object: write `{obj}.method()`, never `{obj}->method()`. It only exists when `new` is set. For libraries with static or global-only APIs (no object), omit `new` and `type`, and call the global functions directly, put any globals in `preamble`.
- Settings are plain `int` variables in scope inside `new`. A `pin` setting is an `int` too: the GPIO number, or -1 when it is not set (Download stops in that case, so the code normally never sees -1). Arguments are in scope by name: float -> `float`, int -> `int32`, bool -> `bool`, string -> `const char*`.
- A function runs every scan while its rung is true, so do not block (no delay(), no long waits). If the library call is slow, tell the user, or cache the last good value in `preamble` or in a member and only refresh on a timer.
- Returns are numbers only (int, float, bool). Convert pointers, strings, enums and structs into numbers. If a read can fail, return a clear sentinel and say which one in the label (for example NaN becomes -1000, say so).
- No objects or pointers cross into ladder. Everything the user sees is a tag, a number or a choice.

## Naming and style (be consistent across every library)
- Instruction name: UPPER_CASE, `LIBRARY_THING`, 2 to 24 chars, letters, digits and underscore. One meaning per instruction. Do not make one instruction with a flag if two instructions read clearer (DHT_TEMP_C and DHT_TEMP_F, not READ_TEMP with an S flag). Reading instructions use a noun (DHT_HUMIDITY); acting instructions use a verb (SERVO_WRITE, PULSE_RESET).
- Label: one plain sentence a controls tech understands. Reads start with "Result is ..." and include units. Actions start with a verb ("Set ...", "Draw ..."). Say what a false rung or an error does if it matters.
- Arguments: give every argument a `label` in plain words, a `unit` when it has one, a sensible `default`, and `choices` for anything that is really a pick list (units, modes, on/off, enum values). Hide arguments the user should never touch by fixing them in the code.
- Heavy libraries cost flash. The board's app slot is limited (espLadder itself is about 900 KB, a 4 MB board on the default partition scheme has about 400 KB left). Say roughly what the library adds when it is more than a few KB (display libraries with fonts, TLS, JSON parsers).
- Prefer fewer, useful instructions over a copy of the whole API. Skip setup and low level calls that `init` or settings already cover. Group related reads. Typical sensor: 2 to 6 instructions.
- Settings: pins, addresses, counts, models, at most 8. Label each in plain words with the allowed values. `type` is `int`, `bool` or `pin`.
- Every GPIO the library drives or reads is a setting with `"type": "pin"`, never `int`. The app shows the same pin picker as for tags and checks the pin against the board (reserved, used twice). Give a pin no `default` unless the chip has a normal one (I2C SDA 21 and SCL 22 on the original ESP32); the app asks for it when the library is added. Name settings plainly (`pin`, `sda`, `scl`, `cs`); the app does not guess from names.
- id is lowercase and short, unique, and not `mqtt` (the firmware has that itself). espLadder has no built-in libraries: a screen, a sensor or a chip is always a library like this one. Analog in, analog out, pulse in and pulse out on a pin of the board are tag kinds, not libraries; do not make a library for them.

## Checks before you answer
Run through this list. If you can run node, validate by loading the app's `checkManifest` from `editor/js/libs.js` when the repo is available; otherwise check by hand:
- Valid JSON, no comments (the format block above uses comments only for explanation).
- id and name present, functions non empty, function ids and names unique, names match `^[A-Z][A-Z0-9_]{1,23}$`.
- Every function has a label and exactly one of expr or code; expr needs ret; ret is float, int, bool or null.
- `off`, when present, is non empty C++ code that does not use the function's arguments, and is only on one of the first 32 functions.
- Argument types are int, float, bool or string, names are valid C++ identifiers, choices defaults are real choices.
- `{obj}` only used with `new` and `type`, always with `.`, never `->`.
- Every identifier used in code exists in the library (check the header), and the header file name in `include` is correct.
- `deps` uses the exact PlatformIO registry name, or a git URL if it is not in the registry.
- With a `files` block: every path is `Folder/...`, every folder has its `library.json`, the extensions are allowed, nothing is a placeholder, and `deps` is empty.
- State plainly what you could not verify (not compiled, not tested on hardware). Never claim it was run on a board.

## When there is no existing library (write it from scratch)

Use this when the user describes what they want ("a debounced counter", "a moving average", "a simple PID", "a driver for chip X") and there is no Arduino library to read. You write the C++ yourself. Everything above still applies: same JSON, same naming and label rules, same checks. First pick a mode, and tell the user which one you picked and why.

Preamble mode: about 40 lines of C++ or fewer, no hardware driver (a filter, a counter, a scaler). The code goes in the manifest `preamble` and nothing else is needed. Leave `include` and `deps` empty unless you need core headers (Arduino.h, Wire.h, math.h).

Library mode: stateful code, anything longer than that, any chip driver, or anything the user may reuse outside espLadder. You write a real Arduino library, then a thin manifest that wraps its public methods exactly like the DHT example. The library files go INSIDE the manifest, in a `files` block, so the user still pastes one thing and copies nothing.

### The files block (library mode)
```
{ "id": "lvl", "name": "Tank level", "include": ["TankLevel.h"], "deps": [], "type": "TankLevel",
  "files": {
    "TankLevel/library.json": "{\n \"name\": \"TankLevel\",\n \"version\": \"0.1.0\",\n \"frameworks\": \"arduino\",\n \"platforms\": \"espressif32\"\n}\n",
    "TankLevel/src/TankLevel.h": "#pragma once\n#include <Arduino.h>\nclass TankLevel { ... };\n",
    "TankLevel/src/TankLevel.cpp": "#include \"TankLevel.h\"\n..."
  },
  "settings": [ ... ], "new": "new TankLevel(pin)", "init": "{obj}.begin();", "functions": [ ... ] }
```
espLadder writes these into the firmware project's `lib` folder. Never tell the user a path: that folder is in a different place on every machine (the installed app keeps the firmware project in the user's data folder on Windows, macOS and Linux), and the app shows the real one on the Libraries page with an Open folder button.

Rules the app enforces, so get them right or the paste is refused:
- Every path starts with the library folder name, then the file: `LibName/library.json`, `LibName/src/LibName.h`. Forward slashes only, at most 4 levels deep, 120 characters per path.
- Folder name: starts with a letter, then letters, digits and underscores (32 characters at most). CamelCase, unique, and not the name of a registry library (do not call it DHT or Adafruit_anything) or of one already in the user's firmware lib folder. Not `src`, `include` or `lib`.
- Every folder needs its own `LibName/library.json`: `{ "name": "LibName", "version": "0.1.0", "frameworks": "arduino", "platforms": "espressif32" }`
- Only `.h .hpp .hh .c .cc .cpp .json .md .txt`. At most 24 files, 4 folders, 128 KB per file and 512 KB in all.
- The contents are JSON strings, so newlines are `\n` and quotes are escaped. Write real, complete code, never a placeholder or an ellipsis: whatever you put there is what gets compiled.
- Manifest: `include` is `["LibName.h"]`, `deps` is `[]` (the library is local, it is not a registry package), `type` is the class, `new` builds it with the settings, `init` calls `{obj}.begin();`.

Also give the files as ordinary fenced code blocks after the manifest, one per file with its path on the line above, so the user can read them without digging through JSON. Say that the manifest is the copy that counts.

### What the user sees
Paste the manifest, and the app lists the files, says which folder it is writing them into and asks once. After that they are on disk and every build uses them. If a folder of that name is already there and espLadder did not create it, the app refuses and asks before overwriting, so pick a name that is unlikely to clash. Changing the library later means pasting the updated manifest: files that are no longer in it are removed, and a hand edit made in the folder is overwritten.

Git is still an option for someone who prefers it: push the folder to a GitHub repo (contents at the repo root, so library.json is at the top), put the repo URL in `deps` and leave `files` out. Offer it only if the user asks, the files block is simpler.

### Rules for code you write (both modes)
- The constructor only stores values. All hardware work (pinMode, Wire.begin, sensor setup) goes in a `begin()` method that `init` calls, because the object is created before the board is set up.
- Never block. A function runs every scan while its rung is true. No delay(), no loops that wait. Anything with timing (debounce, sensor conversion time, retry) is a small state machine: remember `millis()` of the last step, check elapsed time on each call, return the last good value in between.
- Methods the ladder calls take and return numbers only (float, int32 or bool). Convert states and errors to numbers and name the sentinel in the label.
- Keep it small and plain. No Serial.print in methods the ladder calls, no String or heap allocation in the scan path, no large tables. Prefer 2 to 6 instructions.
- For hardware drivers (I2C, SPI, custom protocols) never work from memory. Ask for the datasheet, register map or a working Arduino sketch, and say which values came from it. With none, say the driver is unverified.

### Say plainly
The C++ is not compiled until the user builds the firmware (build and upload), so a typo shows up as a build error there. Offer to fix it if they paste the error: you change the manifest and they paste it again, they never edit the files on disk. Never claim it was compiled or tested on a board. In the notes list the instructions, the settings to set, any limits (blocking avoided, sentinels used, rough flash cost), the library folder name the app will create, and anything unverified.

## Worked example (DHT)
The DHT function `readTemperature(bool S, bool force)` takes S = true for Fahrenheit. Expose it as two instructions (DHT_TEMP_C using `{obj}.readTemperature(false)`, DHT_TEMP_F using `{obj}.readTemperature(true)`) and DHT_HUMIDITY using `{obj}.readHumidity()`, ret float, setting `pin` and sensor model, `init` `{obj}.begin();`, include `DHT.h`, dep `adafruit/DHT sensor library`. Note that NaN means a failed read.

## After the manifest
Tell the user: Add library > Add your own > Paste a library definition... > OK, pick the pins and settings in the form that opens, then press Download, which offers to build the library into the firmware once. With a `files` block the app asks first and writes the files itself, nothing is copied by hand. After that the instructions appear in the Library menu and later downloads need no reflash.