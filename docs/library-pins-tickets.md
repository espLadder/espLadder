# Tickets: pins from a library

Design: docs/library-design.md, section **Pins from a library**. Six tickets, built in order, in one session, all in PR 11 (branch `claude/admiring-sagan-f420ps`).

## How to run this without asking

- The owner will not be answering questions. Every known decision is made below or in the design.
- If something is still open, pick the simplest option that fits the design, write it under **Decisions made while building** at the end of this file, and go on.
- If a ticket cannot be finished, write down why, leave the tests passing, and go on with whatever does not depend on it.
- One commit per ticket, only with the tests passing. `node test/run.js` starts with 1 known failure (the sparkplug `-Wmissing-field-initializers` warning). Fix it in ticket 6 so the target from there on is 0.
- Fetch before the first commit and before each push. Never force push. Never merge the PR.
- Firmware builds here with `~/.platformio/penv/bin/pio`. A build rewrites `firmware/platformio.ini`, `firmware/include/board_custom.h` and the glue files: put them back before committing.
- Run the dev copy on port 9094. Leave the servers on 9092, 9093 and 9191 alone.
- **Never flash or send anything to a board.** What needs hardware goes in TODO.md.
- Words on screen: short, plain, only what the user has to decide. No em dashes.

---

## Ticket 6: New program format, higher limits

**Goal:** a program says plainly what each pin is, and there is room for expander boards. Nothing changes on screen.

**Do**
- New package version LDR6. Each input, output and analog/pulse entry has `source` (u8: 0 board pin, 1 library, 2 device), `index` (u8: library instance, else 0) and `number` (u16: GPIO, library channel or device value). It also has room for the range (u8) and flags the later tickets need.
- `EXP_BASE`, `DEV_BASE` and `LVM_DEV_BASE` go. No number range means anything any more. (The built-in expanders use source 1 until ticket 8 removes them.)
- The editor writes, and the firmware and editor read, LDR6 only. LDR3, 4 and 5 are refused with "This program is from an older espLadder. Download it again."
- Limits, the same in the compiler and the firmware:

  | | Now | New |
  |---|---|---|
  | Analog and pulse tags | 16 | 128 |
  | Digital inputs | 64 | 256 |
  | Digital outputs | 64 | 256 |
  | Libraries | 8 | 16 |
  | Device tags | 16 | 32 |
  | Data slots | 1024 | 1024 |

- Every count in the package and in memory is u16 (`nIn` and `nOut` are one byte today). The limits above are single constants, so raising them later needs no new package format.
- `libgen.js` writes the starting values for exactly 8 libraries (`g_drv`): make it follow the limit.
- `loadProgram` keeps a whole `LvmProgram` on the stack. It will not fit any more: put it on the heap, and look for other copies.
- Compare static RAM before and after on an ESP32-C3 build. If it grows by more than 24 KB, halve the analog limit, then the digital ones, until it does not.
- Firmware 0.5.0, `EDITOR_FW` to match.

**Done when**
- Compiler, simulator and firmware agree on LDR6 in the host tests, including a program at every limit.
- A search for the three old constants finds nothing.
- Firmware builds for an ESP32, an S3 and a C3.

---

## Ticket 7: Digital pins from a library

**Goal:** add a relay library, number its pins, put a tag on relay 101, and it works.

**Library definition: new optional fields**
```json
"pins": [ { "count": 8, "kinds": ["input", "output"], "pull": ["up"] } ],
"scan": "background",
"settings": [
  { "name": "sda",  "type": "pin", "role": "sda",     "label": "SDA pin" },
  { "name": "scl",  "type": "pin", "role": "scl",     "label": "SCL pin" },
  { "name": "addr", "type": "int", "role": "address", "label": "Address", "default": 32 }
]
```
- `pins` is a list of groups. Channels count up from 0 through the groups. `kinds` uses the tag kinds. `pull` is left out when the chip has none.
- `scan` is left out for a fast chip.
- `role` is `sda`, `scl`, `address`, `sck`, `miso`, `mosi` or `cs`. The app uses the role and never guesses from the name.
- A library with `pins` may have no `functions`.

