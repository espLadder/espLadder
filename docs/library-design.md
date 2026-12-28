# Libraries, analog and pulse I/O: design

Settled in a grilling session on 2026-12-24, after the setup flow work (docs/setup-flow-design.md). **Pins from a library** was settled in a second session the same day and replaces the built-in expanders (tickets: docs/library-pins-tickets.md). Build from this. Each line is the owner's call; do not reopen it without asking.

## Why
Adding a library still had rough edges: built-in "libraries" that were really firmware features, library settings found only on a separate page, pin numbers typed by hand with no checks, a firmware build that only started when you pressed Download, and no way to know a library had a newer version.

## Principles
- **No libraries built into espLadder.** Not the OLED, not anything else. A library is always a library definition the user adds.
- **Basic controller I/O is part of espLadder, not a library.** Analog and pulse inputs and outputs are tag kinds, like digital inputs and outputs.
- **One way to do it.** The ESP32's own pins are built in. Every add-on chip is a library, including I2C expanders and relay chips on the board itself.
- **Few words.** Show the user only what they have to decide.
- **Never guess.** A pin is a pin because the definition says so, not because of its name.
- **The Console, not popups**, for anything that does not stop the user (same rule as the setup flow).

## Analog and pulse I/O: tag kinds, always available
- New tag kinds, each on a pin, like BOOL input and output today:
  - **analog in**: INT, millivolts (about 0 to 3300), from the chip's calibrated reading (`analogReadMilliVolts`). Same number for the same voltage on every board.
  - **analog out**: INT, millivolts (0 to 3300). On a pin with a real analog output (DAC) the board sets that voltage. On any other pin it puts out PWM with the same average voltage; the compiler logs a Console note and Download goes ahead.
  - **pulse in**: value is the count (INT). `Tag.FREQ` (Hz) and `Tag.WIDTH` (last pulse width, µs) are readable. Writing 0 to the tag (for example MOV 0) resets the count.
  - **pulse out**: value is the duty cycle, 0 to 100 %. `Tag.FREQ` is readable and writable while running, default 1000 Hz.
- No scaling on the tag. Scaling is done in the rungs with SCL.
- Analog out and pulse out are separate kinds, so the app can check each against its pin. Any pin may be chosen for analog out; only the Console note above.
- Kind-specific settings (pulse in: edge rising/falling/both and a noise filter in µs; pulse out: start frequency) go in a **Tag properties...** popup from the tag row's ⋯ menu. No new columns in Controller Tags. Pull-up and invert stay where they are. The popup is where more tag properties can go later.
- These kinds offer the board's own GPIO pins, and library pins whose library says they can do that kind.

## OLED
- OLED becomes an ordinary library. It is **not written now**: copy the current OLED firmware code and its instruction list into `docs/later/oled-library.md` as reference for later.
- The firmware loses its own OLED status screen and all screen code. The board definition loses `oled`. A program that wants the address on a screen draws it with the OLED library.

## Old projects
- No conversion. A project that used the old pulse, analog or OLED libraries shows errors and is redone by hand.

## Pins in libraries
- A library definition marks a pin setting with `"type": "pin"`. A setting without it is a plain number. Never guessed from the name.
- A pin setting has **no default**, unless there is a normal one for that hardware (for example the usual I2C pins). The skill writes it that way.
- A library pin stays a setting of the library (it is part of how that device is wired), set in the add form and on the library page.
- It uses the same pin picker as tags (board pin names, "used by" notes), and the compiler checks it like a tag pin: used twice is an error, reserved is an error.
- Only the board's own GPIO pins are offered here: a library cannot be wired to another library's pin. Two more are offered, with a label, when the setting may use them: the board's I2C wire for a setting with the role `sda` or `scl` (so a second I2C chip shares the wires of the board's own), and the RGB light's pin ("RGB light") for a pin setting with no role. The pins of a feature are never listed twice: see the three groups of pins in docs/setup-flow-design.md.
- **The status light.** The board's light is espLadder's until the program uses its pin, with a tag or with a library pin setting (`lvm_lib_uses_pin` in the generated glue). Then espLadder leaves it alone, and the status colors come back when it stops. The `rgbled` library (`test/fixtures/libs/rgbled.json`) supplies the light as 3 pins: red, green, blue. A library with no wires at all gets a bus that does nothing, so the pin runtime still runs it. A board whose light has red and green swapped says `"order": "rgb"` in `led`.
- An empty pin: editing and Simulate work; Download stops with a Console line whose fix opens the library's page.

## Pins from a library

A library can supply pins. After setup they work like the ESP32's own: pick one for a tag, use the tag in the rungs. This replaces the built-in I2C expanders.

### Setup
- A library comes from the board definition (`requires`) or is added by the user. A module wired onto a board needs no board definition of its own.
- The user types a first number and all the library's pins fill in (101 gives 101 to 108 for 8 relays). Any pin can then be renumbered, named or deleted.
- Numbers are 100 to 9999, above every ESP32 pin, so they survive a change of board. A number already in use is refused.
- The number is required, the name is optional. A board definition fills in both for onboard hardware (`RELAY1`, `DI1`).
- The pin picker shows the name, or the number when there is no name. The tag stores the number, so renaming a pin breaks nothing.
- No tags are made automatically.

