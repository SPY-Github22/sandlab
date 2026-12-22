/**
 * Pure 2D finite-difference heat-transfer solver for Thermal Lab mode.
 * Uses harmonic-mean interface conductivity across composite material boundaries
 * (e.g. Silicon -> Thermal Paste -> Copper -> Aluminum -> Air) with CFL-safe clamping.
 * Zero DOM dependencies — runs identically in browser and Node 22.
 */

export const THERMAL_WIDTH = 160;
export const THERMAL_HEIGHT = 100;
export const THERMAL_AMBIENT_C = 22;
export const THERMAL_MIN_C = 0;
export const THERMAL_MAX_C = 200;
export const MAX_PROBES = 4;
export const MAX_PROBE_HISTORY = 240;

export const enum ThermalMaterialId {
  Air = 0,
  Foam = 1,
  Paste = 2,
  Silicon = 3,
  Aluminum = 4,
  Copper = 5,
  Heater = 6,
  Airflow = 7,
}

export const THERMAL_MATERIAL_COUNT = 8;

export type HeaterMode = 'watts' | 'fixed';
export type FanSpeed = 'low' | 'med' | 'high';

export interface ThermalMaterialDef {
  readonly id: ThermalMaterialId;
  readonly name: string;
  /** Thermal conductivity k in W/(m·K) — real-world reference values. */
  readonly k: number;
  /** Relative volumetric thermal mass (controls response speed while staying CFL-stable). */
  readonly capacity: number;
  /** Display swatch color (sRGB 0..255). */
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** Short conductivity label shown in the dock. */
  readonly kLabel: string;
  readonly summary: string;
}

export const THERMAL_MATERIALS: readonly ThermalMaterialDef[] = [
  {
    id: ThermalMaterialId.Air,
    name: 'Air',
    k: 0.026,
    capacity: 0.35,
    r: 22,
    g: 30,
    b: 42,
    kLabel: '0.026',
    summary: 'Still air gap — strong insulator (kills heat transfer if trapped under a cooler).',
  },
  {
    id: ThermalMaterialId.Foam,
    name: 'Foam',
    k: 0.035,
    capacity: 0.45,
    r: 214,
    g: 188,
    b: 132,
    kLabel: '0.035',
    summary: 'Thermal insulation foam — blocks heat leakage across walls.',
  },
  {
    id: ThermalMaterialId.Paste,
    name: 'Paste',
    k: 8.5,
    capacity: 0.85,
    r: 170,
    g: 176,
    b: 184,
    kLabel: '8.5',
    summary: 'Thermal paste — bridges microscopic air gaps between Silicon and Copper.',
  },
  {
    id: ThermalMaterialId.Silicon,
    name: 'Silicon',
    k: 148,
    capacity: 1.0,
    r: 86,
    g: 108,
    b: 140,
    kLabel: '148',
    summary: 'CPU silicon die — spreads chip heat rapidly into the interface layer.',
  },
  {
    id: ThermalMaterialId.Aluminum,
    name: 'Aluminum',
    k: 205,
    capacity: 1.0,
    r: 192,
    g: 204,
    b: 218,
    kLabel: '205',
    summary: 'Lightweight heatsink fin metal — great spreading and surface area.',
  },
  {
    id: ThermalMaterialId.Copper,
    name: 'Copper',
    k: 398,
    capacity: 1.15,
    r: 214,
    g: 124,
    b: 72,
    kLabel: '398',
    summary: 'High-conductivity baseplate / heatpipe — fastest heat spreading.',
  },
  {
    id: ThermalMaterialId.Heater,
    name: 'Heater',
    k: 148,
    capacity: 1.0,
    r: 255,
    g: 96,
    b: 54,
    kLabel: 'SRC',
    summary: 'Heat source — injects constant power (65 W equiv.) or clamps to 95 °C.',
  },
  {
    id: ThermalMaterialId.Airflow,
    name: 'Airflow',
    k: 1.2,
    capacity: 0.5,
    r: 72,
    g: 194,
    b: 245,
    kLabel: 'FAN',
    summary: 'Convective fan stream — strips heat away toward ambient 22 °C.',
  },
];

export const PROBE_COLORS: readonly string[] = ['#ff6b6b', '#4ecdc4', '#ffd166', '#c792ea'];

export interface ThermalProbe {
  readonly id: number; // 1..4
  readonly color: string;
  x: number;
  y: number;
  history: number[];
}

