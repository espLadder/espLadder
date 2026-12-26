# OLED library: reference for later

Saved on 2026-12-24 when espLadder's built-in OLED support was removed (docs/library-design.md). This is **not working code**: it is what the OLED looked like when it was built in, kept so the OLED library can be written later as an ordinary library definition.

## What it was
- The board definition had `"oled": { "sda": 17, "scl": 18, "rst": 21, "power": 36 }` (SSD1306 128x64 on I2C, rst and power optional, power LOW turns it on).
- The firmware created one `U8G2_SSD1306_128X64_NONAME_F_HW_I2C u8g2(U8G2_R0, OLED_RST, OLED_SCL, OLED_SDA)`, depended on `olikraus/U8g2@^2.35.0`, and drew a status screen every 250 ms unless the program used the OLED library.
- The built-in library definition (below) called that object directly. As an ordinary library it needs its own object, made from `sda`, `scl` and `rst` settings (`"type": "pin"`), plus a `deps` entry for U8g2.
- `OLED_STATUS` drew the firmware's status line (IP and run state); an ordinary library cannot reach that, so leave it out or ask the firmware for the address another way.

## The old library definition (editor/js/libs.js)
```js
export const OLED_MANIFEST = {
  id: 'oled', name: 'OLED display (SSD1306)', builtin: true,
  include: ['U8g2lib.h'], deps: [],
  preamble: 'extern U8G2_SSD1306_128X64_NONAME_F_HW_I2C u8g2;\nextern const char* lib_status_line();',
  settings: [],
  post: 'u8g2.sendBuffer();',
  functions: [
    { id: 'clear', name: 'OLED_CLEAR', label: 'Clear the screen', args: [], ret: null, code: 'u8g2.clearBuffer();' },
    { id: 'font', name: 'OLED_FONT', label: 'Text size (0 small, 1 medium, 2 large)', args: [{ name: 'size', type: 'int', default: '0' }], ret: null,
      code: 'u8g2.setFont(size >= 2 ? u8g2_font_10x20_tf : size == 1 ? u8g2_font_7x13_tf : u8g2_font_6x10_tf);' },
    { id: 'text', name: 'OLED_TEXT', label: 'Draw text', args: [{ name: 'x', type: 'int', default: '0' }, { name: 'y', type: 'int', default: '10' }, { name: 'text', type: 'string', default: '"Hello"' }], ret: null,
      code: 'u8g2.drawStr(x, y, text);' },
    { id: 'value', name: 'OLED_VALUE', label: 'Draw a number', args: [{ name: 'x', type: 'int', default: '0' }, { name: 'y', type: 'int', default: '10' }, { name: 'v', type: 'float', default: '' }, { name: 'decimals', type: 'int', default: '0' }], ret: null,
      code: 'char b[24]; snprintf(b, sizeof b, "%.*f", decimals < 0 ? 0 : decimals > 6 ? 6 : decimals, (double)v); u8g2.drawStr(x, y, b);' },
    { id: 'line', name: 'OLED_LINE', label: 'Draw a line', args: [{ name: 'x1', type: 'int', default: '0' }, { name: 'y1', type: 'int', default: '0' }, { name: 'x2', type: 'int', default: '127' }, { name: 'y2', type: 'int', default: '0' }], ret: null,
      code: 'u8g2.drawLine(x1, y1, x2, y2);' },
    { id: 'box', name: 'OLED_BOX', label: 'Draw a box (fill 1 = solid)', args: [{ name: 'x', type: 'int', default: '0' }, { name: 'y', type: 'int', default: '0' }, { name: 'w', type: 'int', default: '20' }, { name: 'h', type: 'int', default: '10' }, { name: 'fill', type: 'int', default: '0' }], ret: null,
      code: 'if (fill) u8g2.drawBox(x, y, w, h); else u8g2.drawFrame(x, y, w, h);' },
    { id: 'bar', name: 'OLED_BAR', label: 'Draw a progress bar', args: [{ name: 'x', type: 'int', default: '0' }, { name: 'y', type: 'int', default: '0' }, { name: 'w', type: 'int', default: '100' }, { name: 'h', type: 'int', default: '8' }, { name: 'v', type: 'float', default: '' }, { name: 'lo', type: 'float', default: '0' }, { name: 'hi', type: 'float', default: '100' }], ret: null,
      code: 'u8g2.drawFrame(x, y, w, h); float span = hi - lo; float f = span != 0 ? (v - lo) / span : 0; if (f < 0) f = 0; if (f > 1) f = 1; int fw = (int)((w - 4) * f); if (fw > 0) u8g2.drawBox(x + 2, y + 2, fw, h - 4 > 0 ? h - 4 : 1);' },
    { id: 'status', name: 'OLED_STATUS', label: 'Draw the status line (IP and run state)', args: [{ name: 'x', type: 'int', default: '0' }, { name: 'y', type: 'int', default: '10' }], ret: null,
      code: 'u8g2.drawStr(x, y, lib_status_line());' },
    { id: 'contrast', name: 'OLED_CONTRAST', label: 'Brightness 0 to 255', args: [{ name: 'level', type: 'int', default: '255' }], ret: null, code: 'u8g2.setContrast(level);' },
  ],
};
```

