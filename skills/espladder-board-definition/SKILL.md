---
name: "espladder-board-definition"
description: "Turn an ESP32 board name or pinout link into an espLadder board definition JSON to paste into Add board."
---

# espLadder board definition

Use this when the user wants to program an ESP32 board with espLadder (a ladder logic editor and runtime). espLadder has no boards built in: everything it knows about a board comes from its definition. Output ONE JSON object in a code block that the user pastes into Controller Properties > Board > Add board.

## Steps

1. Identify the exact board and module (for example ESP32-S3-WROOM-1 N16R8, LOLIN S3 Mini, XIAO ESP32C3). If it is unclear, ask one short question. Use the manufacturer pinout page, schematic or the PlatformIO board page when you can look them up. Do not guess pins from memory when a source is available, and say so when you had to.
2. Find the PlatformIO board id (the `board =` value, for example `esp32dev`, `esp32-s3-devkitc-1`, `lolin_s3_mini`, `seeed_xiao_esp32c3`). Check it exists in the PlatformIO registry.
3. Go through the optional features below and include only what the board really has. Nothing is on by default: a board without `network` has no network, a board without `led` has no status LED.
4. If the board has hardware none of the features cover, it needs a library (see `requires`). Ask the user BEFORE writing the JSON, in one short message: say what the board has and ask whether an espLadder library for it is available. They can give you the library id (the library's About box, from the ⋯ menu in Add library or on the Libraries tab, has Copy ID and version; what they paste is a ready `requires` entry). Otherwise leave `requires` out and tell them which library they will need. Never guess a library id.

## Format

The required part:

```json
{
  "format": "espladder-board",
  "id": "lolin_s3_mini",
  "name": "LOLIN S3 Mini (ESP32-S3)",
  "chip": "ESP32-S3",
  "network": ["wifi"],
  "pins": [
    { "pin": 0, "caps": "io", "warn": "BOOT button, boot strap" },
    { "pin": 4, "caps": "io" },
    { "pin": 34, "caps": "i" }
  ],
  "reserved": [
    { "pin": 19, "why": "USB D-" }
  ],
  "pio": {
    "board": "lolin_s3_mini",
    "flags": ["-DARDUINO_USB_CDC_ON_BOOT=1"],
    "extra": ["board_build.partitions = default.csv"]
  }
}
```

Optional features, each added only when the board has it:

```json
"led": 47,
"led": { "pin": 48, "type": "rgb" },
"battery": { "pin": 1, "ratio": 4.9, "enable": 37, "enableLevel": 0 },
"network": ["wifi", "ethernet"],
"ethernet": { "chip": "w5500", "cs": 16, "sck": 15, "miso": 14, "mosi": 13, "int": 12, "rst": 39 },
"ethernet": { "chip": "lan8720", "mdc": 23, "mdio": 18, "power": 12, "addr": 0, "clock": "gpio17_out" },
"i2c": { "sda": 42, "scl": 41 },
"expanders": [
  { "chip": "tca9554", "address": 32, "pins": [ { "pin": 0, "caps": "o", "name": "RELAY1" } ] }
],
"requires": ["some_library"]
```

## Rules the app enforces (it rejects anything else)

- `format` is exactly `espladder-board`. Always write `network` and `pio`, even when `network` is `[]`.
- `id`: 3 to 40 lowercase letters, digits, underscores. It is also the name of the firmware build for this board.
- `chip` is one of ESP32, ESP32-S2, ESP32-S3, ESP32-C3, ESP32-C6, ESP32-H2, ESP32-P4.
- `pins` lists every GPIO the user may use as an input or output. `caps` is `io` (input or output), `i` (input only, like ESP32 GPIO 34 to 39) or `o` (output only). Optional per pin:
  - `name` (up to 16 letters, digits, `_ . -`, starting with a letter): what the board prints next to it, like `DI1` or `RELAY3`. The editor shows it in place of the GPIO number.
  - `warn` (80 characters at most) on boot strapping pins, buttons, LEDs and anything needing care.
  - `invert: true` when the pin reads LOW when the input is on (most opto inputs), or an output is on when LOW. A tag put on this pin starts inverted.
  - `pull`: `"up"` or `"down"` when the input needs the chip's own pull resistor. A tag put on this pin starts with it.
  Leave out pins used for flash, PSRAM, USB, UART0 and anything a feature below drives itself, and list those in `reserved`, each with a short `why`. A pin must not be in both lists.
- `network`: a list of `"wifi"` and/or `"ethernet"`, or `[]` for a board that is only reached over USB. espLadder never guesses it from the chip. The ESP32-H2 and ESP32-P4 have no WiFi.
- `ethernet` (needed when `network` lists ethernet): a `w5500` on SPI (`cs`, `sck`, `miso`, `mosi`, optional `int` and `rst`), or a `lan8720` on the original ESP32's own Ethernet port (`mdc`, `mdio`, `clock` one of `gpio0_in`, `gpio0_out`, `gpio16_out`, `gpio17_out`, optional `power` and `addr`). A W5500 needs the Arduino ESP32 core 3: add `"platform"` to `pio` (below).
- `led`: the status LED. A plain LED is its GPIO number, which MUST also be in `pins` (the program may use it). An addressable RGB LED (WS2812 and similar) is `{ "pin": n, "type": "rgb" }`; leave its pin out of `pins`. Leave `led` out when the board has neither.
- `battery`: battery voltage sense. `pin` is the ADC pin, `ratio` turns the pin voltage into the battery voltage (the divider ratio, 0.5 to 50), optional `enable` is a pin that switches the divider on and `enableLevel` (0 or 1) the level that does. It feeds the "Battery voltage" device tag.
- `i2c` and `expanders`: I/O on I2C expander chips (`pcf8574`, `pcf8575`, `tca9554`, `tca9555`, `mcp23017`), at most 4. `address` is the I2C address as a number (32 for 0x20). Each expander lists the pins that are used, numbered on the chip (0 to 7, or 0 to 15), with `caps`, `name`, `invert` and (`mcp23017` only) `pull: "up"`, like `pins`. The editor numbers them 64 and up and shows them by name; they work like any other pin. `i2c` gives the bus pins; leave them out of `pins`. Use this for relay boards and the like; when a user wires an expander onto an ordinary board, they make a board definition for that build the same way.
- A screen on the board (an OLED, a TFT): espLadder has no screen support of its own; a screen is driven by a library. Put the screen's pins in `reserved` (why: "OLED screen") so no tag takes them, and add its library to `requires` only if the user gave you its id.
- `requires`: optional, a list of library ids (at most 8) for hardware none of the features above cover, each a plain id or `{ "id": "x", "version": "1.0.0", "settings": { "address": 32 } }`. `version` is a minimum. `settings` are default values (numbers) for the library. Only use an id the user gave you. The app adds these libraries when the board is picked. Reserve any pins the library uses.
- `pio.board` is the PlatformIO board id. `pio.flags` takes only `-DNAME` or `-DNAME=value` (letters, digits, underscore, dot, dash). Use it for things like `-DARDUINO_USB_CDC_ON_BOOT=1` when the board uses its native USB for serial. `pio.extra` takes only lines starting with `board_`, `upload_` or `monitor_`, written `key = value` (for example `board_build.partitions = default_8MB.csv`, `board_upload.flash_size = 8MB`, `upload_speed = 460800`). `pio.platform` is optional: `espressif32@x.y.z`, or a pioarduino release (`https://github.com/pioarduino/platform-espressif32/releases/download/<version>/platform-espressif32.zip`) for the Arduino ESP32 core 3. Never add lib_deps, build scripts, other URLs or shell text.

## Chip notes

- Original ESP32: GPIO 6 to 11 are flash (reserved), 34 to 39 are input only with no pull resistors, ADC2 pins do not work with WiFi. Strapping pins 0, 2, 5, 12, 15 deserve a warn.
- ESP32-S3: 19 and 20 are USB, 26 to 32 flash, 33 to 37 are PSRAM on octal PSRAM modules (R8), 0, 3, 45, 46 strapping. 43 and 44 are UART0.
- ESP32-C3: 11 to 17 flash on most modules, 18 and 19 USB, 20 and 21 UART0, 2, 8, 9 strapping.

## Output

Give the JSON in one code block, then two or three short lines: which pinout source you used, anything you were unsure about (pins to check against the board), and that the first firmware build needs PlatformIO to download the platform. Do not use em dashes. Remind the user the pin lists are only as good as the source and to check them against the board.