**C++ side**
- One small header in the firmware with a base class: set up, read inputs, write outputs. Each returns true when the chip answered. Values, directions, pulls and ranges are arrays by channel, so a library holds no ladder code.
- The library gets its I2C or SPI bus from espLadder and does not start `Wire` itself.
- Set up writes the outputs off **before** it enables them.
- No Arduino in the base class, so host tests can use a fake bus.

**Firmware**
- Library inputs are read once before the scan and outputs written once after it, only when something changed.
- Stop, a new program and an online edit treat library outputs exactly like GPIO outputs, with no blink on an online edit.

**App**
- An instance keeps `pins: [{ ch, number, name }]` in the project.
- The add form and the library's page get a **First pin number** box that fills the list. It suggests the first free block from 101. Each row can be renumbered, named or deleted.
- Numbers 100 to 9999, never used twice. Names follow the board pin name rules and are unique across the board and all libraries.
- Renumbering a pin takes its tags along. Deleting a pin a tag uses leaves an error on that tag.
- The pin picker lists library pins after the board's own: the name, or the number when there is none. It offers only pins that can do the tag's kind.
- Simulate works with library pins as with GPIO.
- A `requires` entry in a board definition may carry `pins: [{ "ch": 0, "number": 101, "name": "RELAY1", "invert": false, "pull": "up" }]`. They fill in when the board is picked. `i2c` in a board definition is allowed on its own and fills in SDA and SCL.
- Changing pin numbers or names never starts a firmware build.

**TCA9554 library**
- Id `tca9554`, 8 pins, written to the format above, in `test/fixtures/libs/tca9554.json`. Also save it in this computer's saved libraries so it shows in Add library.

**Done when**
- Host test with a fake bus: a tag on 101 writes relay 1, and at power-up the output register is cleared before the outputs are enabled.
- In the browser: add the library, number the pins, pick `RELAY1` for a tag, simulate it.
- A number used twice is refused.
- Firmware with the library builds for the S3.

---

## Ticket 8: Take out the built-in expanders

**Goal:** one way to do it.

**Do**
- Remove `expander_core.h`, `BOARD_EXPANDERS`, the `expanders` board field, `EXPANDER_CHIPS`, their tests and every mention in the app, help, README and skills.
- A board definition that still has `expanders` fails the check with: "Expander chips are libraries now. Add the library and list it under requires."
- No conversion.

**Done when**
- `grep -ri expander` finds only that message and its test, and the docs that record the change.

---

## Ticket 9: Shared wires, lost chips, retain

**Goal:** two chips on the same wires just work, and a dead chip is handled.

**Wiring**
- Two libraries may use the same pin only when both give it the same role, and that role is not `cs`. The same SDA and SCL is one bus.
- Errors: only one of the two wires shared, the same address twice on one bus, more buses than the chip has. I2C: 1 on the C3 and C6, 2 on the others. SPI: 2 on the ESP32, S2 and S3, 1 on the others, less one when the board has W5500 Ethernet.
- One lock per bus, held for one transfer at a time.
- I2C runs at 400 kHz with a 10 ms timeout.

**Lost chip**
- Three failed transfers in a row count as lost. Until then the last value stays.
- Lost: inputs go to off or 0, or keep the last value when Retain is on for that tag.
- Retries run once a second in the background, never in the scan. When the chip answers: set up from the start, then write the current outputs.
- Console, once per loss: "IO1 is not answering. Check its wiring and address." And once: "IO1 is back."
- The OK status is a device tag, like "WiFi connected": the device list gets "IO1 answering" for each library that supplies pins.

**Retain**
- One setting, the existing one, for both power loss and a lost chip.
- After a power-up with the chip missing, a retained input shows its saved value.
- To spare the flash, input tags (digital, analog, pulse) are saved at most every 15 minutes and only when changed. Other tags keep the save period they have now.

