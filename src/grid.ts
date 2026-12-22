/**
 * Typed-array world state, deterministic PRNG, and stroke painting primitives.
 * Zero DOM dependencies.
 */

import {
  AMBIENT_TEMP_C,
  MaterialId,
  clampTemp,
  getMaterial,
  isValidMaterialId,
} from './materials.js';

export const DEFAULT_WIDTH = 480;
export const DEFAULT_HEIGHT = 320;
export const DEFAULT_SEED = 0x51a7d1ab;

export interface RawGridState {
  readonly width: number;
  readonly height: number;
  readonly tick: number;
  readonly material: Uint8Array;
  readonly temp: Int16Array;
  readonly life: Uint16Array;
  readonly colorVar: Uint8Array;
  readonly velY?: Int8Array;
}

export class Grid {
  readonly width: number;
  readonly height: number;
  readonly size: number;

  material: Uint8Array;
  temp: Int16Array;
  /** Scratch buffer used during thermal diffusion so heat updates symmetrically. */
  tempScratch: Int16Array;
  life: Uint16Array;
  colorVar: Uint8Array;
  /** Per-cell falling speed (in cells/tick, clamped) for realistic gravity acceleration. */
  velY: Int8Array;
  /** Stamp buffer: cell holds `stepStamp` when already moved in the current tick. */
  updated: Uint8Array;

  tick = 0;
  stepStamp = 0;
  rngState: number;

  constructor(width = DEFAULT_WIDTH, height = DEFAULT_HEIGHT, seed = DEFAULT_SEED) {
    if (!Number.isInteger(width) || width < 4 || width > 1024) {
      throw new RangeError(`Invalid grid width: ${width}`);
    }
    if (!Number.isInteger(height) || height < 4 || height > 1024) {
      throw new RangeError(`Invalid grid height: ${height}`);
    }

    this.width = width;
    this.height = height;
    this.size = width * height;

    this.material = new Uint8Array(this.size);
    this.temp = new Int16Array(this.size);
    this.tempScratch = new Int16Array(this.size);
    this.life = new Uint16Array(this.size);
    this.colorVar = new Uint8Array(this.size);
    this.velY = new Int8Array(this.size);
    this.updated = new Uint8Array(this.size);
    this.rngState = seed >>> 0 || DEFAULT_SEED;

    this.clear();
  }

  /** Fast deterministic xorshift32 returning an unsigned 32-bit integer. */
  nextUint32(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState;
  }

  /** Uniform random float in [0, 1). */
  rand(): number {
    return this.nextUint32() / 0x100000000;
  }

  /** Random integer in [0, maxExclusive). */
  randInt(maxExclusive: number): number {
    if (maxExclusive <= 1) return 0;
    return this.nextUint32() % maxExclusive;
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && x < this.width && y >= 0 && y < this.height;
  }

  index(x: number, y: number): number {
    return y * this.width + x;
  }

  getMaterial(x: number, y: number): MaterialId {
    if (!this.inBounds(x, y)) return MaterialId.Empty;
    return this.material[this.index(x, y)] as MaterialId;
  }

  getTemp(x: number, y: number): number {
    if (!this.inBounds(x, y)) return AMBIENT_TEMP_C;
    return this.temp[this.index(x, y)] ?? AMBIENT_TEMP_C;
  }

  setCell(x: number, y: number, id: MaterialId, tempOverride?: number): void {
    if (!this.inBounds(x, y) || !isValidMaterialId(id)) return;
    this.setIndex(this.index(x, y), id, tempOverride);
  }

  setIndex(i: number, id: MaterialId, tempOverride?: number): void {
    const def = getMaterial(id);
    this.material[i] = id;
    this.temp[i] = tempOverride !== undefined ? clampTemp(tempOverride) : def.baseTemp;
    this.life[i] =
      def.baseLife > 0 ? def.baseLife + (def.lifeJitter > 0 ? this.randInt(def.lifeJitter) : 0) : 0;
    this.colorVar[i] = this.nextUint32() & 0xff;
    this.velY[i] = 0;
  }

