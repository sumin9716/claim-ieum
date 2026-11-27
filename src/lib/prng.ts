/**
 * 시드 고정 난수 — 가상 데이터와 사진 열화가 실행할 때마다 똑같이 나오게 한다.
 * Math.random() 은 쓰지 않는다.
 */
export function hashSeed(text: string): number {
  // FNV-1a 32비트
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export class Rng {
  private state: number;

  constructor(seed: number | string) {
    this.state = (typeof seed === "string" ? hashSeed(seed) : seed) >>> 0;
  }

  /** 0 이상 1 미만 (mulberry32) */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** min 이상 max 이하 정수 */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** min 이상 max 미만 실수 */
  float(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }

  /** 금액을 unit 단위로 반올림한 min~max 사이 값 */
  amount(min: number, max: number, unit = 100): number {
    return Math.round(this.float(min, max) / unit) * unit;
  }

  /** 같은 시드에서 갈라져 나온 독립 난수열 */
  fork(label: string): Rng {
    return new Rng(hashSeed(`${this.state}:${label}`));
  }
}