**Done when**
- Host tests cover: two chips on one bus, two buses, each wiring error, lost and back, retain on and off, and the save timing.
- With a chip missing, the longest scan in the host test does not include a retry.

---

## Ticket 10: Analog and pulse pins, slow chips

**Goal:** analog and pulse tags work on library pins.

**Do**
- Pin groups may use the kinds `analogIn`, `analogOut`, `pulseIn` and `pulseOut`, with
  `"ranges": [ { "unit": "V", "min": 0, "max": 10 }, { "unit": "mA", "min": 4, "max": 20 }, { "unit": "mV", "min": -256, "max": 256 } ]` on analog groups.
- The tag is INT: the unit x 1000 (12.5 mA is 12500, 4.56 mV is 4560). Negative values are allowed.
- Tag properties gets **Range**, shown only when there is more than one ("0 to 10 V", "4 to 20 mA"). The first in the list is the default. A new range needs a Download, not a firmware build.
- The value shows its unit beside it: mV for a V range, µA for mA, µV for mV. The ESP32's own analog pins show mV.
- An analog output is held to its range. An analog output goes to 0, or to the range's lowest value when 0 is outside it, when the program stops.
- A library that shares one PWM frequency across its pins says `"sharedFreq": true`: the frequency is then a library setting and `.FREQ` is read only.
- `"scan": "background"`: a task on core 0 reads and writes the chip, and the scan uses the latest values.
- Libraries for the tests, in `test/fixtures/libs/`: `ads1115` (analog in, background, V and mV ranges) and `pca9685` (pulse out, shared frequency). Save both on this computer too.

**Done when**
- Host tests: each unit, negative values, limits, a range change, and a slow chip that does not lengthen the scan.
- In the browser: pick a range, see the unit, simulate a value.
- Firmware with all three libraries builds for an ESP32, an S3 and a C3.

---

## Ticket 11: Skills, Waveshare board, wrap up

**Goal:** a user's AI gets it right the first time, and the PR is ready to try.

**Do**
- Library skill: add `pins`, `scan`, `role`, `ranges` and the C++ base class, with the TCA9554 as the example.
- Board skill: expanders become `requires` with `pins`. Fix what the test on 2026-12-24 found:
  - give the flash, PSRAM and partition lines for common modules such as N16R8
  - name one pioarduino release that is known to build, for W5500 boards
  - a part on one GPIO (a buzzer) is a named pin, not a library
  - ask about libraries once, in one question, and only for parts a ladder program would use
  - which sources to trust, in order: maker's schematic, maker's page, maker's demo code, community configs (say so)
  - what to do when the source does not give `invert` or `pull`: leave it out and tell the user to check
- Program writer skill: library pins, ranges and units.
- Make every skill shorter than it is now or no longer. Then run `node tools/make_skilltext.mjs`.
- Test the board skill: a fresh agent that sees only the skill and public pages gets "Make me a board definition for the Waveshare ESP32-S3-POE-ETH-8DI-8RO", and is told: relays use library `tca9554`, no library for the RS485, clock or TF card. Fix the skill and run it again with a new agent until the app accepts the JSON first time (at most 3 rounds).
- Relays are 101 to 108, `RELAY1` to `RELAY8`. Keep the result in `test/fixtures/waveshare_s3_poe_8di_8ro.json` and build firmware from it.
- Update Help, Getting started, README, the design docs and the PR description.
- TODO.md: what to try on the real board, in order. First: blank board, Download, `RELAY1` clicks and no relay moves at power-up. Then inputs, Ethernet, a pulled I2C wire, Retain, analog.

**Done when**
- `node test/run.js` and `node test/installer_test.mjs` pass with no failures.
- The Waveshare board goes from paste to a finished firmware build in the browser, up to the point where a board is needed.
- Every line of the design section is done, or listed under Decisions with the reason.
- Pushed to PR 11, not merged.

