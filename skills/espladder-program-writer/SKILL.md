---
name: "espladder-program-writer"
description: "Write an espLadder ladder logic program (a complete project JSON the user opens in the editor) from a plain-language description of what a machine or process should do."
---

# espLadder program writer

Use this when the user describes what a machine, process or gadget should do and wants an espLadder program for an ESP32. You output ONE complete project JSON. The user saves it as `name.ladder.json` and opens it with File > Open. You never output bytecode, C++ or bit addresses.

## Before writing, find out (ask only what is missing, one short message)

1. Board. espLadder has no boards built in: ask for the board definition the user added (the JSON from Controller Properties > Board > Edit board, or the one the espladder-board-definition skill wrote) and use its `id` as `board`. Without one, write the program with every `pin` set to `null` and say the user assigns pins after adding their board. Never guess a pin for a board you do not know.
2. Which GPIO each physical input and output is wired to, and whether a switch is wired to ground (use pull `up` and `invert` true so pressed = on) or to 3.3 V (pull `down`, invert false). If the user has not wired anything yet, propose pins from the safe lists below and say so.
3. Anything with numbers the user must confirm: times, counts, setpoints, scale ranges.

Analog inputs and outputs and pulse counting or pulse output are tag kinds (below), not libraries. espLadder has no libraries of its own: for a device that needs one (a screen, a sensor), ask the user to paste its library definition (made with the espladder-library-manifest skill) and copy it into `manifests`. Never invent a library definition or a function.

## Output format

Reply with a short plan (inputs, outputs, what each program does, any assumption) and then one JSON code block. Nothing else inside the block. No comments in the JSON. No em dashes anywhere in comments or descriptions, use commas or short sentences.

```
{
  "format": "esp32-ladder", "version": 3, "name": "<project name>",
  "board": "<board id>", "scanMs": 10, "deviceHost": "espladder.local",
  "tags": [ ... ],
  "programs": [ ... ],
  "active": 0,
  "libs": [ ],
  "manifests": { }
}
```

`scanMs` is the scan period in ms (1 to 1000, default 10). Keep the default unless the user needs faster.

### Tags

Everything is a named tag. Never write addresses like I:0/0 or B3:0/0.

`{ "name", "type", "kind", "pin", "pull", "invert", "desc" }` plus `preset`, `init` or `acc` where noted.

- `name`: letters, digits, underscore, starts with a letter or underscore, 32 characters max, unique. Use readable names (`StartBtn`, `PumpRun`, `TankLevel`).
- `type`: `BOOL`, `INT` (32 bit whole number), `REAL` (decimal), `TIMER`, `COUNTER`.
- `kind`: BOOL tags are `input`, `output` or `memory`. INT tags are `memory`, or one of the pin kinds below. REAL, TIMER and COUNTER are `memory`.
- `pin`: a GPIO number for a BOOL input or output or an INT pin kind, otherwise `null`. A BOOL input or output with `null` pin is a virtual tag with no hardware (allowed). Memory tags must have `null`.
- INT pin kinds, each on a GPIO of the board itself (never an expander pin, 64 and up):
  - `analogIn`: the pin's voltage in millivolts (0 to about 3300), read every scan. Read only. Scale it with SCL (for example 0 to 3300 into 0 to 100 psi). On the original ESP32 use pins 32 to 39 (the others do not read while WiFi is on).
  - `analogOut`: sets a voltage in millivolts, 0 to 3300. On the original ESP32, pins 25 and 26 give a real voltage; any other pin gives PWM with the same average. `init` is the start value.
  - `pulseIn`: counts pulses. `Name.FREQ` (REAL, Hz) and `Name.WIDTH` (INT, microseconds of the last pulse) are read only. Writing the tag sets the count: `MOV 0` into it resets it. Optional `edge` (`rising` default, `falling`, `both`) and `filterUs` (ignore edges closer than this, 0 default). `pull` and `invert` work as for an input.
  - `pulseOut`: the tag is the duty cycle, 0 to 100. `Name.FREQ` is the frequency in Hz, readable and writable; `freq` sets the start frequency (1000 default). `invert` works as for an output.