  swapIndices(a: number, b: number): void {
    const matA = this.material[a] ?? MaterialId.Empty;
    this.material[a] = this.material[b] ?? MaterialId.Empty;
    this.material[b] = matA;

    const tempA = this.temp[a] ?? AMBIENT_TEMP_C;
    this.temp[a] = this.temp[b] ?? AMBIENT_TEMP_C;
    this.temp[b] = tempA;

    const lifeA = this.life[a] ?? 0;
    this.life[a] = this.life[b] ?? 0;
    this.life[b] = lifeA;

    const varA = this.colorVar[a] ?? 0;
    this.colorVar[a] = this.colorVar[b] ?? 0;
    this.colorVar[b] = varA;

    const velA = this.velY[a] ?? 0;
    this.velY[a] = this.velY[b] ?? 0;
    this.velY[b] = velA;

    this.updated[a] = this.stepStamp;
    this.updated[b] = this.stepStamp;
  }

  beginStep(): void {
    this.stepStamp = (this.stepStamp + 1) & 0xff;
    if (this.stepStamp === 0) {
      this.updated.fill(0);
      this.stepStamp = 1;
    }
  }

  clear(): void {
    this.material.fill(MaterialId.Empty);
    this.temp.fill(AMBIENT_TEMP_C);
    this.tempScratch.fill(AMBIENT_TEMP_C);
    this.life.fill(0);
    this.colorVar.fill(0);
    this.velY.fill(0);
    this.updated.fill(0);
    this.tick = 0;
    this.stepStamp = 0;
  }

  countActive(): number {
    let count = 0;
    for (let i = 0; i < this.size; i++) {
      if (this.material[i] !== MaterialId.Empty) count++;
    }
    return count;
  }

  countMaterial(id: MaterialId): number {
    let count = 0;
    for (let i = 0; i < this.size; i++) {
      if (this.material[i] === id) count++;
    }
    return count;
  }

  /**
   * Paint a filled circular brush at (cx, cy).
   * Powders/gases/sparks can scatter lightly so piles look natural.
   */
  paintCircle(cx: number, cy: number, radius: number, id: MaterialId, overwrite = false): void {
    const r = Math.max(0, Math.min(36, Math.floor(radius)));
    const r2 = r * r;
    const def = getMaterial(id);
    const scatter =
      !overwrite &&
      (def.state === 'powder' || def.state === 'gas' || def.state === 'energy') &&
      r > 1;

    const minX = Math.max(0, cx - r);
    const maxX = Math.min(this.width - 1, cx + r);
    const minY = Math.max(0, cy - r);
    const maxY = Math.min(this.height - 1, cy + r);

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy > r2) continue;
        if (scatter && this.rand() < 0.35) continue;

        const i = this.index(x, y);
        if (id === MaterialId.Empty || overwrite || this.material[i] === MaterialId.Empty) {
          this.setIndex(i, id);
        }
      }
    }
  }

  /** Continuous Bresenham stroke between two grid points so fast drags never leave gaps. */
  paintLine(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    radius: number,
    id: MaterialId,
    overwrite = false,
  ): void {
    let ix0 = Math.round(x0);
    let iy0 = Math.round(y0);
    const ix1 = Math.round(x1);
    const iy1 = Math.round(y1);

    const dx = Math.abs(ix1 - ix0);
    const sx = ix0 < ix1 ? 1 : -1;
    const dy = -Math.abs(iy1 - iy0);
    const sy = iy0 < iy1 ? 1 : -1;
    let err = dx + dy;

    while (true) {
      this.paintCircle(ix0, iy0, radius, id, overwrite);
      if (ix0 === ix1 && iy0 === iy1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        ix0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        iy0 += sy;
      }
    }
  }

  cloneState(): RawGridState {
    return {
      width: this.width,
      height: this.height,
      tick: this.tick,
      material: this.material.slice(),
      temp: this.temp.slice(),
      life: this.life.slice(),
      colorVar: this.colorVar.slice(),
      velY: this.velY.slice(),
    };
  }

  restoreState(state: RawGridState): boolean {
    if (
      state.width !== this.width ||
      state.height !== this.height ||
      state.material.length !== this.size ||
      state.temp.length !== this.size ||
      state.life.length !== this.size ||
      state.colorVar.length !== this.size
    ) {
      return false;
    }
    this.material.set(state.material);
    this.temp.set(state.temp);
    this.life.set(state.life);
    this.colorVar.set(state.colorVar);
    if (state.velY && state.velY.length === this.size) {
      this.velY.set(state.velY);
    } else {
      this.velY.fill(0);
    }
    this.updated.fill(0);
    this.tick = state.tick;
    return true;
  }
}
