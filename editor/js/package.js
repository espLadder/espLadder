// Program package format (LDR6), little endian. Keep in sync with firmware/src/ladder_vm.cpp.
//  0  "LDR6"
//  4  u8  version (6)
//  5  u8  reserved
//  6  u16 scanMs
//  8  u16 nSlots      data table slots in use
// 10  u16 nIn
// 12  u16 nOut
// 14  u16 nInit
// 16  u16 nProg
// 18  u16 codeLen
// 20  u16 nLib        library instances
// 22  u16 strLen      bytes of string constants
// 24  u16 nRetain     slot indices to save in NVS on the board
// 26  u16 retainPeriod  save period in seconds (0 = retain disabled)
// 28  u16 nAio        analog and pulse pins
// 30  entries:
//     nIn      * { u16 slot, u8 source, u8 index, u16 number, u8 mode (0 none,1 pullup,2 pulldown), u8 invert, u8 range, u8 flags }
//     nOut     * { u16 slot, u8 source, u8 index, u16 number, u8 mode (0), u8 invert, u8 range, u8 flags }
//     nAio     * { u16 slot, u8 source, u8 index, u16 number, u8 kind (1 analog in, 2 analog out, 3 pulse in, 4 pulse out), u8 flags, u8 range, u8 reserved, u32 param }
//              flags: bits 0-1 pull (0 none, 1 up, 2 down), bits 2-3 edge (0 rising, 1 falling, 2 both), bit 4 invert
//              param: pulse in noise filter (us), pulse out start frequency (Hz)
//     nInit    * { u16 slot, i32 value }          initial data table values (floats as raw bits)
//     nProg    * { u8 mode (0 scan,1 timer,2 start,3 call,4 off), u32 intervalMs, u16 offset, u16 length }
//     nLib     * { u8 nameLen, name bytes, u32 manifestHash, u8 nArgs, nArgs * i32 setting }
//     string constants (NUL terminated strings, operands refer to them by byte offset)
//     nRetain  * u16 slot index (slots to save and restore across power cycles via NVS)
//     code bytes (every program's routine, addressed by offset and length)
//     u32 crc32 (IEEE) of everything above
// What a pin entry means is in its source, never in the size of its number:
//     source 0  a pin of the board itself: number is the GPIO
//     source 1  a pin supplied by a library: index is the library instance (position in the nLib table), number is the channel
//     source 2  a device value about the board (inputs only): number is the device source id (model.js DEVICE_SOURCES)
// range selects one of the library pin's ranges (analog), flags are for later use. Both are 0 until a library pin needs them.
// Older formats (LDR3, LDR4, LDR5) are refused.