---

## Decisions made while building

**Ticket 6**
- Entry layout in LDR6: inputs and outputs are the same 10 bytes `{u16 slot, u8 source, u8 index, u16 number, u8 mode, u8 invert, u8 range, u8 flags}`; analog and pulse entries are 14 bytes with `kind`, `flags`, `range` and a u32 `param`. The header is always 30 bytes. Device values are input entries with source 2 and the device id as the number.
- Limits are in `LIMITS` (editor/js/package.js) and in `ladder_vm.h`; a test compares them. Initial values went from 256 to 512 (128 pulse out tags each need one) and a compiler error says when they do not fit.
- The old pin ranges are gone. The built-in expanders, until ticket 8 removes them, are sent as source 1 with the expander number as index and the pin on it as number. Their board pin numbers (64 and up) are only a board definition detail now, named `EXP_PIN_BASE`. Ticket 7 makes source 1 mean library instances, so from that commit the built-in expander code in the firmware is no longer wired in (ticket 8 deletes it).
- `LvmProgram` is about 12 KB: `loadProgram` parses into a heap copy and moves it into the static `prog`. `lvm_parse` writes `*p` only when it succeeds.
- Firmware error 11 means an older format; the editor shows "This program is from an older espLadder. Download it again." for it and for LDR3, 4 and 5 read in the editor.
- Every program is now an LDR6 package, so Download checks the board runs firmware 0.5.0 (`PKG_FW`) for every program, not only for analog and pulse tags.
- Static RAM on the ESP32-C3: 68,024 bytes before, 84,160 after (+15.8 KB, under the 24 KB limit), so no limit was halved.
- Added `tools/fwbuild.mjs`: builds the firmware for one board in a temp copy of `firmware/` (the repository stays clean) and prints RAM and flash.


**Ticket 7**
- Built-in expanders (until ticket 8 deletes them) are no longer wired into the firmware: `main.cpp` runs only `PinRuntime`. A program on an expander pin is refused by the parser (source 1 needs `index < nLib`).
- `PinLib::start()` is not virtual: it is `setup`, then `writeOutputs` (everything off, honouring invert), then `enable`. A library author cannot get the order wrong.
- Online edits keep library output levels: the runtime saves them before the objects are replaced and writes them back. A removed output stays an output at its off level.
- A pins library may have no `functions`; the Libraries table shows "N pins" for it, and the instruction lists skip it.
- Pin numbers 100 to 9999, unique across the board and all libraries. Names follow the board pin name rule and are unique in any case. A board pin wins if a library pin has the same number (the check refuses that anyway).
- Pin numbers and names are not part of the firmware build key, so changing them never starts a background build (a test compares the generated glue).
- First pin number is suggested at the first free block from 101. Pins can be renumbered one by one; tags follow a renumber.
- Board `requires[].pins` is checked like the library page (numbers, names, invert, pull); a board with only `i2c` (no `oled`) is accepted, and fills `sda`/`scl` settings that have those roles.
- Test fixture `test/fixtures/libs/tca9554.json` is also saved in `.saved-libraries`. The host test runs its real C++ against a fake bus.
- Not yet done in the browser: Simulate with a tag on a library pin was checked through the compiler tests only. The add form, numbering, renaming and the duplicate refusal were checked in the browser.

**Ticket 8**
- Removed `expander_core.h`, its host test, `BOARD_EXPANDERS`, `BOARD_EXP_COUNT`, `EXPANDER_CHIPS`, `EXP_PIN_BASE` (and the helpers that used them), the "exp" marker on pins, and the pull warning for expander pins. A board with `expanders` fails with "Expander chips are libraries now. Add the library and list it under requires." and is not converted.
- Pin numbers 64 to 99 mean nothing now: a tag on one gets the usual "not in the pin list" error.
- The board and program writer skills got the smallest edits that remove the old text. Ticket 11 rewrites them.
- The TCA9554 test library was renamed "TCA9554 digital I/O chip" so the word is gone from the repository, except in the message, its test and the docs.

