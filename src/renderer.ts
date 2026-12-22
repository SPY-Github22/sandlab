/**
 * High-speed Uint32Array ImageData renderer with material shading and thermal overlay.
 */

import { Grid } from './grid.js';
import { AMBIENT_TEMP_C, MATERIALS, MaterialId } from './materials.js';

export type ThermalMode = 'off' | 'blend' | 'thermal';

const THERMAL_STOPS: readonly (readonly [number, number, number, number])[] = [
  [-50, 26, 48, 128],   // Deep sub-zero cobalt
  [0, 32, 130, 200],    // Freezing cyan-blue
  [22, 18, 28, 48],     // Ambient dark slate
  [120, 120, 36, 130],  // Warm violet
  [300, 208, 62, 68],   // Hot crimson
  [650, 250, 146, 32],  // Orange-amber
  [1200, 255, 248, 178], // Incandescent white-gold
];

function clampByte(n: number): number {
  if (n < 0) return 0;
  if (n > 255) return 255;
  return n | 0;
}

function sampleThermalColor(tempC: number): [number, number, number] {
  const first = THERMAL_STOPS[0]!;
  if (tempC <= first[0]) return [first[1], first[2], first[3]];

  for (let i = 1; i < THERMAL_STOPS.length; i++) {
    const upper = THERMAL_STOPS[i]!;
    if (tempC <= upper[0]) {
      const lower = THERMAL_STOPS[i - 1]!;
      const span = upper[0] - lower[0];
      const t = span > 0 ? (tempC - lower[0]) / span : 0;
      return [
        clampByte(lower[1] + (upper[1] - lower[1]) * t),
        clampByte(lower[2] + (upper[2] - lower[2]) * t),
        clampByte(lower[3] + (upper[3] - lower[3]) * t),
      ];
    }
  }

  const last = THERMAL_STOPS[THERMAL_STOPS.length - 1]!;
  return [last[1], last[2], last[3]];
}

