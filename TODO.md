# TODO - espLadder
_Last updated: 2026-12-28_

## In Progress
<!-- Claude manages this section -->

## Up Next
- **Everything over USB (branch usb-everywhere, firmware 0.6.0), still to try:** the WiFi login over USB on a real board (type a login, then see `joined`); MQTT to a broker while Online over USB; a board with a UART USB chip (CP2102, CH340) and a C3 or C6 (these only compile); Windows; and a look at the board form, Forces entry, Preferences folder, label spacing and Console clearing on screen.
- **Libraries tickets 6 to 11 on the real Waveshare ESP32-S3-POE-ETH-8DI-8RO** (PR 11, firmware not flashed by Claude). Nothing below has run on a board. In order:
  1. Blank board on USB. Paste `test/fixtures/waveshare_s3_poe_8di_8ro.json` in Add board (it adds `tca9554` with RO1 to RO8 on 101 to 108). Download. Make a BOOL output tag on RO1, Download again, toggle it: the relay clicks. **Power the board off and on: no relay may move at power-up.** (This is the bug the old built-in code had; `tca9554` writes the outputs off before it enables them.)
  2. Inputs: tags on DI1 to DI8, check each follows its opto input. The board definition's `invert` and `pull` for them came from a community ESPHome config, not from Waveshare: check them. Also check the relays are not inverted.
  3. Ethernet (W5500 on 16, 15, 14, 13, 12, reset on 39): the board gets an address and the editor finds it. The reset pin 39 is from Waveshare's demo code, not the schematic: if the chip is not found, take it out of `ethernet` and try again.
  4. Pull an I2C wire while running: the Console says the chip is not answering, the scan time stays the same, the relays hold what the chip holds, a tag with Retain keeps its value. Plug it back: "is back" and the outputs are written again. Also add the device tag "IO1 answering".
  5. Retain on an input tag: change it, wait 15 minutes (or power cycle after the change) and see it restored; check the flash is not written more often.
  6. Analog: add the `ads1115` and `pca9685` libraries from `test/fixtures/libs/` on the free I2C wires (they are written from the data sheets and only tested against fakes), check the unit beside the value, a range change with a plain Download, and that the scan time does not grow with the ADS1115 (it runs in the background).
  7. Look at the real I2C timeout (Wire default) with the wire pulled: how long one failed transfer takes in the scan before the chip counts as lost (3 failures).
  8. Status light: green while running (red only while forces are on), amber when stopped, dim blue with no program. The board has `"order": "rgb"` (Waveshare's demo swaps red and green): if green shows as red, take the order out of the board.
  9. Add the `rgbled` library (`test/fixtures/libs/rgbled.json`) on pin 38 (the picker offers it as "RGB light"): tags on its 3 pins make the light follow them, and the status colors come back when the library is removed (a plain Download). Also add a second I2C chip, such as the `ads1115`, on the board's own wires 42 and 41: it is accepted.
- SPI libraries: the editor checks SPI wiring, but the firmware has no SPI bus for libraries yet. It comes with the first library that needs one.
- Libraries Tickets 4 and 5: on the Mac, add a library with a pin (the form), let the background build finish (the Console says so), then Download: the firmware step should only upload. The successful background build was only covered by a unit test with a fake process: PlatformIO's registry is blocked in the cloud session, so the real background build there failed (which did test the failure line and Show the log). Check it stays out of the way while you work (it runs under nice).
- Libraries Ticket 3 (firmware 0.4.0): try analog in/out and pulse in/out tags on a real board (DAC on ESP32 25/26, PWM elsewhere, pulse in counting with FREQ/WIDTH, pulse out with FREQ changed while running). Only compiled for four test definitions on core 3 and covered by host tests of the pulse/scaling math; the core 2 ledc branch is not compiled here. The firmware no longer drives an OLED: boards with a screen need it as a library (docs/later/oled-library.md).
- Owner: add the old built-in boards (now test/fixtures/boards.json, in the new format) to the GitHub registry by hand. espLadder has none built in any more.
- Setup flow (docs/setup-flow-design.md, branch claude/admiring-sagan-f420ps), firmware 0.3.0: try on real hardware. Only compiled for four test board definitions on Arduino ESP32 core 3 (pioarduino 3.2.1); the core 2 branches (default platform espressif32, LAN8720 on core 2, neopixelWrite) were not compiled here because the PlatformIO registry is blocked in the cloud session. Untested on a board:
  - blank board on USB: Download offers to install espLadder, then WiFi over USB, then the program
  - Run/Stop button beside Download, over WiFi and over USB (new ESPLADDER-INFO / ESPLADDER-RUN serial lines)
  - I2C chip pins (TCA9554/9555, PCF8574/8575, MCP23017), W5500 and LAN8720 Ethernet, RGB status LED, battery sense
  - Edit board, Save for this project only / Save as a new board
- Flash firmware 0.2.27 over USB to a real board, pick its USB port beside Download (Chrome/Edge window), press Download, then check the program runs. Tested only against a fake serial port and a clean compile for heltec_v3.
- Flash firmware 0.2.26 to a real board and try Network > Send WiFi over USB (a CP2102 board like the Heltec V3 may reset when the port opens; the editor repeats the line while it boots). Not covered by tests beyond a fake port.
- Flash firmware 0.2.25 to a real board and try double-click toggle Online on a memory bit and an output (not covered by tests: only the mock board and the firmware source text are).
- Install espLadder once (dist/installer/espLadder-Setup-0.1.0.exe) so the update button has something to act
  on: a copy run from the source folder can only be updated with git pull. Build a fresh one first, the one on
  disk predates the app window and the update feature.
- Flash firmware 0.2.20 to a real board, Download, then Controller > Read program from controller (expect "compiles to exactly the program the board is running").
- Owner: try the Windows installer and portable zip (see CLAUDE.md "Installer"), and a Mac if one is at hand

## Backlog
- desktop-feel-study.md (2026-10-24, project root, untracked): no favicon anywhere, so the app window's
  taskbar/title-bar icon is probably Chromium's generic one, not espLadder's (cheap fix, art already exists);
  window title never changes with the open project; exports (hex dump, firmware .bin) still use the browser
  download mechanism instead of showSaveFilePicker like Save/Save As do; no file association for
  .ladder.json (real decision needed, Windows associates by last extension which is plain .json); confirm
  whether the Setup.exe/portable zip is actually what gets double-clicked day to day yet, since none of the
  window/tray polish applies when running via `node helper/serve.js` + a bookmarked tab.
- The rest of wording-review.md (9 judgement calls, a 13-row table of terms used two ways). The file is at the
  project root and is untracked.
- Still open from ui-review.md: rungs and instructions have no keyboard way to be picked except Up/Down once
  something is selected (the rung number strip is an SVG); the first-run lone-board auto pick (the editor points
  at the only espLadder board it finds) is by design, the Download and Stop dialogs now name the board.
- Dead UI code: index.html #props is permanently hidden, so renderProps(), moveButtons() and the devrun /
  devstop / wifi branches of onDeviceClick can never run. Delete or revive.
- Rebuild a project from bytecode for boards that have no stored copy (option a, not chosen).
- Code signing certificate for the Windows installer (SmartScreen warning until then)
- Mac: signing and notarization, a .dmg (needs a Mac)
- Optional wording change in the helper's "PlatformIO not found" message (points at pip), owner's call

## Done
- 2026-12-28: Everything over USB, tried on the real Waveshare ESP32-S3-POE-ETH-8DI-8RO: Download, Online, live values, set, forces, trends, project copy, a download that keeps values, the TP pulse timer (200 ms was 20 scans, relay 1 followed). Faults found and fixed there: a restart loop with Ethernet and no cable (`NETWORK_EVENTS_MUTEX`), the helper restarting the board each time it opened the port (RTS must drop before DTR), requests giving up before the board had started, about one write in three stalling in the core's USB send buffer (`usbKick`), and new C3 and C6 boards not building.
- 2026-11-22: USB download and Send WiFi over USB now go through the helper's serial bridge (helper/serialbridge.py with PlatformIO's pyserial, editor/js/helperserial.js) instead of Web Serial, so they work in Safari, Firefox and an app window. Web Serial stays as the fallback when there is no helper. Needs testing with a real board on Mac and Windows. Next: a native app window (WKWebView on Mac, WebView2 on Windows) in place of the browser.
- 2026-10-31: Download now honours the USB choice beside it. Before, only firmware flashing used USB and every program went over WiFi. With a USB port picked, Download sends the program through the cable (Web Serial, firmware 0.2.27, one acknowledged chunk at a time); the pick is remembered across reloads; Online mode stays on WiFi.
- 2026-10-29: Send WiFi over USB (Controller Properties, Network card): the board reads a one-line ESPLADDER-WIFI command on its USB serial port and saves the router login, restarting to join it. Editor side uses Web Serial (Chrome/Edge on localhost). Firmware 0.2.26. Compiles for heltec_v3; the serial path itself is tested only against a fake port.
- 2026-10-29: Double-click on a contact or coil toggles its bit in Simulate and Online (a force that lets go at once); single-click in Simulate no longer toggles; Edit mode double-click no longer edits (right-click Edit tag / Edit parameters, or click the name of a selected instruction). Online uses new POST /api/set, firmware 0.2.25; inputs and device tags are refused Online (a pin overwrites them every scan).
- 2026-10-29: Stable tag slots branch (claude/stable-tag-slots) tested in the app (rename, delete, delete then add,
  Compact, forces, retain, garage project in sync) and main merged into it (MQTT status device tags, license).
  Branch is ready to merge to main. A pull-up input reading 1 with nothing wired was expected, not a bug.