## The old firmware status screen (firmware/src/main.cpp)
```cpp
// ---------- display ----------
#if BOARD_HAS_OLED
static void drawLines(const char* a, const char* b, const char* c, const char* d, const char* e) {
  u8g2.clearBuffer();
  u8g2.setFont(u8g2_font_6x10_tf);
  u8g2.drawStr(0, 10, a); u8g2.drawStr(0, 22, b); u8g2.drawStr(0, 34, c); u8g2.drawStr(0, 46, d); u8g2.drawStr(0, 58, e);
  u8g2.sendBuffer();
}
#else
static void drawLines(const char*, const char*, const char*, const char*, const char*) {}
#endif
static bool progUsesOled() {
  if (!progValid) return false;
  for (int i = 0; i < prog.nLib; i++) if (strcmp(prog.lib[i].name, "oled") == 0) return true;
  return false;
}
static void drawStatus() {
  // FORCED is shown next to the run state, like a controller front panel, so nobody misses a force in the field.
  const char* fstr = (forcesOn && nForces) ? " FORCED" : "";
  snprintf(statusLine, sizeof statusLine, "%s %s%s", ipString().c_str(), !progValid ? "NOPROG" : running ? "RUN" : "STOP", fstr);
  if (progUsesOled()) return;  // the program draws the screen itself
  char l1[32], l2[32], l3[32], l4[32], l5[32];
  snprintf(l1, sizeof l1, "espLadder %s%s", FW_VERSION, apMode ? " AP" : "");
  snprintf(l2, sizeof l2, "%s", ipString().c_str());
  if (fstr[0]) snprintf(l3, sizeof l3, "%s FORCED %d", !progValid ? "NOPROG" : running ? "RUN" : "STOP", nForces);
  else snprintf(l3, sizeof l3, "%s %luus (max %lu)", !progValid ? "NOPROG" : running ? "RUN" : "STOP", (unsigned long)scanUs, (unsigned long)scanMaxUs);
  // First 16 mapped inputs and outputs, in tag order
  char in[17], out[17];
  for (int i = 0; i < 16; i++) {
    in[i] = i < prog.nIn ? (dt[prog.in[i].slot] ? '#' : '.') : ' ';
    out[i] = i < prog.nOut ? (dt[prog.out[i].slot] ? '#' : '.') : ' ';
  }
  in[16] = out[16] = 0;
  snprintf(l4, sizeof l4, "I %s", in);
  snprintf(l5, sizeof l5, "O %s", out);
  drawLines(l1, l2, l3, l4, l5);
}
```
Setup:
```cpp
#ifdef OLED_POWER_PIN
  pinMode(OLED_POWER_PIN, OUTPUT);
  digitalWrite(OLED_POWER_PIN, LOW);  // power the OLED
  delay(50);
#endif
  u8g2.begin();
```

## Board definition lines (editor/js/boardcheck.js)
```js
//   "oled": { "sda": 17, "scl": 18, "rst": 21, "power": 36 },   // SSD1306 128x64 on I2C; rst and power optional (power LOW turns it on)
  // OLED
  let oled = null;
  if (def.oled !== null && def.oled !== undefined) {
    const o = def.oled;
    if (typeof o !== 'object' || Array.isArray(o)) e('"oled" must be { sda, scl } (rst and power optional), or left out');
      oled = {};
      for (const k of ['sda', 'scl']) if (!isPin(o[k])) e(`"oled.${k}" must be a GPIO number`); else oled[k] = o[k];
      for (const k of ['rst', 'power']) if (o[k] !== undefined && o[k] !== null) { if (!isPin(o[k])) e(`"oled.${k}" must be a GPIO number`); else oled[k] = o[k]; }
        if (oled && (oled.sda !== bus.sda || oled.scl !== bus.scl)) e('the OLED and the expanders must be on the same I2C pins');
    oled,
  if (!out.oled) delete out.oled;
  const o = b.oled;
  d('BOARD_HAS_OLED', o ? 1 : 0);
  if (o) { d('OLED_SDA', o.sda); d('OLED_SCL', o.scl); d('OLED_RST', o.rst ?? 'U8X8_PIN_NONE'); if (o.power !== undefined) d('OLED_POWER_PIN', o.power); }
  const oledDep = b.oled ? `lib_deps =\n    \${env.lib_deps}\n    olikraus/U8g2@^2.35.0\n` : '';
${b.pio.extra.map((x) => x + '\n').join('')}${oledDep}build_flags =
```
