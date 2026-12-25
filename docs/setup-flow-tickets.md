# Tickets for docs/setup-flow-design.md

Two tickets, built in this order. Each ends in its own pull request so the board change can be tested on real hardware before the flow change lands on top of it.

---

## Ticket 1: Boards with no board-specific code

**Goal:** the app and firmware know nothing about any particular board. Everything a board has comes from its board definition, as optional generic features.

**Do**
- Remove `editor/boards.json` and every per-board `[env:...]` section in `firmware/platformio.ini` (keep the shared `[env]` base). The helper generates the build env from the board definition's `pio` block.
- Remove all board-specific code in firmware and editor (for example `#ifdef BOARD_HELTEC_V3` battery code in `firmware/src/main.cpp`, hard-wired OLED handling). Re-express each as a generic optional feature.
- Board definition gains these optional features (checked by `editor/js/boardcheck.js`, used by the compiler, helper header generation and firmware):
  - friendly pin names, shown in the tag picker
  - inverted inputs and outputs
  - pull-up per pin
  - I2C expander I/O (PCF8574/8575, TCA9554/9555, MCP23017) whose pins become ordinary input and output tags, scanned every cycle
  - `network`: wifi and/or ethernet (W5500, LAN8720); none unless listed, never guessed from the chip; the app says plainly when a definition lists none
  - status LED: plain pin or RGB (WS2812)
  - OLED display
  - battery sense (ADC pin, optional enable pin, divider ratio)
  - `pio` build settings (required for building)
- First start with no board: picker shows "No board yet" with Add board... and Browse shared boards...; editing and Simulate work; Download and Run/Stop disabled.
- Edit board... works on every board. Save offers **This project only** (default, kept in the project file) or **Save as a new board** (kept on this computer).
- No compatibility handling for old definitions.
- Update the board definition skill (`skills/espladder-board-definition/SKILL.md`, `editor/js/skilltext.js`) to always write `network` and `pio` and describe every optional feature. Update the program-writer skill, tests, installer staging and stress tools that name Heltec boards.
- Do not add any boards to `registry/`; the owner does that.

**Done when**
- `grep -ri heltec` and `grep -r BOARD_` (other than generic ones) find nothing in editor, firmware or helper code.
- A board definition with an expander, inverted inputs, Ethernet and battery sense passes the check, shows its pins as tags, and generates a firmware build that compiles.
- Tests pass (note any that failed before the change).

---

## Ticket 2: Menus, top bar, setup flow, Console and libraries

**Goal:** setting up a new board feels like one flow without a setup screen.

**Do**
- Controller menu: remove Download, Run, Stop, Check connection, Compact the data table and download. Keep Restart controller..., Read program from controller..., forces items, Controller Properties....
- Top bar: Run/Stop button beside Download. Red ■ when running (click stops, with the existing confirm), green ▶ when stopped (click runs), grey and disabled with a tooltip when there is no board or the state is unknown. Icon only.
- The top-bar picker is the only place that sets the target board. Remove the Firmware card's Upload via. Connection card's Device address follows the picker. Discovery does not silently retarget.
- Download does whatever is missing: install espLadder on a blank USB board, then send WiFi details over USB if the board lists WiFi, then library firmware (USB and WiFi both; fix the USB route skipping `ensureLibFirmware`), then the program.
- Board problems go to the Console with a clickable fix ("No espLadder firmware on this board. Install it", "WiFi details not sent. Send WiFi over USB", "This board is missing library firmware. Build and upload"). The Console opens by itself only when the problem stopped something just asked for (Download, Run); otherwise only its count changes. No status line in Controller Properties.
- Required libraries are added automatically when a board is picked, marked "needed by this board" on the Libraries page; a library with custom code still asks first. Remove the "Not now" offer popup and `dismissedRequires`.
- Add a library: one list of libraries saved on this computer plus the registry, with Add your own... at the bottom. No libraries ship with the app.
- On screen, "manifest" becomes "library definition" everywhere (UI, Help, skill text where it talks to the user).
- After adding a library, say what happens next (settings, where its instructions are, next Download puts it on the board).

**Done when**
- From a blank board over USB: pick the port, press Download, and the app walks through firmware, WiFi and program with no other card visited.
- Tests pass; Help text and Getting started match the new flow.