### Library or tag
- **The library holds the wiring:** SDA, SCL, address, pin numbers and names.
- **The tag holds how the pin is used:** input or output, range, retain, filter, edge, frequency.
- Where a pin can go either way, the tag's kind decides, as on the ESP32.

### Kinds
- Digital, analog and pulse, in and out. The library definition says what each pin can do, and the app offers only that.
- Analog is always a whole number (INT): **the signal's own unit x 1000**.

  | Signal | Example | Tag |
  |---|---|---|
  | Volts | 3.3 V | 3300 |
  | Milliamps | 12.5 mA | 12500 |
  | Millivolts | 4.56 mV | 4560 |

- The range is picked per tag in Tag properties, from the ranges the library lists. One range: nothing to pick. The unit shows beside the tag. Changing it needs a Download but no firmware build.

### Wiring
- Libraries ask for SDA and SCL, filled in from the board. The same pins as another library means the same bus; different pins means a second bus. The user never sees the word "bus".
- SPI is the same, plus one select pin per chip.
- Errors only for what cannot work: the same address twice on the same pins, or more buses than the chip has.

### Running
- The library supplies C++ to set the chip up, read its inputs and write its outputs.
- The library definition says whether the chip is handled in the scan (fast chips) or in the background (slow ones, the scan uses the latest value). The app does not show this.
- Outputs are set off before they are enabled, so nothing pulses at power-up.

### When a chip stops answering
- Its inputs read off or 0, unless **Retain** is on for that tag. Off by default: a held stop button would still read as OK.
- There is one Retain, the existing tag setting. It keeps the last value through a power loss and through a lost chip.
- Its outputs cannot be changed until it answers again.
- A Console message, and an OK status per library that the rungs can read (a device tag, like "WiFi connected").
- The firmware keeps trying. When the chip answers it is set up from the start and the outputs are written again.

### What goes
- The five built-in chips (`expander_core.h`) and the board definition's `expanders` field. No conversion.

### Known limits in the code today (all removed by tickets 6 to 9; kept as the reason for them)
- A program package stores a pin in one byte, and the number's range says what it is: 64 and up an expander, 200 and up a device tag. The new package version drops that. Every entry says its **source** (board pin, library or device) and then its number within that source, so no range has a hidden meaning in the package or the code. `EXP_BASE`, `DEV_BASE` and `LVM_DEV_BASE` go.
- Per program today: 8 libraries, 16 analog and pulse tags, 64 digital inputs, 64 digital outputs. Far too few now; the new limits are in ticket 6.
- Retained values are written to flash. Inputs change all the time, so they are saved less often (ticket 9).
- An online edit must keep library outputs on without a blink, as GPIO outputs do now.

## Adding a library
- **Add your own...** stays as it is: the user keeps the library definition skill in their own AI and pastes the result.
- When a pasted library definition fails the check, a **Copy errors** button copies the errors as one message to paste back to the AI.
- Adding a library opens a **short form**: the instance name and each setting, defaults filled in (pins with the pin picker). OK adds it. It can still be changed on the library page later.
- Libraries a board definition needs are added **without the form**, using the settings the board definition gives and the defaults for the rest.

## Firmware builds in the background
- A build starts in the background when a library is added, removed or updated. Changing settings does not build (settings go with the program).
- It builds on this computer only and never touches the board.
- It runs at low priority (`nice`) and waits a few seconds after the last library change, so several changes make one build.
- espLadder remembers which libraries each build is for. A change stops a running build and starts one for the current set (or none).
- Download uploads only a build that matches the current libraries, and still asks before replacing the board's firmware.
- A failed build: a Console line with a **Show the log** fix. The Console does not open by itself; Download then says the firmware is not built, and why.

## Updates
- A newer version of a library (saved on this computer or shared) gets an **Update** mark on the Libraries page. Never updated automatically.
- Library definitions gain a **description** and per-version **what changed** notes. The library definition skill writes the notes when it makes a new version.
- Update shows the notes first, with a GitHub-style list of instructions and settings added and removed underneath, closed by default.

## Later, not now
- Write the OLED library (from `docs/later/oled-library.md`).
- A one-place pin map, when the I/O Configuration section is redone.
- Libraries for the PCF8574, PCF8575, TCA9555 and MCP23017 (TCA9554 comes first, for the Waveshare relays).

## Built (2026-12-25)
Every line of "Pins from a library" is built, in tickets 6 to 11 (docs/library-pins-tickets.md). Choices that went beyond the text, and what was not done, are under "Decisions made while building" there. Short list: ranges travel with the program (not in the library hash); the first `scan: background` library runs on core 0; SPI libraries are checked in the editor but the firmware has no SPI bus for them yet; the real chips (TCA9554, ADS1115, PCA9685) are only tested against fakes.