- 2026-10-22: Fixed the UI review (ui-review.md, 21 findings). One set of dialog manners (focus goes in, Tab stays
  inside, Enter presses the default, focus goes back, Help closes on Escape, a click outside no longer throws
  away pasted text); the menu bar behaves like one (hover switches, arrows, shortcut column, Ctrl+O, Ctrl+Shift+S,
  Ctrl+A); every native confirm and prompt is a styled dialog (askDialog); Undo is saved; Save writes back to the
  file; copy, cut and paste work on one instruction; Controller Tags can be tabbed through and Escape reverts a
  cell; Tab skips nothing in the timer popup and the Console no longer pops up over a new instruction; deleting a
  used tag or a program, Stop, and the master force switch on a live board ask first; one download at a time.
- 2026-10-22: Fixed two keyboard bugs found by a UI review. Enter on a focused Cancel in the Download dialog
  used to send the program to the board; it now presses the button you are actually on. Keystrokes no longer
  reach the program behind an open dialog (Delete used to empty the selected rung). Also applied 45 wording
  fixes: text that pointed at buttons and cards that no longer exist, one thing called two names, and setup
  advice that assumed a terminal.
- 2026-10-22: Help > Check for updates, and an update that installs itself. The app looks once a day (nothing is
  downloaded), the button shows what is out, and on Windows it fetches the new setup, checks its SHA-256 and
  installs it, closing and reopening by itself. Portable, Mac and source copies are told where to get it.
  Nothing has to be published: the update source can be a FOLDER (point it at this project's dist/installer and
  the build output is the release channel), set in that window under "Where updates come from".
- 2026-10-22: espLadder opens in a window of its own (no address bar, no tabs, own taskbar icon) instead of a
  browser tab, using the browser you already use so nothing the editor remembered is lost. Falls back to a plain
  tab when the default browser is not a Chromium one. Electron was considered for this and turned down.
- 2026-10-21: A manifest can carry its own library source in a "files" block; the app writes it into the firmware
  lib folder itself, shows that folder on the Libraries page with an Open folder button, and the library manifest
  skill no longer tells anyone to copy folders by hand. Helper ver 7.
- 2026-10-21 FIXED, it broke every firmware build: src/lib_glue.example.cpp defined the same functions as the
  generated src/lib_glue.cpp, so the link failed with duplicate symbols as soon as the editor had written a glue
  (which is always). The example glue moved to firmware/glue-example/ and two tests now guard it.
- Read a program back from a board: board keeps the project (firmware 0.2.20), Read program from controller, recovered mark, File > Import and Export submenu (2026-10-20).
- 2026-10-20: Installer build (tools/build_installer.mjs): Windows setup .exe, Windows portable zip, Mac zips (arm64, x64), tests in test/installer_test.mjs
