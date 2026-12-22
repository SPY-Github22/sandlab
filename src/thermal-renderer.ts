/**
 * Canvas renderer for Thermal Lab mode:
 * - Electronics thermal colormap (20 °C .. 110+ °C) with crisp material silhouettes
 * - Subtle animated fan airflow streaks scaled by fanSpeed
 * - Pinned thermocouple markers (T1–T4)
 * - Compact live °C-vs-time line chart
 */

import {
  THERMAL_MATERIALS,
  ThermalLab,
  ThermalMaterialId,
} from './thermal-lab.js';

const ELECTRONICS_STOPS: readonly (readonly [number, number, number, number])[] = [
  [18, 22, 34, 62],     // Ambient cool slate
  [30, 28, 92, 168],    // Cool blue
  [45, 38, 164, 186],   // Teal
  [60, 88, 198, 108],   // Warm green
  [75, 240, 194, 58],   // Amber warning
  [92, 244, 96, 48],    // Hot orange-red
  [115, 255, 236, 176], // White-hot throttling zone
];

function clampByte(n: number): number {
  if (n < 0) return 0;
  if (n > 255) return 255;
  return n | 0;
}

function sampleHeatColor(tempC: number): [number, number, number] {
  const first = ELECTRONICS_STOPS[0]!;
  if (tempC <= first[0]) return [first[1], first[2], first[3]];

  for (let i = 1; i < ELECTRONICS_STOPS.length; i++) {
    const upper = ELECTRONICS_STOPS[i]!;
    if (tempC <= upper[0]) {
      const lower = ELECTRONICS_STOPS[i - 1]!;
      const span = upper[0] - lower[0];
      const t = span > 0 ? (tempC - lower[0]) / span : 0;
      return [
        clampByte(lower[1] + (upper[1] - lower[1]) * t),
        clampByte(lower[2] + (upper[2] - lower[2]) * t),
        clampByte(lower[3] + (upper[3] - lower[3]) * t),
      ];
    }
  }

  const last = ELECTRONICS_STOPS[ELECTRONICS_STOPS.length - 1]!;
  return [last[1], last[2], last[3]];
}

export class ThermalLabRenderer {
  private readonly offscreen: HTMLCanvasElement;
  private readonly offCtx: CanvasRenderingContext2D;
  private readonly imageData: ImageData;
  private readonly pixels: Uint32Array;
  private readonly isLittleEndian: boolean;

  constructor(private readonly lab: ThermalLab) {
    this.offscreen = document.createElement('canvas');
    this.offscreen.width = lab.width;
    this.offscreen.height = lab.height;
    const ctx = this.offscreen.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Could not create offscreen ThermalLab context.');
    this.offCtx = ctx;
    this.imageData = ctx.createImageData(lab.width, lab.height);
    this.pixels = new Uint32Array(this.imageData.data.buffer);

    const probe = new Uint32Array([0x0a0b0c0d]);
    this.isLittleEndian = new Uint8Array(probe.buffer)[0] === 0x0d;
  }