- `pull`: `up`, `down` or `none` (outputs and memory: `none`). `invert`: true makes the physical level the opposite of the tag.
- `desc`: one short plain sentence. Always fill it.
- TIMER: `preset` in milliseconds. COUNTER: `preset` is the count. INT and REAL: `init` is the start value (omit for 0). TIMER and COUNTER may add `acc` for a start accumulator (rare).
- Members: TIMER has `PRE ACC EN TT DN`, COUNTER has `PRE ACC CU CD DN OV UN`, a `pulseIn` tag `FREQ WIDTH`, a `pulseOut` tag `FREQ`. Write them as `Name.MEMBER`. `.EN .TT .DN .CU .CD .OV .UN` are bits (usable in contacts). `.PRE` and `.ACC` are numbers (usable in compare and math).
- Data table limit: 1024 slots. BOOL, INT and REAL use 1, TIMER 5, COUNTER 7, a `pulseIn` tag 3, a `pulseOut` tag 2. At most 128 analog and pulse tags, 256 digital inputs and 256 digital outputs with a pin.
- Device tags (`kind: "device"`, `src` 0 to 12) report board facts such as scan time, WiFi signal or uptime. Only add them if the user asks for such a value. Source ids: 0 scan us, 1 scan max us, 2 scan avg us, 3 overrun (BOOL), 4 overrun count, 5 free heap, 6 lowest heap, 7 uptime s, 8 WiFi dBm, 9 WiFi connected (BOOL), 10 restart reason, 11 chip temp C (REAL), 12 battery V (REAL, only boards whose definition has `battery`). The tag type must match the source type. They are read only.

### Pin rules (the editor refuses a project that breaks them)

- Each GPIO is used by one tag only.
- Pin must be in the board definition's `pins` and not in `reserved`. A pin with `caps` `i` is input only, `o` output only. Pins numbered 64 and up are on I2C expanders (listed under `expanders` in the definition: pin = 64 + 16 x expander index + pin on the chip) and work like any other pin for BOOL inputs and outputs, but not for the analog and pulse kinds. When a board pin has `invert` or `pull`, give the tag the same `invert` and `pull`. On the original ESP32, GPIO 34 to 39 have no internal pull (use pull `none`), and avoid strapping pins 0, 2, 12, 15 for inputs held at the wrong level at boot.
- Outputs cannot use input only pins.

### Programs

`{ "name", "mode", "intervalMs", "rungs": [ { "comment", "elements": [ ... ] } ] }`

- `name`: same rules as a tag name, unique.
- `mode`: `scan` (every scan), `timer` (every `intervalMs`, must be at least `scanMs`), `start` (once at power up, good for setting initial values), `call` (only runs when another program uses JSR), `off`.
- `intervalMs`: always present, 100 unless mode is `timer`.
- Start with one program called `Main` in `scan` mode. Split into more programs when the logic has clear parts (alarms, sequence, scaling). One program per job reads better than one huge program.
- Every rung gets a `comment` saying what it does in plain words.

### Elements (left to right in a rung)

Conditions first, then the output(s) at the right end.

| Instruction | Fields | Meaning |
|---|---|---|
| `XIC` | `tag` | true when the BOOL tag or bit is on |
| `XIO` | `tag` | true when it is off |
| `EQU NEQ GRT LES GEQ LEQ` | `a`, `b` | compare, `a` and `b` are a tag, `Tag.MEMBER` or a number |
| `OTE` | `tag` | output follows the rung |
| `OTL` / `OTU` | `tag` | latch on / unlatch (use a latch only when a seal-in rung is awkward) |
| `TON` | `tag` | on delay: runs while the rung is true, `.DN` after `preset` ms |
| `TOF` | `tag` | off delay: `.DN` stays on for `preset` ms after the rung goes false |
| `RTO` | `tag` | retentive timer, keeps its time when the rung goes false, clear with `RES` |
| `CTU` / `CTD` | `tag` | count up or down on each false to true change of the rung |
| `RES` | `tag` | reset a timer or counter |
| `ONS` | `tag` | one scan pulse on a rung's false to true change. The tag must be a BOOL memory tag used only here |
| `ADD SUB MUL DIV` | `a`, `b`, `dest` | math, divide by zero gives 0. `dest` must be a tag |
| `SCL` | `a`, `inLo`, `inHi`, `outLo`, `outHi`, `dest` | scale: maps `a` from [inLo, inHi] to [outLo, outHi], result in `dest`. All operands may be tags or numbers. Uses float math. When inLo == inHi the result is outLo. |
| `MOV` | `a`, `dest` | copy a number or tag into `dest` |
| `CLR` | `dest` | set `dest` to 0 |
| `JSR` | `prog` | run another program (mode `call`) when the rung is true |
| `RET` | none | end the current program early |
| `LIB` | `lib`, `fn`, `args`, `ret` | library function, see below |
| `BR` | `legs` | branch (parallel paths) |

Rules:
- Contacts (`XIC`, `XIO`) go only on BOOL tags or bit members (`Timer.DN`). To test a number, use a compare.
- Outputs, timers, counters, math, SCL, MOV, CLR, RES, JSR, RET and LIB go at the right end of the rung. Several of them may sit in a row at the end (each runs when the rung is true).
- Never write to an input tag or a device tag. Never write a number into a BOOL.
- A timer or counter tag name is not a number. Use `Name.ACC`, `Name.PRE`, `Name.DN`.
- Unknown `dest` names are created as INT tags by the editor, but you must still declare every tag you use in `tags`.
- JSR cannot call itself or loop back through another program. Depth at most 8.
- Branch: `{ "t": "BR", "legs": [ [elements of leg 1], [elements of leg 2] ] }`. Legs are parallel. Use a branch for OR. Put the whole branch where the OR belongs in the rung. Put two or more legs in one `BR` instead of nesting a `BR` as the only content of a leg. Nesting more than 8 levels is refused.

