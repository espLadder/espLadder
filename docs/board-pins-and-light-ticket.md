# Board pins and the status light

Settled on 2026-12-26, after a fresh agent made the Waveshare ESP32-S3-POE-ETH-8DI-8RO from the board skill and listed what was unclear. Four parts, all on the branch `board-pins-and-light`. Every decision is made here: do not ask, build it.

## How to run this without asking

- If something is still open, pick the simplest option that fits, write it under **Decisions made while building** at the end of this file, and go on.
- One commit per part, only with `node test/run.js` and `node test/installer_test.mjs` at 0 failed. Run the two at the same time.
- Firmware builds: `node tools/fwbuild.mjs <board.json> [project.json]`. It works on a copy, the repository stays clean.
- **Never flash or send anything to a board.** What needs hardware goes in `TODO.md`.
- Stay in this folder and on this branch. No force push, no pull request, no merge. Leave the servers on 9092, 9093, 9094 and 9191 alone.
- Words on screen: few, short, plain. No em dashes. Skill changes: edit `skills/*/SKILL.md`, then run `node tools/make_skilltext.mjs`.

---

## Part 1: Three groups of pins

**The rule.** Every GPIO is in one of three groups. It names no chips.

| Group | Example | Who may use it |
|---|---|---|
| Used by an espLadder feature | Ethernet, I2C wires, RGB light, battery | worked out by the app from the feature, never listed twice |
| Would break the board | flash, PSRAM, USB, UART0 | nobody: `reserved` |
| Everything else | RS485, clock interrupt, card slot, header pins | any tag or library: in `pins`, with a `name` and a short `warn` when a part is wired to it |

**The bug this fixes.** A second I2C chip cannot be added on the board's own wires. With the TCA9554 the board requires on 42/41 and an ADS1115 the user adds on the same wires, the compiler says "GPIO 42 (AI1.sda) is reserved: I2C SDA", or "is not in the pin list" when they are not reserved.

**Do**
- `editor/js/boardcheck.js`: export one function that says what blocks a pin, worked out from the features first and `reserved` second. It covers the ethernet pins (w5500 and lan8720, `power` included), `i2c`, `battery.pin` and `battery.enable`, and the RGB light. Nothing new is stored in the board, so a definition is saved as it was written.
- A pin listed in `pins` stays usable, as now (a plain `led` is a normal pin; `battery.pin` may be in `pins`). A definition that also lists feature pins under `reserved` stays valid and behaves the same as one that does not.
- `editor/js/compiler.js`: the three places that use `reservedInfo` (digital tags, analog and pulse tags, library pin settings) use that function. Messages keep the form "GPIO 12 (Tag) is reserved: Ethernet".
- A **library** may use a feature pin in two cases only:
  - the board's I2C wires, when the setting's `role` matches (`sda` on the SDA wire, `scl` on the SCL wire);
  - the RGB light's pin (Part 2).
- A tag may never sit directly on an I2C wire or on the RGB light's pin. For the RGB pin the message says it needs a library.
- `libPinOptions` in `editor/js/app.js` (the add form and the library page, through `createLibView`): offer those pins too, with a label ("I2C SDA", "RGB light"), only for settings that may use them. It needs the setting, or its role, passed in.
- The add form starts with the board's I2C wires picked for settings with the roles `sda` and `scl`, unless the library gives its own default.
- `checkWiring` already handles sharing, addresses and the number of buses. Do not repeat it.

**Done when**
- A test compiles the Waveshare board with the required TCA9554 and a user-added ADS1115 on 42/41 with no errors, both with and without 41/42 under `reserved`.
- Tests: SDA on the SCL wire is refused, a pin setting with no role on an I2C wire is refused, a tag on an Ethernet or I2C pin is refused with the reason, and the board's own library still works.

## Part 2: The light is espLadder's until the user takes it

**Decision.** The status light stays (green running, amber stopped, red forces on, dim blue no program). As soon as the program uses its pin, with a tag or a library, espLadder leaves it alone. There is no setting for this. Plain LEDs already work this way for tags (`statusLed()` in `firmware/src/main.cpp`).

**Do**
- Firmware: `statusLed()` also gives way when a library of the running program has the light's pin in one of its settings of type `pin`. For both plain and RGB lights.
  - The generated glue knows which settings are pins. Declare `bool lvm_lib_uses_pin(int pin)` in `firmware/src/pinlib.h` and generate it in `editor/js/libgen.js`: each instance remembers its pins at attach and forgets them at detach. Update `firmware/glue-example/lib_glue.cpp`. A pin can be 0 to 63 and an unset one is -1.
  - When the program stops using the pin (a new program), the status colors come back.
- Color order: optional `"order": "rgb"` in `"led": { "pin": 38, "type": "rgb", "order": "rgb" }`. Allowed values `grb` (the normal WS2812, same as leaving it out) and `rgb` (red and green swapped). Anything else is an error. `boardHeader` writes a define only for `rgb`, and `statusLed()` swaps red and green when it is set. Swap the arguments: do not depend on a newer Arduino call.

**Done when**
- Tests: the order is checked, kept in the cleaned board and written to the header. The generated glue has the function, and a host test (compile the glue as `test/glue_host.cpp` does) shows it true for a used pin, false for another, and false after detach.

## Part 3: A library for the RGB light

