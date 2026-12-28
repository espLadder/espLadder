# espLadder

Ladder logic editor and runtime for ESP32. Tag based, Allen-Bradley instruction style.
The full getting started guide is inside the app: open it and click **Help**.

## Install and run
Run the setup file (`espLadder-Setup-<version>.exe` on Windows), or unzip the portable zip, or on a Mac open `espLadder.app` from the Mac zip.
Nothing else needs to be installed and there is no terminal. Double click espLadder and it opens in a window of its own at http://localhost:9091,
using the browser you already use (a plain browser tab if your default browser is not a Chromium one).
Writing ladder logic and downloading it to a board over WiFi needs nothing more. Building firmware and flashing over USB needs PlatformIO,
which the setup can install for you. Build the installers with `node tools/build_installer.mjs` (see CLAUDE.md, section Installer).
espLadder keeps itself up to date: **Help > Check for updates** says what is out and, on an installed Windows copy, fetches it,
checks it against the release's SHA-256 and installs it, closing and opening again by itself.
Updates can come from an https address or from a plain folder (a build's own `dist/installer`, a share, a synced folder), so new versions need not be published anywhere.
See CLAUDE.md, section Updating in place.

## Run from the source folder (developers)
1. Install Node 18+ (and VS Code with the PlatformIO extension if you want to build and flash firmware).
2. `node helper/serve.js`
3. Open http://localhost:9091

No install step, no dependencies.

Building the firmware from a fresh clone (the Firmware card's **Build and upload**, or `pio run` in `firmware/`) needs the library glue,
which the editor generates and git does not keep. Without it the build stops with `lib_glue.h: No such file or directory`.
For a build with no libraries, copy both files from `firmware/glue-example/` into `firmware/src/`:

```
cp firmware/glue-example/lib_glue.* firmware/src/
```

(on Windows: `copy firmware\glue-example\lib_glue.* firmware\src\`). If your program uses library instructions, press **Download** in the editor once
instead, which writes the glue that matches your libraries.

## Chips that add pins
The board's own pins are built in. Every add-on chip (relay or input expander, analog input, PWM) is a **library** that gives the program numbered pins, 100 and up, with optional names such as `RELAY1`. Tags use them like any other pin; a pin with several ranges (0 to 10 V, 4 to 20 mA) has a Range in Tag properties. A board definition can list the libraries it needs with their pins, so a board with relays works after you pick it. Write a library with the library definition skill (Help > skills).

## First time on a board
espLadder has no boards built in: each board is a board definition (pins, network, status LED, battery sense, I2C wires,
build settings). Write one with the board definition skill or take one from the shared boards.
1. Open **Controller > Controller Properties > Board**, press **Add board** and paste the definition (or **Browse shared boards**).
2. Connect the board by USB and pick its port in the list next to the Download button.
3. Press **Download**. It installs espLadder on a blank board, sends your WiFi login over the cable when the board
   definition lists WiFi, builds in any library code, then sends the program. Each step asks first.
4. Once the board is on WiFi it shows under WiFi devices in that list. The button next to Download runs (green) or stops (red) the program.

## Without hardware
- **Simulate** mode runs the compiled bytecode in the browser. Double-click the symbol of a contact or coil (double-tap on a touch screen) to toggle its bit. This works Online too, where a double-click on the tag name edits it.
- `node test/mock_device.js` starts a fake ESP32 on port 9092 for testing Download and Online mode (use `localhost:9092` as the device address).
- `node test/run.js` runs the compiler tests and the firmware VM cross-check (needs g++).

## Layout
See CLAUDE.md for architecture, formats, decisions and status. The getting started text lives in `editor/js/start.js`.