export const PKG_MAGIC = 'LDR6';
export const OLD_PACKAGE = 'This program is from an older espLadder. Download it again.';
export const MODE_CODE = { scan: 0, timer: 1, start: 2, call: 3, off: 4 };
export const SRC_BOARD = 0, SRC_LIB = 1, SRC_DEV = 2;
// What one program can hold. firmware/src/ladder_vm.h has the same numbers (test/run.js checks they agree).
// Every count in the package is a u16, so raising one of these needs no new package format.
export const LIB_CFG = 32;   // numbers one library instance can carry: settings and ranges (LVM_LIB_CFG)
export const AIO_RETAIN = 32;   // flags bit 5 of an analog or pulse input entry on a library pin: the tag has Retain (LVM_AIO_RETAIN)
export const IN_RETAIN = 1;   // flags bit 0 of an input entry: the tag has Retain (LVM_IN_RETAIN in ladder_vm.h)
export const LIMITS = { aio: 128, inputs: 256, outputs: 256, libs: 16, dev: 32, slots: 1024, inits: 512, retain: 256 };
const HDR = 30;

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function toHex(bytes) {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

export function fromHex(hex) {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

// progs: [{ mode: 'scan'|..., intervalMs, code: Uint8Array }]
// inputs, outputs: [{ bit, source, index, number, mode, invert, range, flags }] (range and flags default to 0)
// aios: analog and pulse pins [{ slot, source, index, number, kind, flags, range, param }]
// retains: array of slot indices (u16) to persist in NVS across power cycles
// retainPeriod: save period in seconds (0 = retain disabled)
export function buildPackage({ scanMs, nSlots, inputs, outputs, inits, progs, libs = [], strings = new Uint8Array(0), retains = [], retainPeriod = 0, aios = [] }) {
  const codeLen = progs.reduce((a, p) => a + p.code.length, 0);
  const enc = new TextEncoder();
  const libBytes = libs.reduce((a, l) => a + 1 + enc.encode(l.name).length + 4 + 1 + l.args.length * 4, 0);
  const n = HDR + inputs.length * 10 + outputs.length * 10 + aios.length * 14 + inits.length * 6 + progs.length * 9 + libBytes + strings.length + retains.length * 2 + codeLen + 4;
  const out = new Uint8Array(n);
  const dv = new DataView(out.buffer);
  out.set([0x4c, 0x44, 0x52, 0x36], 0); out[4] = 6; // LDR6
  dv.setUint16(6, scanMs, true);
  dv.setUint16(8, nSlots, true);
  dv.setUint16(10, inputs.length, true);
  dv.setUint16(12, outputs.length, true);
  dv.setUint16(14, inits.length, true);
  dv.setUint16(16, progs.length, true);
  dv.setUint16(18, codeLen, true);
  dv.setUint16(20, libs.length, true);
  dv.setUint16(22, strings.length, true);
  dv.setUint16(24, retains.length, true);
  dv.setUint16(26, retainPeriod, true);
  dv.setUint16(28, aios.length, true);
  let p = HDR;
  const putPin = (e) => {
    dv.setUint16(p, e.bit, true);
    out[p + 2] = e.source | 0; out[p + 3] = e.index | 0; dv.setUint16(p + 4, e.number, true);
    out[p + 6] = e.mode | 0; out[p + 7] = e.invert | 0; out[p + 8] = e.range | 0; out[p + 9] = e.flags | 0;
    p += 10;
  };
  for (const i of inputs) putPin(i);
  for (const o of outputs) putPin(o);
  for (const a of aios) {
    dv.setUint16(p, a.slot, true);
    out[p + 2] = a.source | 0; out[p + 3] = a.index | 0; dv.setUint16(p + 4, a.number, true);
    out[p + 6] = a.kind; out[p + 7] = a.flags | 0; out[p + 8] = a.range | 0; out[p + 9] = 0;
    dv.setUint32(p + 10, a.param >>> 0, true);
    p += 14;
  }
  for (const i of inits) {
    dv.setUint16(p, i.slot, true);
    dv.setInt32(p + 2, i.value | 0, true);
    p += 6;
  }
  let off = 0;
  for (const pr of progs) {
    out[p] = MODE_CODE[pr.mode] ?? 0;
    dv.setUint32(p + 1, pr.intervalMs >>> 0, true);
    dv.setUint16(p + 5, off, true);
    dv.setUint16(p + 7, pr.code.length, true);
    off += pr.code.length;
    p += 9;
  }
  for (const l of libs) {
    const nb = enc.encode(l.name);
    out[p++] = nb.length; out.set(nb, p); p += nb.length;
    dv.setUint32(p, l.hash >>> 0, true); p += 4;
    out[p++] = l.args.length;
    for (const a of l.args) { dv.setInt32(p, a | 0, true); p += 4; }
  }
  out.set(strings, p); p += strings.length;
  for (const s of retains) { dv.setUint16(p, s, true); p += 2; }
  for (const pr of progs) { out.set(pr.code, p); p += pr.code.length; }
  dv.setUint32(p, crc32(out.subarray(0, p)), true);
  return out;
}

export function parsePackage(bytes) {
  if (bytes.length < HDR) throw new Error('package too short');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (/^LDR[345]$/.test(magic)) throw new Error(OLD_PACKAGE);
  if (magic !== PKG_MAGIC || bytes[4] !== 6) throw new Error('bad magic');
  const crc = dv.getUint32(bytes.length - 4, true);
  if (crc !== crc32(bytes.subarray(0, bytes.length - 4))) throw new Error('bad crc');
  const scanMs = dv.getUint16(6, true), nSlots = dv.getUint16(8, true);
  const nIn = dv.getUint16(10, true), nOut = dv.getUint16(12, true), nInit = dv.getUint16(14, true), nProg = dv.getUint16(16, true);
  const nLib = dv.getUint16(20, true), strLen = dv.getUint16(22, true);
  const nRetain = dv.getUint16(24, true), retainPeriod = dv.getUint16(26, true), nAio = dv.getUint16(28, true);
  let p = HDR;
  const inputs = [], outputs = [], inits = [], progs = [], aios = [];
  const getPin = () => {
    const e = { bit: dv.getUint16(p, true), source: bytes[p + 2], index: bytes[p + 3], number: dv.getUint16(p + 4, true), mode: bytes[p + 6], invert: bytes[p + 7], range: bytes[p + 8], flags: bytes[p + 9] };
    p += 10;
    return e;
  };
  for (let i = 0; i < nIn; i++) inputs.push(getPin());
  for (let i = 0; i < nOut; i++) outputs.push(getPin());
  for (let i = 0; i < nAio; i++, p += 14) aios.push({ slot: dv.getUint16(p, true), source: bytes[p + 2], index: bytes[p + 3], number: dv.getUint16(p + 4, true), kind: bytes[p + 6], flags: bytes[p + 7], range: bytes[p + 8], param: dv.getUint32(p + 10, true) });
  for (let i = 0; i < nInit; i++, p += 6) inits.push({ slot: dv.getUint16(p, true), value: dv.getInt32(p + 2, true) });
  const modes = ['scan', 'timer', 'start', 'call', 'off'];
  const tbl = [];
  for (let i = 0; i < nProg; i++, p += 9) tbl.push({ mode: modes[bytes[p]] ?? 'off', intervalMs: dv.getUint32(p + 1, true), off: dv.getUint16(p + 5, true), len: dv.getUint16(p + 7, true) });
  const libs = [];
  for (let i = 0; i < nLib; i++) {
    const nl = bytes[p++];
    const name = new TextDecoder().decode(bytes.subarray(p, p + nl)); p += nl;
    const hash = dv.getUint32(p, true); p += 4;
    const na = bytes[p++], args = [];
    for (let k = 0; k < na; k++, p += 4) args.push(dv.getInt32(p, true));
    libs.push({ name, hash, args });
  }
  const strings = bytes.slice(p, p + strLen); p += strLen;
  const retains = [];
  for (let i = 0; i < nRetain; i++, p += 2) retains.push(dv.getUint16(p, true));
  for (const t of tbl) progs.push({ mode: t.mode, intervalMs: t.intervalMs, code: bytes.slice(p + t.off, p + t.off + t.len) });
  return { scanMs, nSlots, inputs, outputs, inits, progs, libs, strings, retains, retainPeriod, aios };
}
