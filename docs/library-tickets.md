# Tickets for docs/library-design.md

Three tickets, built in this order. Ticket 3 changes the firmware and the tag model; tickets 4 and 5 sit on top of it.

---

## Ticket 3: Analog and pulse tag kinds; no built-in libraries

**Goal:** analog and pulse I/O are part of espLadder as tag kinds, and nothing that looks like a library ships with the app.

**Do**
- Tag kinds analog in, analog out, pulse in, pulse out (model, compiler, package format, VM/simulator, firmware), as in the design:
  - analog in and out in millivolts; analog out falls back to PWM on a pin without a DAC, with a Console note that does not stop Download
  - pulse in: count, `.FREQ`, `.WIDTH`, writing 0 resets the count
  - pulse out: duty 0 to 100 %, `.FREQ` readable and writable
- Tag properties... popup from the tag row's ⋯ menu for edge, filter and start frequency. No new columns.
- These kinds only offer board GPIO pins (no expander pins); the compiler checks them like other pins.
- Remove the built-in pulse, analog in, analog out and OLED libraries (libs.js BUILTIN, ioext, the firmware feature code) and the OLED status screen. Remove `oled` from the board definition (boardcheck, header, skill, fixtures).
- Copy the OLED firmware code and instruction list into `docs/later/oled-library.md` before removing it.
- No conversion for old projects.
- Update Simulate, Help, Getting started and the program writer skill.

**Done when**
- A project with all four kinds compiles, simulates, and the firmware builds for the test board definitions.
- `grep` finds no OLED, pulse or analog library code in the editor or firmware.
- Tests pass (note any that failed before).

---

## Ticket 4: Library pins and the add form

**Goal:** a library's settings, pins first, are set when it is added and checked like tag pins.

**Do**
- `"type": "pin"` on library definition settings (checkManifest, skill text). No guessing from names.
- Add form on Add: instance name and each setting with defaults; pins use the tag pin picker (board GPIO only, "used by" notes). Same picker on the library page.
- Compiler: library pins count as used pins (used twice and reserved are errors); an empty pin stops Download with a Console line whose fix opens the library page. Editing and Simulate still work.
- Libraries a board needs are added without the form, with the board's settings and defaults.
- **Copy errors** button when a pasted library definition fails the check.
- Library definition skill: pins without a default unless there is a normal one.

**Done when**
- Adding a library with a pin asks for it; a pin also used by a tag is an error; Download with an empty pin stops with the fix link.
- Tests pass.

---

## Ticket 5: Background builds and library updates

**Goal:** the firmware is usually built before Download, and newer library versions are visible.

**Do**
- Background build when a library is added, removed or updated: low priority (`nice`), waits a few seconds after the last change, one at a time, stops and restarts on a change, remembers which libraries each build is for.
- Download uploads only a matching build and still asks first; otherwise it builds as today.
- A failed build: Console line with Show the log, Console does not open by itself.
- Library definition gains `description` and per-version change notes (checkManifest, skill writes the notes).
- Libraries page: Update mark for a newer saved or shared version. Update shows the notes, with a closed-by-default list of instructions and settings added and removed.

**Done when**
- Adding a library starts a build that Download then reuses; removing it before Download never sends it to the board.
- An older saved copy shows the Update mark and its notes.
- Tests pass.