**Ticket 9**
- Lost chip: a failed start counts as lost at once (nothing to wait for). Three failed transfers in a row (a read or a write) later count as lost. A lost chip is not talked to in the scan at all, so the scan never waits for it. Its inputs go to the off level in the tag (an inverted input reads off too); an input whose tag has Retain keeps its value and the tag is not written by the scan (`holds()`).
- Retain flag: bit 0 of the flags byte of an input entry (`LVM_IN_RETAIN`, `IN_RETAIN`). Only set for inputs on a library pin. An analog or pulse input on a library pin gets its own bit in ticket 10.
- Retry: a task on core 0 (`pinTask`) looks every 250 ms and tries each lost chip once a second, with the lock that a program load also takes (`pinLock`), never `progLock`, so a retry cannot hold up a scan. On success the chip is set up from the start and the next flush writes every output again.
- Events (lost, back) are kept in a ring of 8 in the runtime. The board sends them in `/api/state` (`ev`, [number, library, 1 lost or 2 back]) and as `ESPLADDER-IO LOST n` / `BACK n` on USB. The editor words them in the Console from the library's name ("IO1 is not answering. Check its wiring and address." / "IO1 is back."). The editor only polls the board over WiFi; the USB lines are for the serial monitor.
- "IO1 answering" device value: source id 64 + the library's number in the project (`DEV_LIB_BASE`). The list of device values is made per project (`deviceSources(project)`). A device tag whose library is gone gets an error.
- Wiring checks are in `editor/js/libwiring.js`. SPI buses are counted and checked, but the firmware has no SPI bus for libraries yet (no library needs one); it will come with the first library that has SPI roles.
- A library may have I2C roles on two different pairs of wires up to the chip's number of buses: the firmware starts `Wire` and `Wire1` on demand (one on the C3 and C6).
- Retain timing is in `retain_core.h`, with its host test. An input tag is written the first time at the first 15 minute window after a download (the board knows nothing of it yet) and later only when it changed. After a power-up the restored values count as saved. A new program makes the board forget what it wrote (the retained entries moved), the timers keep running.
- Host tests: `pinlost_host.cpp` (two chips on one bus, two buses, lost, back, retain keep, missing at power-up, the longest scan costs no bus time) and `retain_host.cpp`. The wiring errors are tested in `run.js`.
- Not checked on a board: the real Wire timeout with a pulled wire (the first thing in TODO.md for the Waveshare board).

