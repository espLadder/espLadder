# Setup flow, boards and libraries: design

Settled in a grilling session on 2026-12-24. Build from this. Each "Decided" line is the owner's call; do not reopen it without asking.

## Why
The app already looks like an app (own window, styled dialogs, real menu bar). What is clunky is the flow of setting up a new board: about eight steps over four places, an order that matters but is never stated, the same setting in several places, and three ways into firmware. Boards and libraries also lean on things built into the app, which makes a new board with quirks hard to describe.

## Principles
- **No board-specific code anywhere.** Not in the editor, not in the firmware, not in `platformio.ini`. Anything a board has is an optional, generic feature in its board definition.
- **Nothing on by default.** A board has a feature only if its definition lists it.
- **Keep the menus as they are.** No setup wizard, no new setup screen.
- **One place per setting.**

## Controller menu and top bar
- Controller menu drops **Download, Run, Stop, Check connection** and **Compact the data table and download**. It keeps: Restart controller..., Read program from controller..., the forces items (Forces enabled, Force list..., Remove all forces), **Controller Properties...**.
  - Compact and download already lives under the data table meter on Controller Tags; that stays the only place.
  - Checking a connection by hand stays on the Connection card in Controller Properties.
- The top bar gets a **Run/Stop button** beside the existing Download button, next to the picker.
  - Board running: red ■. Click stops the program, after the same confirmation Stop asks today.
  - Board stopped: green ▶. Click runs the program.
  - No board or state unknown: grey, disabled, tooltip says why.
  - Icon only, no "Running"/"Stopped" word.
- The **top-bar picker is the only place that picks which board you are talking to.** The Firmware card's "Upload via" goes. The Connection card's Device address shows what the picker chose instead of being a second setting. Discovery must not silently change the target behind the user's back.

## Setup flow
- **Download does whatever is missing**, in order:
  1. Blank board over USB (no espLadder firmware answers): offer to build and upload espLadder.
  2. No WiFi login on the board and the board definition lists WiFi: ask for the WiFi details and send them over USB.
  3. Library code the board does not have: offer the firmware build, **over USB as well as WiFi** (today USB skips this check: `ensureLibFirmware` is not called on the USB route, `app.js` downloadNow).
  4. Then the program download.
- The Firmware card stays for building by hand and exporting a .bin. It is no longer a required step.
- **No status line in Controller Properties.** Board problems go to the **Console** when they happen, each ending with a clickable fix, for example: "No espLadder firmware on this board. **Install it**", "WiFi details not sent. **Send WiFi over USB**", "This board is missing library firmware. **Build and upload**".
- The Console **opens by itself only when the problem stopped something the user just did** (Download, Run). Otherwise it only shows its count.
- **A board's required libraries are added automatically** when the board is picked, each marked "needed by this board" on the Libraries page. A library with custom code still asks first (the existing review warning). They go onto the board with the next Download (above). No dismissable "Not now" popup any more.

## Boards
- **No built-in boards.** `editor/boards.json` goes, and so do the per-board `[env:...]` sections in `firmware/platformio.ini`; only the shared `[env]` base stays. The owner moves the old built-in boards into the GitHub registry by hand. Do not add them to `registry/`.
- **First start with no board:** the picker says "No board yet", with Add board... and Browse shared boards... right there. Editing and Simulate work; Download (and Run/Stop) are disabled until a board is picked.
- **Board definition features, all optional:**
  - pins and reserved pins (with the reason), in three groups (below)
  - friendly names (DI1, RO3) that show in the tag picker
  - inverted inputs and outputs (active low)
  - pull-up per pin
  - ~~I2C expander I/O~~ replaced: expander chips are libraries that supply pins (docs/library-design.md, Pins from a library)
  - network: WiFi and/or Ethernet (W5500, LAN8720). **None unless listed.** The app never guesses from the chip. If a definition lists no network, the app says so plainly ("This board's definition lists no network").
  - status LED: a plain pin or an RGB LED on one data pin (WS2812), with `"order": "rgb"` when the light has red and green swapped
  - OLED display
  - battery sense: ADC pin, optional enable pin, divider ratio (replaces the Heltec V3 `#ifdef BOARD_HELTEC_V3` code in `firmware/src/main.cpp`)
  - build settings: the `pio` block (PlatformIO board, flags, extra lines). Every board carries its own.
  - required libraries (`requires`), as today, for anything outside this list
- **Three groups of pins.** Every GPIO is in one of three groups, and the definition names no chips. A pin an espLadder feature uses (Ethernet, I2C wires, RGB light, battery) is written once, in the feature: the app works out what it blocks, and it is in neither `pins` nor `reserved`. A pin that would break the board (flash, PSRAM, USB, UART0) is `reserved`. Everything else is in `pins`, with a `name` and a short `warn` when a part is wired to it (RS485, a clock interrupt, a card slot). A library may use the board's I2C wires for the setting with that role, and the RGB light's pin; a tag may not.
- **The light is espLadder's until the program uses its pin.** Green running, amber stopped, red with forces on, dim blue with no program. As soon as a tag or a library setting uses the pin, espLadder leaves it alone; the colors come back when the program stops using it. No setting.
- An expander wired onto an ordinary board is a library the user adds; it needs no board definition of its own (docs/library-design.md, Pins from a library).
- **Edit board... works on every board.** Saving offers **This project only** (default: a one-off kept inside the project file, the board list on this computer is untouched) or **Save as a new board** (kept on this computer, shows in the board list, can go to the registry later).
- **No compatibility handling** for board definitions written before these fields existed. One without a network has no network; the owner edits and reprograms.
- The board definition skill (`skills/espladder-board-definition`, `editor/js/skilltext.js`) always writes `network` and `pio`, and describes every optional feature.

## Libraries
- **No libraries ship with the app**, same rule as boards.
- **Add a library** shows one list: libraries saved on this computer plus the registry (when it is published), with **Add your own...** at the bottom for the AI-and-paste route.
- On screen, **"manifest" becomes "library definition"**, matching "board definition".
- After adding, say what happens next: where its settings are, that its instructions are under Library in the insert bar, and that the next Download puts it on the board.

## Not now
- Publishing the registry (no other users yet).
- A native Mac window (the Chromium app window is fine).
- Installer and Windows polish.