**Do**
- `test/fixtures/libs/rgbled.json`, like `tca9554.json` next to it. Also copy it to `.saved-libraries/` (gitignored) so the dev copy has it.
- It supplies 3 pins: red, green, blue (channels 0, 1, 2), each `output` (on or off) or `pulseOut` (0 to 100).
- Settings: the data pin (type `pin`, no role), "Swap red and green" (bool, off), "Brightness (%)" (int, default 20, held to 1 to 100).
- The C++ is a `PinLib`. `writeOutputs` sends the color with `rgbLedWrite` on Arduino core 3 and `neopixelWrite` on core 2, as `statusLed()` does. An unused channel is 0. Channels are off at start.
- It has no I2C wires. Today `busFor` returns null for such a library, and `pinrt_core.h` skips a library without a bus, so it would never run. Give a library with **no wire roles at all** a bus object whose transfers do nothing and return false. A library with SPI roles stays as it is (no SPI bus yet).
- Outputs are written when they change and once a second (`PIN_REFRESH_MS`). That is fine for this light.

**Done when**
- A host test runs its C++ with a fake `rgbLedWrite`: on or off, 0 to 100, the brightness, the swap, off at start, off at stop.
- The library definition passes `checkManifest`.
- Firmware builds for the Waveshare board with a project that has the TCA9554 and this library, and for one ESP32-C3 board from `test/fixtures/boards.json`.

## Part 4: The skill, the Waveshare board and the docs

**`skills/espladder-board-definition/SKILL.md`** (keep it about as long as it is: replace text, do not pile on)
- The three groups from Part 1 replace the current text on what goes in `reserved`. Pins of a feature (`ethernet`, `i2c`, `led` rgb, `battery`) are written once, in the feature, and in neither `pins` nor `reserved`. Remove "Reserve any GPIO a library uses that `i2c` does not cover" for libraries the board does not require; a GPIO a **required** library uses, other than the I2C wires, is still reserved so no tag takes it (the board's own library may use it).
- `order` for an RGB light: only when the maker's code shows red and green swapped.
- Names: as printed on the board (`RO1`, `DI1`). Leave `name` out when only a number is printed. Use `RO1` in the examples.
- A part that needs a tone or PWM (a passive buzzer): `warn` says so, like "Needs a pulse out tag, about 1000 Hz".
- `invert` and `pull` describe the part soldered on the board, also when the pin is on a header too (a BOOT button: `invert`).
- Proof for `invert` and `pull`: the maker's schematic, documentation or demo code. A community config alone is not enough: leave them out.
- No PlatformIO entry for the board: use the generic one for the chip (`esp32-s3-devkitc-1`) and set flash, PSRAM and partitions in `pio.extra`.
- Look everything up first, then ask the library question once.
- The button is called **Copy ID and version**. Fix that in every skill and doc that says Copy ID.
- ESP32-S3 note: with PSRAM, GPIO 26 is its chip select. Reserve 26 to 32 either way.
- Output: always tell the user to test one input and one relay. More lines are fine when there are real warnings.

**The Waveshare board**
- `waveshare_s3_poe_eth_8di_8ro.json` in the repository root is the fresh agent's result (untracked). Move it to `test/fixtures/waveshare_s3_poe_8di_8ro.json`, replacing the old one, and bring it to the new rules:
  - out of `reserved`: 12 to 16, 38, 39, 41, 42;
  - into `pins`, `io`: 17 `RS485_TX` and 18 `RS485_RX` ("Wired to RS485"), 40 `RTC_INT` ("Wired to the clock chip");
  - `led` gets `"order": "rgb"` (Waveshare's demo swaps red and green in its `neopixelWrite` call);
  - the buzzer `warn` gets the text above, with the boot strap mentioned.
- Update the tests that use `RELAY1` to `RELAY8` from this file: they are `RO1` to `RO8` now.

**Docs**
- `docs/setup-flow-design.md` and `docs/library-design.md`: the three groups, the light rule, `order`. Short.
- `TODO.md`, the Waveshare list: the new names, the Ethernet reset pin (39, from Waveshare's demo), and two new checks. The status light is green while running, not red. With the RGB library on pin 38 the light follows the tags, and the status colors come back when it is removed.

---

## Decisions made while building

- Part 1: a feature pin that is also listed in `pins` stays usable except the RGB light pin and the battery enable pin, which block tags either way (the ticket said a pin in `pins` stays usable; only `battery.pin` and a plain `led` are meant by that). `pinBlock()` in `boardcheck.js` gives `{ why, role?, rgb? }`; the messages say "Ethernet", "I2C SDA", "I2C SCL", "Battery", "RGB light, it needs a library".
- Part 1: a library setting with no role may use the RGB light pin; one with a role other than the board's I2C wire of the same role may not.
- Part 2: the define for the swap is `STATUS_RGB_ORDER_RGB`. `order` on a plain LED is an error. The swap in `statusLed()` swaps the red and green arguments.
- Part 3: the library has no shared frequency (a pulse out tag's frequency is ignored by the light). A library "with no wire roles at all" means none of sda, scl, sck, miso, mosi, cs has a pin (address and freq are not wires). The unset data pin (-1) writes nothing.
- Part 3: the library settings are named `pin`, `swap`, `bright`; the two firmware builds used the old Waveshare fixture (the same board features) and a C3 test board with the library on its plain LED pin.
- Part 4: `test/fixtures/waveshare_s3_poe_8di_8ro.json` keeps the agent's `BOOT` with `invert` (the ticket says a BOOT button is `invert`) and the agent's `BUZZER` as output only. Pins 17, 18 and 40 are `io`. The buzzer warn is "Boot strap. Needs a pulse out tag, about 1000 Hz".
- Part 4: the skill test checks that `editor/js/skilltext.js` matches the skill files, and that no skill, doc or app.js comment says "Copy ID" without "and version".
