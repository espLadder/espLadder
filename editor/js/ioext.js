// JS mirror of firmware/src/ioext_core.h, used by Simulate and the tests. Keep the two in sync.
export class PulseSim {
  constructor(edge = 0, filterUs = 0) {
    this.edge = edge > 2 ? 2 : edge < 0 ? 0 : edge; this.filterUs = Math.max(0, filterUs);
    this.count = this.rises = 0; this.highUs = this.lowUs = this.periodUs = 0;
    this.lastRise = this.lastFall = this.lastAccept = 0; this.seenRise = this.seenFall = this.seenAny = false;
  }
  onEdge(level, nowUs) {
    nowUs = nowUs >>> 0;
    if (this.seenAny && this.filterUs && ((nowUs - this.lastAccept) >>> 0) < this.filterUs) return;
    this.seenAny = true; this.lastAccept = nowUs;
    if (level) {
      if (this.seenRise) this.periodUs = (nowUs - this.lastRise) >>> 0;
      if (this.seenFall) this.lowUs = (nowUs - this.lastFall) >>> 0;
      this.lastRise = nowUs; this.seenRise = true; this.rises = (this.rises + 1) >>> 0;
      if (this.edge !== 1) this.count = (this.count + 1) >>> 0;
    } else {
      if (this.seenRise) this.highUs = (nowUs - this.lastRise) >>> 0;
      this.lastFall = nowUs; this.seenFall = true;
      if (this.edge !== 0) this.count = (this.count + 1) >>> 0;
    }
  }
  hz(nowUs) {
    if (!this.seenRise || !this.periodUs) return 0;
    const since = ((nowUs >>> 0) - this.lastRise) >>> 0;
    if (since > 10000000) return 0;
    const p = since > this.periodUs ? since : this.periodUs;
    return Math.fround(1000000 / p);
  }
}
const scaleDuty = (v, top, bits) => (v <= 0 ? 0 : Math.floor((Math.min(v, top) * (2 ** bits - 1) + top / 2) / top));
export const ioxMvDuty = (mv, bits) => scaleDuty(mv | 0, 3300, bits);
export const ioxMvDac = (mv) => ioxMvDuty(mv, 8);
export const ioxPctDuty = (pct, bits) => scaleDuty(pct | 0, 100, bits);
export function ioxPwmBits(hz) {
  let b = 13;
  while (b > 1 && Math.floor(80000000 / 2 ** b) < hz) b--;
  return b;
}