/** Pack RGBA into a 32-bit little-endian pixel value (ABGR in memory on x86/ARM). */
function packABGR(r: number, g: number, b: number, a = 255): number {
  return ((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff);
}

/** Precomputed 256-entry lookup table for fast thermal rendering in the hot loop. */
const THERMAL_LUT_MIN = -60;
const THERMAL_LUT_MAX = 1220;
const THERMAL_LUT_STEP = 5;
const THERMAL_LUT_LEN = Math.floor((THERMAL_LUT_MAX - THERMAL_LUT_MIN) / THERMAL_LUT_STEP) + 1;

function buildThermalLut(): Uint8Array {
  const lut = new Uint8Array(THERMAL_LUT_LEN * 3);
  for (let i = 0; i < THERMAL_LUT_LEN; i++) {
    const temp = THERMAL_LUT_MIN + i * THERMAL_LUT_STEP;
    const [r, g, b] = sampleThermalColor(temp);
    lut[i * 3] = r;
    lut[i * 3 + 1] = g;
    lut[i * 3 + 2] = b;
  }
  return lut;
}

const THERMAL_LUT = buildThermalLut();

function lookupThermalRgb(tempC: number): [number, number, number] {
  const idxRaw = Math.round((tempC - THERMAL_LUT_MIN) / THERMAL_LUT_STEP);
  const idx = idxRaw < 0 ? 0 : idxRaw >= THERMAL_LUT_LEN ? THERMAL_LUT_LEN - 1 : idxRaw;
  const base = idx * 3;
  return [THERMAL_LUT[base] ?? 0, THERMAL_LUT[base + 1] ?? 0, THERMAL_LUT[base + 2] ?? 0];
}

export class PixelRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly imageData: ImageData;
  private readonly pixels: Uint32Array;
  private readonly width: number;
  private readonly height: number;
  private readonly isLittleEndian: boolean;

  constructor(canvas: HTMLCanvasElement, width: number, height: number) {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas rendering context.');
    }
    ctx.imageSmoothingEnabled = false;
    this.ctx = ctx;
    this.width = width;
    this.height = height;
    this.imageData = ctx.createImageData(width, height);
    this.pixels = new Uint32Array(this.imageData.data.buffer);

    const probe = new Uint32Array([0x0a0b0c0d]);
    const probeBytes = new Uint8Array(probe.buffer);
    this.isLittleEndian = probeBytes[0] === 0x0d;
  }

  render(grid: Grid, mode: ThermalMode, cursor?: { x: number; y: number; radius: number }): void {
    const { material, temp, life, colorVar, tick } = grid;
    const { width, height, pixels, isLittleEndian } = this;
    const len = width * height;

    for (let i = 0; i < len; i++) {
      const matId = material[i] as MaterialId;
      const tempC = temp[i] ?? AMBIENT_TEMP_C;

      if (mode === 'thermal') {
        const [tr, tg, tb] = lookupThermalRgb(tempC);
        const dim = matId === MaterialId.Empty ? 0.72 : 1;
        const r = clampByte(tr * dim);
        const g = clampByte(tg * dim);
        const b = clampByte(tb * dim);
        pixels[i] = isLittleEndian ? packABGR(r, g, b) : packABGR(b, g, r);
        continue;
      }

      const def = MATERIALS[matId] ?? MATERIALS[MaterialId.Empty]!;
      const cv = colorVar[i] ?? 128;
      const grain = def.jitter > 0 ? ((cv / 255) * 2 - 1) * def.jitter : 0;

      let r = def.r + grain;
      let g = def.g + grain;
      let b = def.b + grain;

      // Subtle dynamic animation for energetic/fluid materials.
      if (matId === MaterialId.Empty) {
        const y = (i / width) | 0;
        const bgGrad = y / height;
        r = 10 + bgGrad * 6;
        g = 13 + bgGrad * 8;
        b = 19 + bgGrad * 11;
      } else if (matId === MaterialId.Fire) {
        const l = life[i] ?? 0;
        const flicker = ((i * 13 + tick * 7) & 31) - 15;
        const heatRatio = Math.min(1, l / 42);
        r = 255;
        g = 90 + heatRatio * 145 + flicker * 1.4;
        b = 18 + heatRatio * 80;
      } else if (matId === MaterialId.Spark) {
        const pulse = ((tick + i) & 3) === 0 ? 35 : 0;
        r = 255;
        g = 232 + pulse;
        b = 110 + pulse * 2;
      } else if (matId === MaterialId.Water) {
        const shimmer = (((i + tick) & 63) < 3) ? 14 : 0;
        r += shimmer * 0.6;
        g += shimmer * 0.8;
        b += shimmer;
      } else if (matId === MaterialId.Acid) {
        const bubble = (((i * 3 + tick) & 63) === 0) ? 32 : 0;
        r += bubble * 0.7;
        g += bubble;
      } else if (tempC > 220 && def.state !== 'gas') {
        // Subtle incandescent heat tint on superheated solids/powders (e.g., Sand melting to Glass).
        const glow = Math.min(0.62, (tempC - 220) / 1100);
        r = r + (255 - r) * glow;
        g = g + (118 - g) * glow * 0.75;
        b = b * (1 - glow * 0.6);
      } else if (matId === MaterialId.Smoke || matId === MaterialId.Steam) {
        const fade = Math.min(1, (life[i] ?? 40) / 90);
        const factor = 0.55 + fade * 0.45;
        r = 12 + (r - 12) * factor;
        g = 15 + (g - 15) * factor;
        b = 21 + (b - 21) * factor;
      }

      if (mode === 'blend') {
        const [tr, tg, tb] = lookupThermalRgb(tempC);
        const deviation = Math.abs(tempC - AMBIENT_TEMP_C);
        const alpha = matId === MaterialId.Empty
          ? Math.min(0.68, deviation / 340)
          : Math.min(0.72, 0.22 + deviation / 520);
        r = r * (1 - alpha) + tr * alpha;
        g = g * (1 - alpha) + tg * alpha;
        b = b * (1 - alpha) + tb * alpha;
      }

      const rb = clampByte(r);
      const gb = clampByte(g);
      const bb = clampByte(b);
      pixels[i] = isLittleEndian ? packABGR(rb, gb, bb) : packABGR(bb, gb, rb);
    }

    // Crisp brush outline preview directly in pixel space (zero layout/DOM overhead).
    if (cursor && cursor.x >= 0 && cursor.x < width && cursor.y >= 0 && cursor.y < height) {
      const radius = Math.max(0, Math.floor(cursor.radius));
      const samples = Math.max(12, Math.ceil(radius * 2 * Math.PI));
      const outline = isLittleEndian ? packABGR(240, 246, 252) : packABGR(252, 246, 240);
      for (let s = 0; s < samples; s++) {
        const angle = (s / samples) * Math.PI * 2;
        const px = Math.round(cursor.x + Math.cos(angle) * radius);
        const py = Math.round(cursor.y + Math.sin(angle) * radius);
        if (px >= 0 && px < width && py >= 0 && py < height) {
          pixels[py * width + px] = outline;
        }
      }
    }

    this.ctx.putImageData(this.imageData, 0, 0);
  }
}