  private pack(r: number, g: number, b: number): number {
    return this.isLittleEndian
      ? (255 << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)
      : (255 << 24) | ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);
  }

  render(
    targetCanvas: HTMLCanvasElement,
    cursor?: { x: number; y: number; radius: number; isProbeTool: boolean },
  ): void {
    const { width, height, material, temp, stepCount, fanSpeed } = this.lab;
    const { pixels } = this;
    const flowRate = fanSpeed === 'high' ? 2.2 : fanSpeed === 'med' ? 1.2 : 0.45;
    const flowOffset = stepCount * flowRate;

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const i = row + x;
        const mat = (material[i] ?? 0) as ThermalMaterialId;
        const t = temp[i] ?? this.lab.ambientC;
        const [hr, hg, hb] = sampleHeatColor(t);
        const def = THERMAL_MATERIALS[mat] ?? THERMAL_MATERIALS[ThermalMaterialId.Air]!;

        let r = hr;
        let g = hg;
        let b = hb;

        if (mat === ThermalMaterialId.Air) {
          r = r * 0.42 + 7;
          g = g * 0.42 + 10;
          b = b * 0.48 + 15;
        } else if (mat === ThermalMaterialId.Airflow) {
          const streak = Math.sin((x + flowOffset) * 0.38 + y * 0.14) > 0.72 ? 26 : 0;
          r = hr * 0.55 + def.r * 0.28 + streak * 0.6;
          g = hg * 0.55 + def.g * 0.34 + streak;
          b = hb * 0.55 + def.b * 0.42 + streak * 1.1;
        } else {
          // Blend material identity subtly into the thermal heatmap so layers stay readable.
          const mix = mat === ThermalMaterialId.Paste ? 0.34 : mat === ThermalMaterialId.Foam ? 0.32 : 0.22;
          r = hr * (1 - mix) + def.r * mix;
          g = hg * (1 - mix) + def.g * mix;
          b = hb * (1 - mix) + def.b * mix;

          // Crisp material boundary outline.
          const up = y > 0 ? material[i - width] : mat;
          const down = y < height - 1 ? material[i + width] : mat;
          const left = x > 0 ? material[i - 1] : mat;
          const right = x < width - 1 ? material[i + 1] : mat;
          if (up !== mat || down !== mat || left !== mat || right !== mat) {
            r = r * 0.72 + 255 * 0.12;
            g = g * 0.72 + 255 * 0.12;
            b = b * 0.72 + 255 * 0.12;
          }
        }

        pixels[i] = this.pack(clampByte(r), clampByte(g), clampByte(b));
      }
    }

    this.offCtx.putImageData(this.imageData, 0, 0);

    const ctx = targetCanvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const tw = targetCanvas.width;
    const th = targetCanvas.height;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.offscreen, 0, 0, width, height, 0, 0, tw, th);

    const sx = tw / width;
    const sy = th / height;

    // Subtle material labels directly on the CPU heatsink preset regions if room exists.
    ctx.font = 'bold 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Draw pinned thermocouple probes (T1–T4).
    for (const p of this.lab.probes) {
      const px = (p.x + 0.5) * sx;
      const py = (p.y + 0.5) * sy;

      ctx.beginPath();
      ctx.arc(px, py, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(11, 15, 20, 0.85)';
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = p.color;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(px, py, 2, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.fill();

      const tag = `T${p.id}`;
      const tx = Math.min(tw - 14, px + 14);
      const ty = Math.max(10, py - 9);
      ctx.fillStyle = 'rgba(11, 15, 20, 0.82)';
      ctx.fillRect(tx - 10, ty - 6, 20, 12);
      ctx.fillStyle = p.color;
      ctx.fillText(tag, tx, ty + 0.5);
    }

    // Brush or probe cursor preview.
    if (cursor && cursor.x >= 0 && cursor.x < width && cursor.y >= 0 && cursor.y < height) {
      const cx = (cursor.x + 0.5) * sx;
      const cy = (cursor.y + 0.5) * sy;
      ctx.beginPath();
      if (cursor.isProbeTool) {
        ctx.arc(cx, cy, 6, 0, Math.PI * 2);
        ctx.strokeStyle = '#ffd166';
      } else {
        ctx.arc(cx, cy, Math.max(2, cursor.radius * sx), 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(240, 246, 252, 0.9)';
      }
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }
  }
}

/** Draw the compact live °C-vs-time sparkline chart for pinned probes T1–T4. */
export function renderProbeChart(canvas: HTMLCanvasElement, lab: ThermalLab): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = '#0d121a';
  ctx.fillRect(0, 0, w, h);

  const padLeft = 30;
  const padRight = 8;
  const padTop = 8;
  const padBottom = 14;
  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;

  // Auto-scale nicely between ambient and peak probe temperature.
  let maxT = 100;
  for (const p of lab.probes) {
    for (const v of p.history) {
      if (v > maxT) maxT = v;
    }
  }
  const minT = 18;
  const ceilT = Math.max(100, Math.ceil(maxT / 15) * 15);
  const spanT = ceilT - minT;

  const toY = (t: number): number => padTop + plotH - ((t - minT) / spanT) * plotH;

  // Horizontal reference gridlines.
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const ticks = [22, Math.round((22 + ceilT) / 2), ceilT];
  for (const tickT of ticks) {
    const y = toY(tickT);
    ctx.strokeStyle = 'rgba(159, 176, 199, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(w - padRight, y);
    ctx.stroke();

    ctx.fillStyle = '#8da0ba';
    ctx.fillText(`${tickT}°`, padLeft - 4, y);
  }

  // Plot each pinned probe series.
  for (const p of lab.probes) {
    if (p.history.length < 2) continue;
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    for (let i = 0; i < p.history.length; i++) {
      const x = padLeft + (i / Math.max(1, p.history.length - 1)) * plotW;
      const y = toY(p.history[i] ?? minT);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  if (lab.probes.length === 0) {
    ctx.fillStyle = '#8da0ba';
    ctx.textAlign = 'center';
    ctx.fillText('Click canvas with Probe tool to pin T1–T4', w / 2, h / 2);
  }
}