### Library functions (`LIB`)

First add an instance to the top level `libs`: `{ "name": "<instance name>", "id": "<library id>", "settings": { ... } }`. In the element, `lib` is the instance name, `fn` is the function id (lower case, shown below), `args` is an array of strings in order (numbers, tag names, or text in double quotes for strings), `ret` is the result tag name or `""`. Max 8 instances. Download of a program that uses libraries needs a one time firmware build, the editor offers it.

Only use libraries whose definition the user gave you. Their functions, arguments and settings are in that definition; copy the definition into `manifests` under its id. A setting of type `pin` is a GPIO number: give it the pin the user wired, following the pin rules (not used by a tag, not reserved, not an expander pin); leave it `null` only when the user has not said, and tell them Download stops until it is set.

A rung with no conditions, only outputs, is always true and runs every scan. Use that for scaling and similar work that should always run.

## Checklist before you answer

Go through this and fix anything that fails.

1. Every tag used in a rung is declared once in `tags`, names valid and unique.
2. Pins: in the board list, not reserved, not used twice, outputs not on input only pins, memory tags have `pin: null`.
3. Pull and invert match how the user wired the switch (switch to ground: `up` and invert true).
4. Contacts only on BOOL or bit members. Compares and math only on INT, REAL, numbers or `.ACC .PRE`.
5. Nothing writes to an input, device tag or constant.
6. Timers and counters each have a `preset`. Every counter has a rung with `RES` somewhere unless it should count forever. Each `ONS` has its own BOOL memory tag.
7. Outputs sit at the right end of the rung. Every OTE tag is driven in only one rung (two OTE on the same tag fight, the last one wins). Use OTL/OTU or one rung with a branch instead.
8. Every `JSR` names an existing program in mode `call`, no loops.
9. Every `LIB` uses a built in function id (or one in a pasted manifest), the right number of args, and an instance declared in `libs`.
10. Every rung has a comment, every tag a `desc`.
11. The JSON is valid: double quotes, no trailing commas, no comments.

After the JSON, tell the user in two or three plain sentences: how to open it (File > Open), what the pins are (a short list of tag to GPIO), and what to check on the machine first (for example the polarity of a sensor). Offer to change times, counts or pins.

## Worked examples

Each of these compiles in espLadder on an ESP32 DevKit board definition with id `esp32_devkit_v1`. Use the id and pins of the user's own board.

### 1. Start and stop with a seal-in (motor)

Start button on GPIO 4 and stop button on GPIO 5, both to ground. Motor contactor on GPIO 2.

```
{"format":"esp32-ladder","version":3,"name":"Motor start stop","board":"esp32_devkit_v1","scanMs":10,"deviceHost":"espladder.local","active":0,"libs":[],"manifests":{},
 "tags":[
  {"name":"Start","type":"BOOL","kind":"input","pin":4,"pull":"up","invert":true,"desc":"Start button to ground"},
  {"name":"Stop","type":"BOOL","kind":"input","pin":5,"pull":"up","invert":true,"desc":"Stop button to ground"},
  {"name":"Motor","type":"BOOL","kind":"output","pin":2,"pull":"none","invert":false,"desc":"Motor contactor"}],
 "programs":[{"name":"Main","mode":"scan","intervalMs":100,"rungs":[
  {"comment":"Seal-in start and stop","elements":[
   {"t":"BR","legs":[[{"t":"XIC","tag":"Start"}],[{"t":"XIC","tag":"Motor"}]]},
   {"t":"XIO","tag":"Stop"},{"t":"OTE","tag":"Motor"}]}]}]}
```

Tell the user that a stop button wired normally closed is the safer wiring, and offer to change the rung for it.

### 2. Blinking lamp with two timers

Enable switch on GPIO 4, lamp on GPIO 2, half a second on and half a second off.

