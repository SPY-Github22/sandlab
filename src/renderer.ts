/**
 * High-speed Uint32Array ImageData renderer with procedural material textures,
 * contact bevels, water depth absorption, blackbody fire, and a blurred lightmap glow pass.
 */

import { Grid } from './grid.js';
import { AMBIENT_TEMP_C, MATERIALS, MaterialId } from './materials.js';

export type ThermalMode = 'off' | 'blend' | 'thermal';

const THERMAL_STOPS: readonly (readonly [number, number, number, number])[] = [
  [-50, 26, 48, 128],
  [0, 32, 130, 200],
  [22, 18, 28, 48],
  [120, 120, 36, 130],
  [300, 208, 62, 68],
  [650, 250, 146, 32],
  [1200, 255, 248, 178],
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

function packABGR(r: number, g: number, b: number, a = 255): number {
  return ((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff);
}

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

/** Deterministic integer hash for crisp organic per-pixel variation without flicker. */
function spatialHash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return (h ^ (h >>> 16)) & 0xff;
}

const GLOW_SCALE = 4;

export class PixelRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly imageData: ImageData;
  private readonly pixels: Uint32Array;
  private readonly width: number;
  private readonly height: number;
  private readonly isLittleEndian: boolean;

  // Quarter-res dynamic additive lightmap (e.g. 120×80 for a 480×320 world).
  private readonly glowW: number;
  private readonly glowH: number;
  private readonly glowR: Float32Array;
  private readonly glowG: Float32Array;
  private readonly glowB: Float32Array;
  private readonly glowTmpR: Float32Array;
  private readonly glowTmpG: Float32Array;
  private readonly glowTmpB: Float32Array;

  // Per-column depth tracking for realistic water Beer-Lambert shading.
  private readonly waterDepth: Uint16Array;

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

    this.glowW = Math.max(4, Math.ceil(width / GLOW_SCALE));
    this.glowH = Math.max(4, Math.ceil(height / GLOW_SCALE));
    const glowLen = this.glowW * this.glowH;
    this.glowR = new Float32Array(glowLen);
    this.glowG = new Float32Array(glowLen);
    this.glowB = new Float32Array(glowLen);
    this.glowTmpR = new Float32Array(glowLen);
    this.glowTmpG = new Float32Array(glowLen);
    this.glowTmpB = new Float32Array(glowLen);
    this.waterDepth = new Uint16Array(width);

    const probe = new Uint32Array([0x0a0b0c0d]);
    const probeBytes = new Uint8Array(probe.buffer);
    this.isLittleEndian = probeBytes[0] === 0x0d;
  }

  private buildLightmap(grid: Grid): void {
    const { width, height, material, temp } = grid;
    const { glowW, glowH, glowR, glowG, glowB, glowTmpR, glowTmpG, glowTmpB } = this;

    glowR.fill(0);
    glowG.fill(0);
    glowB.fill(0);

    // Accumulate emissive light into quarter-res lightmap.
    for (let y = 0; y < height; y++) {
      const gy = (y / GLOW_SCALE) | 0;
      const gRow = gy * glowW;
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const i = row + x;
        const mat = material[i] ?? 0;
        const gi = gRow + ((x / GLOW_SCALE) | 0);

        if (mat === MaterialId.Fire) {
          glowR[gi] = (glowR[gi] ?? 0) + 11.5;
          glowG[gi] = (glowG[gi] ?? 0) + 5.2;
          glowB[gi] = (glowB[gi] ?? 0) + 1.1;
        } else if (mat === MaterialId.Spark) {
          glowR[gi] = (glowR[gi] ?? 0) + 18;
          glowG[gi] = (glowG[gi] ?? 0) + 15.5;
          glowB[gi] = (glowB[gi] ?? 0) + 6.5;
        } else if (mat === MaterialId.Acid) {
          glowR[gi] = (glowR[gi] ?? 0) + 0.55;
          glowG[gi] = (glowG[gi] ?? 0) + 1.85;
          glowB[gi] = (glowB[gi] ?? 0) + 0.3;
        } else if (mat !== MaterialId.Empty) {
          const t = temp[i] ?? AMBIENT_TEMP_C;
          if (t > 420) {
            const heat = Math.min(1, (t - 420) / 800);
            glowR[gi] = (glowR[gi] ?? 0) + heat * 4.5;
            glowG[gi] = (glowG[gi] ?? 0) + heat * 1.4;
          }
        }
      }
    }

    // Two fast separable 5-tap blur passes give soft, cinematic radial light falloff.
    for (let pass = 0; pass < 2; pass++) {
      // Horizontal blur -> tmp
      for (let y = 0; y < glowH; y++) {
        const row = y * glowW;
        for (let x = 0; x < glowW; x++) {
          let sr = 0;
          let sg = 0;
          let sb = 0;
          let wSum = 0;
          for (let k = -2; k <= 2; k++) {
            const nx = x + k;
            if (nx < 0 || nx >= glowW) continue;
            const w = k === 0 ? 0.3 : Math.abs(k) === 1 ? 0.23 : 0.12;
            const idx = row + nx;
            sr += (glowR[idx] ?? 0) * w;
            sg += (glowG[idx] ?? 0) * w;
            sb += (glowB[idx] ?? 0) * w;
            wSum += w;
          }
          const out = row + x;
          glowTmpR[out] = sr / wSum;
          glowTmpG[out] = sg / wSum;
          glowTmpB[out] = sb / wSum;
        }
      }

      // Vertical blur -> glow
      for (let y = 0; y < glowH; y++) {
        const row = y * glowW;
        for (let x = 0; x < glowW; x++) {
          let sr = 0;
          let sg = 0;
          let sb = 0;
          let wSum = 0;
          for (let k = -2; k <= 2; k++) {
            const ny = y + k;
            if (ny < 0 || ny >= glowH) continue;
            const w = k === 0 ? 0.3 : Math.abs(k) === 1 ? 0.23 : 0.12;
            const idx = ny * glowW + x;
            sr += (glowTmpR[idx] ?? 0) * w;
            sg += (glowTmpG[idx] ?? 0) * w;
            sb += (glowTmpB[idx] ?? 0) * w;
            wSum += w;
          }
          const out = row + x;
          glowR[out] = sr / wSum;
          glowG[out] = sg / wSum;
          glowB[out] = sb / wSum;
        }
      }
    }
  }

  private sampleGlow(x: number, y: number, outRgb: [number, number, number]): void {
    const gx = x / GLOW_SCALE - 0.5;
    const gy = y / GLOW_SCALE - 0.5;
    const x0 = Math.max(0, Math.min(this.glowW - 1, Math.floor(gx)));
    const y0 = Math.max(0, Math.min(this.glowH - 1, Math.floor(gy)));
    const x1 = Math.min(this.glowW - 1, x0 + 1);
    const y1 = Math.min(this.glowH - 1, y0 + 1);
    const fx = Math.max(0, Math.min(1, gx - x0));
    const fy = Math.max(0, Math.min(1, gy - y0));

    const i00 = y0 * this.glowW + x0;
    const i10 = y0 * this.glowW + x1;
    const i01 = y1 * this.glowW + x0;
    const i11 = y1 * this.glowW + x1;

    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;

    outRgb[0] =
      (this.glowR[i00] ?? 0) * w00 +
      (this.glowR[i10] ?? 0) * w10 +
      (this.glowR[i01] ?? 0) * w01 +
      (this.glowR[i11] ?? 0) * w11;
    outRgb[1] =
      (this.glowG[i00] ?? 0) * w00 +
      (this.glowG[i10] ?? 0) * w10 +
      (this.glowG[i01] ?? 0) * w01 +
      (this.glowG[i11] ?? 0) * w11;
    outRgb[2] =
      (this.glowB[i00] ?? 0) * w00 +
      (this.glowB[i10] ?? 0) * w10 +
      (this.glowB[i01] ?? 0) * w01 +
      (this.glowB[i11] ?? 0) * w11;
  }

  render(grid: Grid, mode: ThermalMode, cursor?: { x: number; y: number; radius: number }): void {
    const { material, temp, life, colorVar, tick } = grid;
    const { width, height, pixels, isLittleEndian, waterDepth } = this;

    const useGlow = mode !== 'thermal';
    if (useGlow) {
      this.buildLightmap(grid);
    }

    waterDepth.fill(0);
    const glowSample: [number, number, number] = [0, 0, 0];
    const maxX = width - 1;
    const maxY = height - 1;

    for (let y = 0; y < height; y++) {
      const row = y * width;
      const bgGrad = y / height;
      const bgBaseR = 9 + bgGrad * 8;
      const bgBaseG = 12 + bgGrad * 10;
      const bgBaseB = 18 + bgGrad * 14;

      for (let x = 0; x < width; x++) {
        const i = row + x;
        const matId = (material[i] ?? 0) as MaterialId;
        const tempC = temp[i] ?? AMBIENT_TEMP_C;

        if (matId === MaterialId.Water) {
          waterDepth[x] = (waterDepth[x] ?? 0) + 1;
        } else {
          waterDepth[x] = 0;
        }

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

        let r = def.r;
        let g = def.g;
        let b = def.b;

        const upMat = y > 0 ? (material[i - width] ?? 0) : MaterialId.Empty;
        const downMat = y < maxY ? (material[i + width] ?? 0) : MaterialId.Stone;
        const leftMat = x > 0 ? (material[i - 1] ?? 0) : MaterialId.Stone;
        const rightMat = x < maxX ? (material[i + 1] ?? 0) : MaterialId.Stone;

        if (matId === MaterialId.Empty) {
          // Deep studio backdrop with subtle vignette and soft air ambient occlusion below solids.
          const edgeX = (x / width - 0.5) * 2;
          const vig = 1 - edgeX * edgeX * 0.14;
          r = bgBaseR * vig;
          g = bgBaseG * vig;
          b = bgBaseB * vig;
          if (upMat !== MaterialId.Empty && upMat !== MaterialId.Fire && upMat !== MaterialId.Smoke && upMat !== MaterialId.Steam) {
            r *= 0.76;
            g *= 0.76;
            b *= 0.78;
          }
        } else if (matId === MaterialId.Stone) {
          // Layered sedimentary strata + mineral grain + sunlit top / shadow bottom bevel.
          const sh = spatialHash(x, y);
          const strata = Math.sin(y * 0.28 + Math.sin(x * 0.045) * 1.9) * 11;
          const speck = sh > 240 ? 18 : sh < 18 ? -16 : ((sh / 255) * 2 - 1) * 9;
          r = 104 + strata + speck;
          g = 111 + strata + speck;
          b = 122 + strata * 1.05 + speck;
          if (upMat === MaterialId.Empty) {
            r += 24;
            g += 26;
            b += 28;
          } else if (downMat === MaterialId.Empty) {
            r -= 22;
            g -= 22;
            b -= 20;
          }
          if (leftMat === MaterialId.Empty) {
            r += 9;
            g += 9;
            b += 10;
          } else if (rightMat === MaterialId.Empty) {
            r -= 10;
            g -= 10;
            b -= 10;
          }
        } else if (matId === MaterialId.Wood) {
          // Organic horizontal wood grain + char darkening when heated before ignition.
          const fiber = Math.sin(y * 0.72 + Math.sin(x * 0.065) * 1.5) * 13;
          const sh = ((spatialHash(x >> 1, y) / 255) * 2 - 1) * 9;
          r = 132 + fiber + sh;
          g = 82 + fiber * 0.72 + sh * 0.7;
          b = 44 + fiber * 0.42 + sh * 0.4;
          if (upMat === MaterialId.Empty) {
            r += 16;
            g += 12;
            b += 8;
          } else if (downMat === MaterialId.Empty) {
            r -= 18;
            g -= 14;
            b -= 10;
          }
          if (tempC > 110) {
            const char = Math.min(0.75, (tempC - 110) / 220);
            r = r * (1 - char) + 46 * char;
            g = g * (1 - char) + 22 * char;
            b = b * (1 - char) + 14 * char;
          }
        } else if (matId === MaterialId.Metal) {
          // Brushed anisotropic steel sheen + crisp specular edge bevel.
          const sheen = Math.sin(x * 0.09 + y * 0.14) * 12;
          const brush = ((spatialHash(x >> 2, y) / 255) * 2 - 1) * 7;
          r = 148 + sheen + brush;
          g = 160 + sheen + brush;
          b = 178 + sheen * 1.15 + brush;
          if (upMat === MaterialId.Empty || leftMat === MaterialId.Empty) {
            r += 34;
            g += 36;
            b += 40;
          } else if (downMat === MaterialId.Empty || rightMat === MaterialId.Empty) {
            r -= 28;
            g -= 28;
            b -= 24;
          }
        } else if (matId === MaterialId.Glass) {
          // Translucent refracting glass interior with bright rim highlights.
          const isRim =
            upMat !== MaterialId.Glass ||
            downMat !== MaterialId.Glass ||
            leftMat !== MaterialId.Glass ||
            rightMat !== MaterialId.Glass;
          if (isRim) {
            const diag = ((x + y) & 15) < 4 ? 18 : 0;
            r = 172 + diag;
            g = 224 + diag;
            b = 240 + diag * 0.6;
          } else {
            const glint = Math.sin((x + y) * 0.18) > 0.86 ? 26 : 0;
            r = bgBaseR * 0.55 + 88 * 0.45 + glint;
            g = bgBaseG * 0.55 + 146 * 0.45 + glint;
            b = bgBaseB * 0.55 + 172 * 0.45 + glint;
          }
        } else if (matId === MaterialId.Ice) {
          // Crystalline faceted pale cyan with bright frost rim.
          const facet = ((spatialHash(x >> 1, y >> 1) / 255) * 2 - 1) * 16;
          const glint = Math.sin(x * 0.22 - y * 0.18) > 0.78 ? 22 : 0;
          r = 152 + facet + glint;
          g = 216 + facet + glint;
          b = 250 + facet * 0.6 + glint;
          if (upMat === MaterialId.Empty || leftMat === MaterialId.Empty) {
            r += 26;
            g += 18;
            b += 8;
          }
        } else if (matId === MaterialId.Sand) {
          // Warm dune quartz with occasional sunlit grain sparkle.
          const sparkle = (cv & 63) === 0 ? 22 : 0;
          const ripple = Math.sin(y * 0.22 + x * 0.03) * 6;
          r = def.r + grain + ripple + sparkle;
          g = def.g + grain * 0.86 + ripple * 0.8 + sparkle * 0.9;
          b = def.b + grain * 0.64 + ripple * 0.55 + sparkle * 0.6;
          if (upMat === MaterialId.Empty) {
            r += 16;
            g += 14;
            b += 10;
          }
        } else if (matId === MaterialId.Water) {
          // Beer-Lambert depth absorption + animated sunlit wave crests.
          const depth = waterDepth[x] ?? 1;
          const absorb = Math.min(1, depth / 48);
          const caustic = Math.sin(x * 0.16 + tick * 0.09 + y * 0.07) * 8;
          r = 46 * (1 - absorb) + 18 * absorb + caustic * 0.35;
          g = 152 * (1 - absorb) + 84 * absorb + caustic * 0.55;
          b = 236 * (1 - absorb) + 178 * absorb + caustic * 0.7;

          if (upMat === MaterialId.Empty) {
            const crest = Math.sin(x * 0.28 + tick * 0.14) > 0.35 ? 38 : 16;
            r += crest * 1.1;
            g += crest * 1.05;
            b += crest * 0.95;
          }
        } else if (matId === MaterialId.Oil) {
          // Dark glossy amber-brown with subtle iridescent surface sheen.
          const wave = Math.sin(x * 0.18 + tick * 0.05);
          r = 76 + grain * 0.7;
          g = 52 + grain * 0.55;
          b = 34 + grain * 0.45;
          if (upMat === MaterialId.Empty) {
            r += 28 + wave * 12;
            g += 22 + wave * 8;
            b += 34 - wave * 10;
          }
        } else if (matId === MaterialId.Acid) {
          // Luminous toxic lime-emerald with rising micro-bubbles.
          const bubble = ((i * 7 + tick * 3) & 127) < 2 ? 42 : 0;
          r = 104 + grain * 0.8 + bubble * 0.7;
          g = 232 + grain * 0.5 + bubble;
          b = 52 + grain * 0.4 + bubble * 0.5;
          if (upMat === MaterialId.Empty) {
            r += 28;
            g += 20;
            b += 14;
          }
        } else if (matId === MaterialId.Plant) {
          // Natural foliage gradient with sunlit top tips.
          const hue = ((cv / 255) * 2 - 1) * 18;
          r = 52 + hue * 0.5;
          g = 158 + hue * 1.1;
          b = 64 + hue * 0.4;
          if (upMat === MaterialId.Empty) {
            r += 24;
            g += 34;
            b += 12;
          }
        } else if (matId === MaterialId.Fire) {
          // Blackbody flame ramp: white-yellow core -> amber -> deep crimson tail.
          const l = life[i] ?? 0;
          const flicker = ((i * 13 + tick * 9) & 31) - 15;
          const t = Math.max(0, Math.min(1, l / 42 + flicker * 0.01));
          if (t > 0.72) {
            r = 255;
            g = 232 + (t - 0.72) * 80;
            b = 140 + (t - 0.72) * 340;
          } else if (t > 0.36) {
            const k = (t - 0.36) / 0.36;
            r = 255;
            g = 108 + k * 124;
            b = 18 + k * 110;
          } else {
            const k = t / 0.36;
            r = 150 + k * 105;
            g = 26 + k * 82;
            b = 8 + k * 10;
          }
        } else if (matId === MaterialId.Spark) {
          const pulse = ((tick + i) & 3) === 0 ? 40 : 0;
          r = 255;
          g = 240 + pulse * 0.3;
          b = 158 + pulse * 2;
        } else if (matId === MaterialId.Smoke || matId === MaterialId.Steam) {
          // Wispy soft alpha blend over backdrop so plumes dissipate organically.
          const fade = Math.min(1, (life[i] ?? 40) / 95);
          const alpha = (matId === MaterialId.Steam ? 0.56 : 0.48) * fade + 0.14;
          r = bgBaseR * (1 - alpha) + (def.r + grain * 0.6) * alpha;
          g = bgBaseG * (1 - alpha) + (def.g + grain * 0.6) * alpha;
          b = bgBaseB * (1 - alpha) + (def.b + grain * 0.6) * alpha;
        } else {
          r += grain;
          g += grain;
          b += grain;
        }

        // Incandescent heat tint on superheated solids/powders (Sand -> Glass glow).
        if (matId !== MaterialId.Empty && matId !== MaterialId.Fire && matId !== MaterialId.Spark && tempC > 220 && def.state !== 'gas') {
          const glow = Math.min(0.68, (tempC - 220) / 1050);
          r = r + (255 - r) * glow;
          g = g + (116 - g) * glow * 0.78;
          b = b * (1 - glow * 0.62);
        }

        if (useGlow) {
          this.sampleGlow(x, y, glowSample);
          // Scale additive glow softly so surfaces catch warm orange/emerald bounce light.
          const boost = matId === MaterialId.Empty ? 0.75 : matId === MaterialId.Glass ? 0.95 : 0.55;
          r += glowSample[0] * boost * 4.2;
          g += glowSample[1] * boost * 4.2;
          b += glowSample[2] * boost * 4.2;
        }

        if (mode === 'blend') {
          const [tr, tg, tb] = lookupThermalRgb(tempC);
          const deviation = Math.abs(tempC - AMBIENT_TEMP_C);
          const alpha =
            matId === MaterialId.Empty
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
    }

    if (cursor && cursor.x >= 0 && cursor.x < width && cursor.y >= 0 && cursor.y < height) {
      const radius = Math.max(0, Math.floor(cursor.radius));
      const samples = Math.max(16, Math.ceil(radius * 2 * Math.PI));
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
