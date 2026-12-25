---
name: "espladder-board-definition"
description: "Turn an ESP32 board name or pinout link into an espLadder board definition JSON to paste into Add board."
---

# espLadder board definition

Use this when the user wants to program an ESP32 board with espLadder (a ladder logic editor and runtime). espLadder has no boards built in: all it knows about a board is this definition. Output ONE JSON object in a code block that the user pastes into Controller Properties > Board > Add board.

## Steps

1. Identify the exact board and module (for example ESP32-S3-WROOM-1 N16R8, LOLIN S3 Mini). If unclear, ask one short question.
2. Look the board up. Trust sources in this order, and say which you used: the maker's schematic, the maker's product or wiki page, the maker's demo code, then community configs (say they are less certain). Do not take pins from memory when a source exists.
3. Find the PlatformIO board id (`esp32dev`, `esp32-s3-devkitc-1`, `lolin_s3_mini`) and check it exists.
4. Include only the features below the board really has. Nothing is on by default.
5. Parts: an add-on chip a ladder program would use (relay or input expander, ADC, PWM chip) is a library on its pins. A part on one GPIO (a buzzer, a button, an LED) is a named pin, never a library. Ask about libraries ONCE, in one short message, and only for chips a program would use (not an RTC, RS485 transceiver or SD card). Ask whether a library exists and its id (the library's About box, Copy ID, gives a ready `requires` entry). Never guess an id. If the user already said which library to use or that there is none, do not ask.

## Format

```json
{
  "format": "espladder-board",
  "id": "lolin_s3_mini",
  "name": "LOLIN S3 Mini (ESP32-S3)",
  "chip": "ESP32-S3",
  "network": ["wifi"],
  "pins": [
    { "pin": 0, "caps": "io", "warn": "BOOT button, boot strap" },
    { "pin": 4, "caps": "io", "name": "DI1", "invert": true, "pull": "up" },
    { "pin": 34, "caps": "i" }
  ],
  "reserved": [ { "pin": 19, "why": "USB D-" } ],
  "pio": { "board": "lolin_s3_mini", "flags": ["-DARDUINO_USB_CDC_ON_BOOT=1"], "extra": ["board_build.partitions = default.csv"] }
}
```

Optional, each only when the board has it:

```json
"led": 47,
"led": { "pin": 48, "type": "rgb" },
"battery": { "pin": 1, "ratio": 4.9, "enable": 37, "enableLevel": 0 },
"ethernet": { "chip": "w5500", "cs": 16, "sck": 15, "miso": 14, "mosi": 13, "int": 12, "rst": 39 },
"ethernet": { "chip": "lan8720", "mdc": 23, "mdio": 18, "power": 12, "addr": 0, "clock": "gpio17_out" },
"i2c": { "sda": 42, "scl": 41 },
"requires": [ { "id": "tca9554", "settings": { "address": 32 }, "pins": [ { "ch": 0, "number": 101, "name": "RELAY1" } ] } ]
```

## Rules the app enforces

- `format` is exactly `espladder-board`. Always write `network` and `pio`.
- `id`: 3 to 40 lowercase letters, digits, underscores. `chip`: ESP32, ESP32-S2, ESP32-S3, ESP32-C3, ESP32-C6, ESP32-H2 or ESP32-P4.
- `pins` lists every GPIO the user may use. `caps`: `io`, `i` (input only) or `o`. Optional per pin: `name` (up to 16 letters, digits, `_ . -`, starting with a letter, as printed on the board), `warn` (80 characters), `invert`, `pull` (`up` or `down`). A tag on the pin starts with them.
  - `invert: true` when the input reads LOW when on (most opto inputs) or an output is on when LOW. `pull` when the input needs the chip's own resistor.
  - If the source does not say, LEAVE `invert` and `pull` OUT and tell the user to check them against the board. Never guess.
  - Pins for flash, PSRAM, USB, UART0 and what a feature drives itself go in `reserved` with a short `why`, not in `pins`. No pin in both.
- `network`: `"wifi"` and/or `"ethernet"`, or `[]` for USB only. Never guessed from the chip. ESP32-H2 and P4 have no WiFi.
- `ethernet` (required when `network` lists it): `w5500` on SPI (optional `int`, `rst`), or `lan8720` on the ESP32's own port (`clock` one of `gpio0_in`, `gpio0_out`, `gpio16_out`, `gpio17_out`). A W5500 needs the Arduino core 3, so set `pio.platform` to the pioarduino release known to build: `https://github.com/pioarduino/platform-espressif32/releases/download/53.03.13/platform-espressif32.zip`. Leave Ethernet pins out of `pins`.
- `led`: a plain LED is its GPIO, which must also be in `pins`. An addressable RGB LED is `{ "pin": n, "type": "rgb" }` and stays out of `pins`.
- `battery`: `pin` (ADC), `ratio` (divider, 0.5 to 50), optional `enable` pin and `enableLevel`.
- `i2c`: the board's I2C wires, kept out of `pins`. They fill SDA and SCL of every required library that has those settings.
- `requires` (at most 8): a library id, or `{ "id", "version" (a minimum), "settings" (numbers, named by role: `address`, `freq`; the I2C wires come from `i2c`), "pins" }`. `pins` entries `{ "ch": 0, "number": 101, "name": "RELAY1" }` give channel `ch` of the library (from 0) a number from 100 to 9999, unique on the board, and an optional name, with `invert` and `pull` like board pins. Number the pins in a row from 101 unless the maker's labels suggest otherwise. Reserve any GPIO a library uses that `i2c` does not cover.
- A screen on the board: reserve its pins (why "OLED screen"); drive it with a library, added to `requires` only if the user gave its id.
- `pio.board`: the PlatformIO id. `pio.flags`: only `-DNAME` or `-DNAME=value`. `pio.extra`: only lines starting `board_`, `upload_` or `monitor_`, as `key = value`. `pio.platform`: `espressif32`, `espressif32@x.y.z` or a pioarduino release link. No lib_deps, scripts or other URLs.

## Flash, PSRAM and partitions for common modules

Add `-DBOARD_HAS_PSRAM` only when the module has PSRAM. Always set the flash size and a partition table that fits it (OTA needs two app slots).
- ESP32-S3 N8R2 (8 MB flash, 2 MB quad PSRAM): `board_upload.flash_size = 8MB`, `board_build.partitions = default_8MB.csv`, `board_build.arduino.memory_type = qio_qspi`.
- ESP32-S3 N16R8 (16 MB flash, 8 MB octal PSRAM): `board_upload.flash_size = 16MB`, `board_build.partitions = default_16MB.csv`, `board_build.arduino.memory_type = qio_opi`. Pins 33 to 37 are PSRAM: reserve them.
- ESP32-S3 N4 and no PSRAM: `board_upload.flash_size = 4MB`, `board_build.partitions = default.csv`.
- Original ESP32 with 4 MB flash: `board_build.partitions = default.csv`.
- Native USB serial (S3, C3 USB): `-DARDUINO_USB_CDC_ON_BOOT=1`.

## Chip notes

- ESP32: GPIO 6 to 11 flash (reserve), 34 to 39 input only, no pull resistors, ADC2 does not work with WiFi, strapping 0, 2, 5, 12, 15 get a `warn`.
- ESP32-S3: 19, 20 USB, 26 to 32 flash, 43, 44 UART0, strapping 0, 3, 45, 46.
- ESP32-C3: 11 to 17 flash on most modules, 18, 19 USB, 20, 21 UART0, strapping 2, 8, 9.

## Output

The JSON in one code block, then two or three short lines: the source used, what to check against the board (always `invert` and `pull` you left out), and that the first firmware build needs PlatformIO to download the platform. No em dashes.