```
{"format":"esp32-ladder","version":3,"name":"Blinker","board":"esp32_devkit_v1","scanMs":10,"deviceHost":"espladder.local","active":0,"libs":[],"manifests":{},
 "tags":[
  {"name":"Enable","type":"BOOL","kind":"input","pin":4,"pull":"up","invert":true,"desc":"Blink switch to ground"},
  {"name":"Lamp","type":"BOOL","kind":"output","pin":2,"pull":"none","invert":false,"desc":"Blinking lamp"},
  {"name":"OffTmr","type":"TIMER","kind":"memory","pin":null,"pull":"none","invert":false,"desc":"Lamp off time","preset":500},
  {"name":"OnTmr","type":"TIMER","kind":"memory","pin":null,"pull":"none","invert":false,"desc":"Lamp on time","preset":500}],
 "programs":[{"name":"Main","mode":"scan","intervalMs":100,"rungs":[
  {"comment":"Off time runs while enabled and the lamp is off","elements":[{"t":"XIC","tag":"Enable"},{"t":"XIO","tag":"Lamp"},{"t":"TON","tag":"OffTmr"}]},
  {"comment":"On time runs while the lamp is on","elements":[{"t":"XIC","tag":"Lamp"},{"t":"TON","tag":"OnTmr"}]},
  {"comment":"Lamp turns on after the off time and off after the on time","elements":[
   {"t":"BR","legs":[[{"t":"XIC","tag":"OffTmr.DN"}],[{"t":"XIC","tag":"Lamp"}]]},
   {"t":"XIO","tag":"OnTmr.DN"},{"t":"XIC","tag":"Enable"},{"t":"OTE","tag":"Lamp"}]}]}]}
```

### 3. Batch counter with a called program

Part sensor on GPIO 4, reset button on GPIO 5, full lamp on GPIO 2. Twelve parts make a batch. Pressing reset adds the batch to a running total and clears the count.

```
{"format":"esp32-ladder","version":3,"name":"Batch counter","board":"esp32_devkit_v1","scanMs":10,"deviceHost":"espladder.local","active":0,"libs":[],"manifests":{},
 "tags":[
  {"name":"Sensor","type":"BOOL","kind":"input","pin":4,"pull":"up","invert":true,"desc":"Part sensor"},
  {"name":"ResetBtn","type":"BOOL","kind":"input","pin":5,"pull":"up","invert":true,"desc":"Reset button to ground"},
  {"name":"Full","type":"BOOL","kind":"output","pin":2,"pull":"none","invert":false,"desc":"Batch full lamp"},
  {"name":"Parts","type":"COUNTER","kind":"memory","pin":null,"pull":"none","invert":false,"desc":"Parts in this batch","preset":12},
  {"name":"Total","type":"INT","kind":"memory","pin":null,"pull":"none","invert":false,"desc":"Parts counted since power up","init":0},
  {"name":"Pulse","type":"BOOL","kind":"memory","pin":null,"pull":"none","invert":false,"desc":"One scan pulse for the reset button"}],
 "programs":[
  {"name":"Main","mode":"scan","intervalMs":100,"rungs":[
   {"comment":"Count each part","elements":[{"t":"XIC","tag":"Sensor"},{"t":"CTU","tag":"Parts"}]},
   {"comment":"Lamp when the batch is full","elements":[{"t":"XIC","tag":"Parts.DN"},{"t":"OTE","tag":"Full"}]},
   {"comment":"Once per button press, add the batch to the total","elements":[{"t":"XIC","tag":"ResetBtn"},{"t":"ONS","tag":"Pulse"},{"t":"JSR","prog":"Tally"}]},
   {"comment":"Reset clears the batch","elements":[{"t":"XIC","tag":"ResetBtn"},{"t":"RES","tag":"Parts"}]}]},
  {"name":"Tally","mode":"call","intervalMs":100,"rungs":[
   {"comment":"Add the finished batch to the running total","elements":[{"t":"ADD","a":"Total","b":"Parts.ACC","dest":"Total"}]}]}]}
```

### 4. Analog level with a library

Level sensor on GPIO 34 (reads 500 raw empty to 3000 raw full), pump on GPIO 2 that runs below 20 percent.

```
{"format":"esp32-ladder","version":3,"name":"Tank level","board":"esp32_devkit_v1","scanMs":10,"deviceHost":"espladder.local","active":0,"manifests":{},
 "libs":[{"name":"Tank","id":"ain","settings":{"pin":34,"samples":8,"atten":3}}],
 "tags":[
  {"name":"Level","type":"REAL","kind":"memory","pin":null,"pull":"none","invert":false,"desc":"Tank level in percent","init":0},
  {"name":"Pump","type":"BOOL","kind":"output","pin":2,"pull":"none","invert":false,"desc":"Fill pump"}],
 "programs":[{"name":"Main","mode":"scan","intervalMs":100,"rungs":[
  {"comment":"Read the level sensor as 0 to 100 percent","elements":[{"t":"LIB","lib":"Tank","fn":"scale","args":["500","3000","0","100"],"ret":"Level"}]},
  {"comment":"Pump on below 20 percent","elements":[{"t":"LES","a":"Level","b":"20"},{"t":"OTE","tag":"Pump"}]}]}]}
```

Note the rung with only a `LIB` result and no condition runs every scan.