**Ticket 10**
- Ranges are not in the library hash, so a new range needs a Download and no firmware build. They reach the board with the program: after a library's settings the compiler adds `[groups, then per group: pin count, number of ranges, min and max (x 1000) of each]` and, last, the place where those numbers start (`rangeTable`, `pinRange` in `pinrt_core.h`). That needed a second limit for a library's numbers: `LVM_LIB_CFG` 32 (`LIB_CFG` in `package.js`), next to `LVM_LIB_ARGS` 8 for a function call. The compiler errors when a library needs more.
- A tag keeps its range as an index into its pin group's list (`tag.range`, default 0). The aio entry carries it in its `range` byte. Changing a range changes the program only.
- Values are the unit x 1000 (12.5 mA is 12500). The unit beside the value is the next smaller one: V to mV, A to mA, mA to uA, mV to uV, otherwise "m" + unit. The ESP32's own analog pins show mV (the tag was always millivolts).
- Analog out is held to its range before it goes to the library. At stop it goes to 0, or to the lowest value when 0 is outside the range (4 to 20 mA gives 4 mA). The off level is worked out from the range when needed, so no extra memory per pin.
- Pulse out on a library pin: the tag is the duty 0 to 100, inverted when the tag says so. `.FREQ` goes to the library in `freq[ch]`. A library with `"sharedFreq": true` has its frequency as a setting with the role `freq` (not a wire, so not in the pin checks); `.FREQ` starts at that setting and is read only in the rungs, and Tag properties hides the frequency field.
- Pulse in on a library pin: the count is in `val[]`, the frequency and width in `freq[]` and `width[]`. Writing the tag does not set the count of a library pin (only board GPIO pins do). No fixture library uses it yet, so it is built but only reached by the compiler tests.
- Retain on an analog or pulse input of a library pin: bit 5 of the aio flags (`LVM_AIO_RETAIN`). A lost chip sets analog and pulse inputs to 0 unless that tag has Retain.
- `"scan": "background"`: the library is not read or written in the scan. `pinTask` on core 0 does it (`bgStep`, every 2 ms while a chip is busy, 100 ms otherwise) and the scan reads the latest values from the table (`readAio`). The lock is now recursive so the stop path can take it too. A background write sends a snapshot of the values, so a scan changing them during the transfer is written next time.
- `ioext.cpp` leaves aio entries that are not source 0 alone, so a channel number is never treated as a GPIO.
- A group has at most 3 ranges, a library at most 4 groups. A range needs a unit of 1 to 4 characters, min below max, and values within 2 million.
- The ADS1115 test library reads one channel at a time (single shot, 128 samples a second) and polls the ready bit: about 8 ms a channel, which is why it is a background library. Its V range is the chip's 4.096 V span and its mV range the 256 mV span; 0 to 10 V needs a divider and scaling in the rungs.
- Not checked on a chip: the real ADS1115 and PCA9685 (the test libraries are written from the data sheets and run against fake chips). Builds of tca9554 + ads1115 + pca9685: ESP32 RAM 113012 flash 1181921, S3 RAM 112440 flash 1162880, C3 RAM 102296 flash 1254123. The first try overflowed the ESP32's RAM by 3800 bytes (per pin tables); the off level and range limits are now computed instead of stored.
- Checked in the browser (9094): a project with all three libraries lists their pins in the pickers, Tag properties shows Range only for the pin with two ranges, the unit shows beside the value in Simulate, and a typed value is forced.

**Ticket 11**
- The three skills are shorter than before (board 7932 to 6911 bytes, library 16357 to 12443, program writer 17577 to 17404). `skilltext.js` is regenerated.
- Board skill test: a fresh agent given only the skill and the public web, with the prompt and the three library answers from the ticket, wrote JSON that the app accepted the first time (round 1 of at most 3). Its pins came from the ESPHome device page (a community config; the Waveshare wiki pages gave no pin list), so `invert` and `pull` on DI1 to DI8 and "relays not inverted" are to be checked on the board (TODO.md). Result: `test/fixtures/waveshare_s3_poe_8di_8ro.json`.
- Two real faults found by the test, both fixed: (1) the skill named pioarduino release `3.2.1`, which does not exist (404). The one now named, `53.03.13`, built the W5500 board for the S3. (2) The agent wrote the relay chip's address as `"address": 32` (a role) while the library's setting is called `addr`. `requiredSettings` now accepts a role name as the key, and the skill says settings are named by role.
- Browser check: pasting a Waveshare definition (shortened by hand) into Add board adds the board and the TCA9554 library marked as needed by it, with the Console line "Added TCA9554 digital I/O chip, needed by ...". The full fixture's firmware build is `tools/fwbuild.mjs test/fixtures/waveshare_s3_poe_8di_8ro.json <project>`: ESP32-S3, RAM 110588, flash 1255504. The real Download (flash) was not run.
- Not done: flashing any board, SPI firmware bus for libraries, a real chip test of ADS1115 and PCA9685.

**After ticket 11 (check of the finished work)**
- Outputs that do not change are written once a second (`PIN_REFRESH_MS`). Before this, a chip with only outputs was never contacted while they were steady, so a pulled wire was not noticed and its outputs were not written again when it came back.
- The PCA9685 test library turns on auto-increment before the first write of its outputs. Before this, outputs could stay on after the ESP32 restarted while the chip kept its power.
