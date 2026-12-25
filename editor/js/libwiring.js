// How the libraries are wired to each other (library definition "role" on a setting). Pure logic, no screens.
// Two libraries may use the same pin only when both give it the same role and that role is not cs (a chip select is always its own).
// The same SDA and SCL are one I2C bus; the same SCK, MISO and MOSI are one SPI bus. Returns plain error texts.
import { libPins, settingValue } from './libs.js';

// Buses the chip has: I2C 1 on the C3 and C6, 2 on the others. SPI 2 on the ESP32, S2 and S3, 1 on the others, one less with a W5500.
export const i2cBuses = (chip) => (chip === 'ESP32-C3' || chip === 'ESP32-C6' ? 1 : 2);
export const spiBuses = (chip, board) => (['ESP32', 'ESP32-S2', 'ESP32-S3'].includes(chip) ? 2 : 1) - (board?.ethernet?.chip === 'w5500' ? 1 : 0);

const I2C = ['sda', 'scl'], SPI = ['sck', 'miso', 'mosi'];

// The wires a library instance is wired to, by role: { sda: 42, scl: 41, ... } (a role with no pin set is left out).
export function wiresOf(inst, man) {
  const w = {};
  for (const { setting, pin } of libPins(inst, man)) if (setting.role && pin !== null) w[setting.role] = pin;
  return w;
}
const addressOf = (inst, man) => {
  const st = (man.settings || []).find((x) => x.role === 'address');
  return st ? settingValue(inst, st) : null;
};

export function checkWiring(project, board) {
  const bad = [];
  const items = [];
  for (const inst of project.libs || []) {
    const man = project.manifests?.[inst.id];
    if (!man) continue;
    const w = wiresOf(inst, man);
    if (I2C.some((r) => r in w) || SPI.some((r) => r in w)) items.push({ inst, man, w });
  }
  const group = (names, label) => {
    const ofKind = items.filter((x) => names.some((r) => r in x.w));
    // a bus is one set of wires: instances that share all of them
    const keyOf = (x) => names.map((r) => (r in x.w ? x.w[r] : '-')).join('/');
    const buses = new Map();
    for (const x of ofKind) { const k = keyOf(x); if (!buses.has(k)) buses.set(k, []); buses.get(k).push(x); }
    // one wire shared and the other not
    for (let i = 0; i < ofKind.length; i++) for (let j = i + 1; j < ofKind.length; j++) {
      const a = ofKind[i], b = ofKind[j];
      if (keyOf(a) === keyOf(b)) continue;
      const same = names.filter((r) => r in a.w && r in b.w && a.w[r] === b.w[r]);
      if (!same.length) continue;
      const other = names.filter((r) => !same.includes(r) && (r in a.w || r in b.w));
      bad.push(`${a.inst.name} and ${b.inst.name} share ${same.map((r) => r.toUpperCase()).join(' and ')} (pin ${same.map((r) => a.w[r]).join(', ')}) but not ${other.map((r) => r.toUpperCase()).join(' and ')}. ${label} wires are shared together or not at all.`);
    }
    // the same address twice on one bus
    for (const list of buses.values()) {
      const seen = new Map();
      for (const x of list) {
        const ad = addressOf(x.inst, x.man);
        if (ad === null) continue;
        if (seen.has(ad)) bad.push(`${seen.get(ad)} and ${x.inst.name} are both at address ${ad} on the same wires. Change one address.`);
        else seen.set(ad, x.inst.name);
      }
    }
    return buses.size;
  };
  const chip = board?.chip;
  const i2c = group(I2C, 'I2C');
  if (chip && i2c > i2cBuses(chip)) bad.push(`The ${chip} has ${i2cBuses(chip)} I2C bus${i2cBuses(chip) === 1 ? '' : 'es'}, and the libraries use ${i2c} different pairs of SDA and SCL. Put them on the same wires.`);
  const spi = group(SPI, 'SPI');
  if (chip && spi > spiBuses(chip, board)) bad.push(`The ${chip}${board?.ethernet?.chip === 'w5500' ? ' with its Ethernet chip' : ''} has ${spiBuses(chip, board)} SPI bus${spiBuses(chip, board) === 1 ? '' : 'es'} for libraries, and the libraries use ${spi}. Put them on the same wires.`);
  return bad;
}