// Effective scaled conductivities for crisp, responsive real-time 2D diffusion
// while preserving real relative ordering (Copper > Aluminum > Silicon > Paste >> Foam > Air).
const EFF_K = new Float64Array([
  0.04,  // Air
  0.05,  // Foam
  3.1,   // Paste (dramatically better than Air, slightly below bulk metal)
  4.2,   // Silicon
  4.9,   // Aluminum
  5.8,   // Copper
  4.2,   // Heater (silicon-backed source)
  1.1,   // Airflow (scaled dynamically by fan speed in step())
]);

const EFF_CAP = new Float64Array(THERMAL_MATERIAL_COUNT);
for (let i = 0; i < THERMAL_MATERIAL_COUNT; i++) {
  EFF_CAP[i] = THERMAL_MATERIALS[i]!.capacity;
}

const FAN_CONVECTION: Record<FanSpeed, { h: number; k: number }> = {
  low: { h: 0.0018, k: 0.035 },
  med: { h: 0.045, k: 0.9 },
  high: { h: 0.24, k: 2.8 },
};

function clampThermalTemp(t: number): number {
  if (!Number.isFinite(t)) return THERMAL_AMBIENT_C;
  if (t < THERMAL_MIN_C) return THERMAL_MIN_C;
  if (t > THERMAL_MAX_C) return THERMAL_MAX_C;
  return t;
}

function harmonicMean(a: number, b: number): number {
  const denom = a + b;
  if (denom <= 0) return 0;
  return (2 * a * b) / denom;
}

export class ThermalLab {
  readonly width: number;
  readonly height: number;
  readonly size: number;

  material: Uint8Array;
  temp: Float32Array;
  tempNext: Float32Array;

  ambientC = THERMAL_AMBIENT_C;
  heaterMode: HeaterMode = 'watts';
  heaterWatts = 65;
  heaterFixedC = 95;
  fanSpeed: FanSpeed = 'med';

  stepCount = 0;
  lastMaxDelta = 0;
  converged = false;
  renderRevision = 0;

  readonly probes: ThermalProbe[] = [];
  private sampleCounter = 0;

  constructor(width = THERMAL_WIDTH, height = THERMAL_HEIGHT) {
    if (!Number.isInteger(width) || width < 8 || width > 512) {
      throw new RangeError(`Invalid ThermalLab width: ${width}`);
    }
    if (!Number.isInteger(height) || height < 8 || height > 512) {
      throw new RangeError(`Invalid ThermalLab height: ${height}`);
    }
    this.width = width;
    this.height = height;
    this.size = width * height;

    this.material = new Uint8Array(this.size);
    this.temp = new Float32Array(this.size);
    this.tempNext = new Float32Array(this.size);
    this.clear();
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && x < this.width && y >= 0 && y < this.height;
  }

  index(x: number, y: number): number {
    return y * this.width + x;
  }

  getMaterial(x: number, y: number): ThermalMaterialId {
    if (!this.inBounds(x, y)) return ThermalMaterialId.Air;
    return (this.material[this.index(x, y)] ?? 0) as ThermalMaterialId;
  }

  getTemp(x: number, y: number): number {
    if (!this.inBounds(x, y)) return this.ambientC;
    return this.temp[this.index(x, y)] ?? this.ambientC;
  }

  setCell(x: number, y: number, id: ThermalMaterialId): void {
    if (!this.inBounds(x, y)) return;
    if (!Number.isInteger(id) || id < 0 || id >= THERMAL_MATERIAL_COUNT) return;
    const i = this.index(x, y);
    this.material[i] = id;
    if (id === ThermalMaterialId.Airflow) {
      this.temp[i] = this.ambientC;
    } else if (id === ThermalMaterialId.Heater && this.heaterMode === 'fixed') {
      this.temp[i] = this.heaterFixedC;
    }
    this.converged = false;
    this.renderRevision++;
  }

