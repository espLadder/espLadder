# Libraries, analog and pulse I/O: design

Settled in a grilling session on 2026-12-24, after the setup flow work (docs/setup-flow-design.md). Build from this. Each line is the owner's call; do not reopen it without asking.

## Why
Adding a library still had rough edges: built-in "libraries" that were really firmware features, library settings found only on a separate page, pin numbers typed by hand with no checks, a firmware build that only started when you pressed Download, and no way to know a library had a newer version.

## Principles
- **No libraries built into espLadder.** Not the OLED, not anything else. A library is always a library definition the user adds.
- **Basic controller I/O is part of espLadder, not a library.** Analog and pulse inputs and outputs are tag kinds, like digital inputs and outputs.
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
- These kinds only offer the board's own GPIO pins, never expander pins (they need the chip's own ADC, DAC and timer hardware).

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
- Only the board's own GPIO pins are offered, never expander pins. An I2C chip that does analog (ADS1115, MCP4725) is its own library.
- An empty pin: editing and Simulate work; Download stops with a Console line whose fix opens the library's page.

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
- Analog expander chips in a board definition, if the same chip gets used often.
