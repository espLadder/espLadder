// The OLED library definition as it was when espLadder had it built in (docs/later/oled-library.md). The glue tests use it
// as an ordinary library with a display (test/stubs has a U8g2 stand-in).
export const OLED_MANIFEST = {
  id: 'oled', name: 'OLED display (SSD1306)',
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