  fillRect(x0: number, y0: number, x1: number, y1: number, id: ThermalMaterialId): void {
    const minX = Math.max(0, Math.min(x0, x1));
    const maxX = Math.min(this.width - 1, Math.max(x0, x1));
    const minY = Math.max(0, Math.min(y0, y1));
    const maxY = Math.min(this.height - 1, Math.max(y0, y1));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        this.setCell(x, y, id);
      }
    }
  }

  paintCircle(cx: number, cy: number, radius: number, id: ThermalMaterialId): void {
    const r = Math.max(0, Math.min(18, Math.floor(radius)));
    const r2 = r * r;
    const minX = Math.max(0, cx - r);
    const maxX = Math.min(this.width - 1, cx + r);
    const minY = Math.max(0, cy - r);
    const maxY = Math.min(this.height - 1, cy + r);
    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy <= r2) {
          this.setCell(x, y, id);
        }
      }
    }
  }

  paintLine(x0: number, y0: number, x1: number, y1: number, radius: number, id: ThermalMaterialId): void {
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
      this.paintCircle(ix0, iy0, radius, id);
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

  setHeaterMode(mode: HeaterMode): void {
    this.heaterMode = mode;
    this.converged = false;
    this.renderRevision++;
  }

  setFanSpeed(speed: FanSpeed): void {
    this.fanSpeed = speed;
    this.converged = false;
    this.renderRevision++;
  }

  clear(): void {
    this.material.fill(ThermalMaterialId.Air);
    this.temp.fill(this.ambientC);
    this.tempNext.fill(this.ambientC);
    this.stepCount = 0;
    this.lastMaxDelta = 0;
    this.converged = true;
    this.sampleCounter = 0;
    for (const p of this.probes) {
      p.history.length = 0;
    }
    this.renderRevision++;
  }

  /** Pin or reposition probe T1..T4 (cycles cleanly when all 4 slots are used). */
  pinProbe(x: number, y: number): ThermalProbe {
    const cx = Math.max(0, Math.min(this.width - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(this.height - 1, Math.round(y)));

    // Clicking directly on an existing probe removes it.
    const existingIdx = this.probes.findIndex(
      (p) => Math.abs(p.x - cx) <= 2 && Math.abs(p.y - cy) <= 2,
    );
    if (existingIdx !== -1 && this.probes.length > 1) {
      const removed = this.probes.splice(existingIdx, 1)[0]!;
      this.renderRevision++;
      return removed;
    }

    if (this.probes.length < MAX_PROBES) {
      const id = this.probes.length + 1;
      const probe: ThermalProbe = {
        id,
        color: PROBE_COLORS[(id - 1) % PROBE_COLORS.length]!,
        x: cx,
        y: cy,
        history: [this.getTemp(cx, cy)],
      };
      this.probes.push(probe);
      this.renderRevision++;
      return probe;
    }

    // Replace oldest slot if all 4 are pinned.
    const recycled = this.probes[this.probes.length - 1]!;
    recycled.x = cx;
    recycled.y = cy;
    recycled.history = [this.getTemp(cx, cy)];
    this.renderRevision++;
    return recycled;
  }

  clearProbes(): void {
    this.probes.length = 0;
    this.renderRevision++;
  }

  /** Built-in cross-section: Heater -> Silicon Die -> Thermal Paste -> Copper -> Aluminum Fins -> Airflow. */
  loadCpuHeatsinkPreset(): void {
    this.clear();

    // Scale coordinates proportionally so tests with smaller grids also work cleanly.
    const sx = this.width / THERMAL_WIDTH;
    const sy = this.height / THERMAL_HEIGHT;
    const rx = (v: number): number => Math.round(v * sx);
    const ry = (v: number): number => Math.round(v * sy);

    // Convective fan airflow zone across the top and around fins.
    this.fillRect(rx(20), ry(12), rx(140), ry(24), ThermalMaterialId.Airflow);

    // Aluminum heatsink fin array (6 vertical fins + horizontal spine).
    this.fillRect(rx(32), ry(48), rx(128), ry(53), ThermalMaterialId.Aluminum);
    const finCount = 7;
    const finStart = 34;
    const finSpan = 90;
    for (let f = 0; f < finCount; f++) {
      const fx = Math.round(finStart + (f * finSpan) / (finCount - 1));
      this.fillRect(rx(fx - 2), ry(25), rx(fx + 2), ry(48), ThermalMaterialId.Aluminum);
      // Airflow channels between fins.
      if (f < finCount - 1) {
        const nextFx = Math.round(finStart + ((f + 1) * finSpan) / (finCount - 1));
        this.fillRect(rx(fx + 3), ry(25), rx(nextFx - 3), ry(46), ThermalMaterialId.Airflow);
      }
    }

    // Copper baseplate & heat spreader directly below Aluminum spine.
    this.fillRect(rx(44), ry(54), rx(116), ry(63), ThermalMaterialId.Copper);

    // Thin Thermal Paste interface layer (try erasing a gap to watch Die temp spike!).
    this.fillRect(rx(58), ry(64), rx(102), ry(65), ThermalMaterialId.Paste);

    // Silicon CPU die.
    this.fillRect(rx(58), ry(66), rx(102), ry(73), ThermalMaterialId.Silicon);

    // Active heat source right beneath the die.
    this.fillRect(rx(64), ry(74), rx(96), ry(77), ThermalMaterialId.Heater);

    // Foam/PCB insulation under the package so heat travels mainly upward into the cooler.
    this.fillRect(rx(32), ry(78), rx(128), ry(84), ThermalMaterialId.Foam);

    // Default diagnostic probes: T1 Die, T2 Copper Base, T3 Fin Tip, T4 Exhaust Air.
    this.probes.length = 0;
    this.pinProbe(rx(80), ry(70));
    this.pinProbe(rx(80), ry(58));
    this.pinProbe(rx(79), ry(30));
    this.pinProbe(rx(80), ry(18));

    this.converged = false;
    this.renderRevision++;
  }

  private recordProbes(): void {
    for (const p of this.probes) {
      p.history.push(this.getTemp(p.x, p.y));
      if (p.history.length > MAX_PROBE_HISTORY) {
        p.history.shift();
      }
    }
  }

  /** Advance one CFL-stable explicit finite-difference step. */
  step(substeps = 6): void {
    const { width, height, material, temp, tempNext, ambientC } = this;
    const maxX = width - 1;
    const maxY = height - 1;
    const fanCfg = FAN_CONVECTION[this.fanSpeed];
    const hFan = fanCfg.h;
    EFF_K[ThermalMaterialId.Airflow] = fanCfg.k;

    // Explicit 2D stability bound: 0.042 * (4 * 5.8) / 1.15 = 0.847 < 1.0 (zero oscillation).
    const dt = 0.042;
    const powerInjection = (this.heaterWatts / 65) * 0.19;

    let maxDelta = 0;

    for (let s = 0; s < substeps; s++) {
      maxDelta = 0;
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const i = row + x;
          const mat = material[i] ?? 0;
          const tSelf = temp[i] ?? ambientC;

          if (mat === ThermalMaterialId.Heater && this.heaterMode === 'fixed') {
            tempNext[i] = this.heaterFixedC;
            const d = Math.abs(this.heaterFixedC - tSelf);
            if (d > maxDelta) maxDelta = d;
            continue;
          }

          const kSelf = EFF_K[mat] ?? 0.04;
          const capSelf = EFF_CAP[mat] ?? 0.5;
          let flux = 0;

          if (x > 0) {
            const j = i - 1;
            const kEdge = harmonicMean(kSelf, EFF_K[material[j] ?? 0] ?? 0.04);
            flux += kEdge * ((temp[j] ?? ambientC) - tSelf);
          }
          if (x < maxX) {
            const j = i + 1;
            const kEdge = harmonicMean(kSelf, EFF_K[material[j] ?? 0] ?? 0.04);
            flux += kEdge * ((temp[j] ?? ambientC) - tSelf);
          }
          if (y > 0) {
            const j = i - width;
            const kEdge = harmonicMean(kSelf, EFF_K[material[j] ?? 0] ?? 0.04);
            flux += kEdge * ((temp[j] ?? ambientC) - tSelf);
          }
          if (y < maxY) {
            const j = i + width;
            const kEdge = harmonicMean(kSelf, EFF_K[material[j] ?? 0] ?? 0.04);
            flux += kEdge * ((temp[j] ?? ambientC) - tSelf);
          }

          let nextT = tSelf + (dt * flux) / capSelf;

          if (mat === ThermalMaterialId.Heater && this.heaterMode === 'watts') {
            nextT += powerInjection;
          } else if (mat === ThermalMaterialId.Airflow) {
            // Convective Newton cooling toward ambient room air.
            nextT += (ambientC - nextT) * hFan;
          } else if (mat === ThermalMaterialId.Air) {
            // Subtle passive natural convection in open air.
            nextT += (ambientC - nextT) * 0.008;
          } else if (x === 0 || x === maxX || y === 0 || y === maxY) {
            // Outer boundary softly coupled to room air.
            nextT += (ambientC - nextT) * 0.02;
          }

          nextT = clampThermalTemp(nextT);
          tempNext[i] = nextT;

          const d = Math.abs(nextT - tSelf);
          if (d > maxDelta) maxDelta = d;
        }
      }

      temp.set(tempNext);
      this.stepCount++;
    }

    this.lastMaxDelta = maxDelta;
    this.converged = maxDelta < 0.003;

    this.sampleCounter++;
    if (this.sampleCounter >= 2 || this.stepCount <= substeps) {
      this.sampleCounter = 0;
      this.recordProbes();
    }
  }
}
