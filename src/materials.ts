/**
 * Pure material registry and physical/thermal constants for sandlab.
 * Zero DOM dependencies — safe to import in both browser and Node tests.
 */

export const AMBIENT_TEMP_C = 22;
export const MIN_TEMP_C = -200;
export const MAX_TEMP_C = 2000;

export const enum MaterialId {
  Empty = 0,
  Sand = 1,
  Water = 2,
  Oil = 3,
  Stone = 4,
  Wood = 5,
  Glass = 6,
  Metal = 7,
  Ice = 8,
  Fire = 9,
  Smoke = 10,
  Steam = 11,
  Acid = 12,
  Seed = 13,
  Plant = 14,
  Spark = 15,
}

export const MATERIAL_COUNT = 16;

export type MatterState = 'empty' | 'solid' | 'powder' | 'liquid' | 'gas' | 'energy';

export interface MaterialDef {
  readonly id: MaterialId;
  readonly name: string;
  readonly keyHint: string;
  readonly state: MatterState;
  /** Relative density used when powders/liquids/gases displace each other. */
  readonly density: number;
  /** Base sRGB color (0..255). */
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** Alpha channel (0..255). */
  readonly a: number;
  /** Symmetric per-channel color variation magnitude (0..40). */
  readonly jitter: number;
  /** Default temperature in °C when painted. */
  readonly baseTemp: number;
  /** Thermal conductivity factor (0..1) controlling neighbor heat transfer. */
  readonly conductivity: number;
  /** Probability per check (0..1) to ignite when exposed to fire/high heat. */
  readonly flammability: number;
  /** Whether acid can dissolve this material. */
  readonly corrodible: boolean;
  /** Whether spark/electricity propagates through this material. */
  readonly conductive: boolean;
  /** Default lifetime in ticks for transient materials (0 = permanent). */
  readonly baseLife: number;
  /** Random extra ticks added to baseLife when spawned. */
  readonly lifeJitter: number;
  /** Fluid horizontal dispersion steps per tick (0 for non-liquids/gases). */
  readonly dispersion: number;
  /** Short description shown in the material inspector tooltip. */
  readonly summary: string;
}

export const MATERIALS: readonly MaterialDef[] = [
  {
    id: MaterialId.Empty,
    name: 'Eraser',
    keyHint: '0',
    state: 'empty',
    density: 0,
    r: 13,
    g: 17,
    b: 23,
    a: 255,
    jitter: 0,
    baseTemp: AMBIENT_TEMP_C,
    conductivity: 0.08,
    flammability: 0,
    corrodible: false,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 0,
    summary: 'Clears cells back to ambient air (22 °C).',
  },
  {
    id: MaterialId.Sand,
    name: 'Sand',
    keyHint: '1',
    state: 'powder',
    density: 70,
    r: 224,
    g: 186,
    b: 109,
    a: 255,
    jitter: 22,
    baseTemp: AMBIENT_TEMP_C,
    conductivity: 0.14,
    flammability: 0,
    corrodible: true,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 0,
    summary: 'Heavy granular powder; melts into Glass above 900 °C.',
  },
  {
    id: MaterialId.Water,
    name: 'Water',
    keyHint: '2',
    state: 'liquid',
    density: 40,
    r: 52,
    g: 146,
    b: 235,
    a: 255,
    jitter: 14,
    baseTemp: 18,
    conductivity: 0.34,
    flammability: 0,
    corrodible: false,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 5,
    summary: 'Freezes below 0 °C, boils into Steam at 100 °C, quenches Fire.',
  },
  {
    id: MaterialId.Oil,
    name: 'Oil',
    keyHint: '3',
    state: 'liquid',
    density: 28,
    r: 92,
    g: 68,
    b: 46,
    a: 255,
    jitter: 10,
    baseTemp: AMBIENT_TEMP_C,
    conductivity: 0.18,
    flammability: 0.72,
    corrodible: false,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 4,
    summary: 'Floats on Water and burns rapidly when lit.',
  },
  {
    id: MaterialId.Stone,
    name: 'Stone',
    keyHint: '4',
    state: 'solid',
    density: 100,
    r: 120,
    g: 126,
    b: 136,
    a: 255,
    jitter: 20,
    baseTemp: AMBIENT_TEMP_C,
    conductivity: 0.22,
    flammability: 0,
    corrodible: true,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 0,
    summary: 'Sturdy solid barrier; slowly dissolved by Acid.',
  },
  {
    id: MaterialId.Wood,
    name: 'Wood',
    keyHint: '5',
    state: 'solid',
    density: 85,
    r: 140,
    g: 88,
    b: 48,
    a: 255,
    jitter: 18,
    baseTemp: AMBIENT_TEMP_C,
    conductivity: 0.09,
    flammability: 0.16,
    corrodible: true,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 0,
    summary: 'Combustible structural solid that emits Smoke while burning.',
  },
  {
    id: MaterialId.Glass,
    name: 'Glass',
    keyHint: '6',
    state: 'solid',
    density: 95,
    r: 162,
    g: 218,
    b: 232,
    a: 255,
    jitter: 10,
    baseTemp: AMBIENT_TEMP_C,
    conductivity: 0.16,
    flammability: 0,
    corrodible: false,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 0,
    summary: 'Acid-proof solid forged from Sand heated past 900 °C.',
  },
  {
    id: MaterialId.Metal,
    name: 'Metal',
    keyHint: '7',
    state: 'solid',
    density: 110,
    r: 158,
    g: 169,
    b: 184,
    a: 255,
    jitter: 14,
    baseTemp: AMBIENT_TEMP_C,
    conductivity: 0.78,
    flammability: 0,
    corrodible: true,
    conductive: true,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 0,
    summary: 'Conducts heat and Sparks rapidly; corroded by Acid.',
  },
  {
    id: MaterialId.Ice,
    name: 'Ice',
    keyHint: '8',
    state: 'solid',
    density: 80,
    r: 168,
    g: 226,
    b: 255,
    a: 255,
    jitter: 12,
    baseTemp: -35,
    conductivity: 0.36,
    flammability: 0,
    corrodible: true,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 0,
    summary: 'Chills neighboring cells and melts back to Water above 2 °C.',
  },
  {
    id: MaterialId.Fire,
    name: 'Fire',
    keyHint: '9',
    state: 'energy',
    density: 5,
    r: 255,
    g: 128,
    b: 28,
    a: 255,
    jitter: 28,
    baseTemp: 1150,
    conductivity: 0.55,
    flammability: 0,
    corrodible: false,
    conductive: false,
    baseLife: 24,
    lifeJitter: 26,
    dispersion: 2,
    summary: 'Superheated flame; ignites Oil/Wood/Plant and turns Sand to Glass.',
  },
  {
    id: MaterialId.Smoke,
    name: 'Smoke',
    keyHint: '',
    state: 'gas',
    density: 4,
    r: 86,
    g: 90,
    b: 98,
    a: 255,
    jitter: 16,
    baseTemp: 85,
    conductivity: 0.14,
    flammability: 0,
    corrodible: false,
    conductive: false,
    baseLife: 85,
    lifeJitter: 70,
    dispersion: 3,
    summary: 'Rising exhaust gas emitted by combustion and Acid reactions.',
  },
  {
    id: MaterialId.Steam,
    name: 'Steam',
    keyHint: '',
    state: 'gas',
    density: 6,
    r: 208,
    g: 224,
    b: 240,
    a: 255,
    jitter: 14,
    baseTemp: 145,
    conductivity: 0.24,
    flammability: 0,
    corrodible: false,
    conductive: false,
    baseLife: 150,
    lifeJitter: 90,
    dispersion: 3,
    summary: 'Rises when Water boils; condenses back to Water below 85 °C.',
  },
  {
    id: MaterialId.Acid,
    name: 'Acid',
    keyHint: '',
    state: 'liquid',
    density: 48,
    r: 124,
    g: 242,
    b: 64,
    a: 255,
    jitter: 18,
    baseTemp: 34,
    conductivity: 0.28,
    flammability: 0,
    corrodible: false,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 4,
    summary: 'Corrodes Stone, Metal, Wood, Sand, Plant, and Ice; safe in Glass.',
  },
  {
    id: MaterialId.Seed,
    name: 'Seed',
    keyHint: '',
    state: 'powder',
    density: 62,
    r: 176,
    g: 196,
    b: 84,
    a: 255,
    jitter: 16,
    baseTemp: AMBIENT_TEMP_C,
    conductivity: 0.12,
    flammability: 0.35,
    corrodible: true,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 0,
    summary: 'Sprouts into climbing Plants upon touching Water.',
  },
  {
    id: MaterialId.Plant,
    name: 'Plant',
    keyHint: '',
    state: 'solid',
    density: 78,
    r: 58,
    g: 176,
    b: 76,
    a: 255,
    jitter: 24,
    baseTemp: AMBIENT_TEMP_C,
    conductivity: 0.15,
    flammability: 0.42,
    corrodible: true,
    conductive: false,
    baseLife: 0,
    lifeJitter: 0,
    dispersion: 0,
    summary: 'Living vine that grows upward while nourished by Water.',
  },
  {
    id: MaterialId.Spark,
    name: 'Spark',
    keyHint: '',
    state: 'energy',
    density: 2,
    r: 255,
    g: 240,
    b: 112,
    a: 255,
    jitter: 24,
    baseTemp: 620,
    conductivity: 0.5,
    flammability: 0,
    corrodible: false,
    conductive: false,
    baseLife: 10,
    lifeJitter: 6,
    dispersion: 0,
    summary: 'Electrical arc that hops across Metal and ignites Oil/Wood.',
  },
];

export const PALETTE_ORDER: readonly MaterialId[] = [
  MaterialId.Sand,
  MaterialId.Water,
  MaterialId.Oil,
  MaterialId.Stone,
  MaterialId.Wood,
  MaterialId.Glass,
  MaterialId.Metal,
  MaterialId.Ice,
  MaterialId.Fire,
  MaterialId.Acid,
  MaterialId.Seed,
  MaterialId.Plant,
  MaterialId.Spark,
  MaterialId.Steam,
  MaterialId.Smoke,
  MaterialId.Empty,
];

export function isValidMaterialId(value: number): value is MaterialId {
  return Number.isInteger(value) && value >= 0 && value < MATERIAL_COUNT;
}

export function getMaterial(id: number): MaterialDef {
  if (!isValidMaterialId(id)) {
    return MATERIALS[MaterialId.Empty]!;
  }
  return MATERIALS[id]!;
}

export function clampTemp(tempC: number): number {
  if (!Number.isFinite(tempC)) {
    return AMBIENT_TEMP_C;
  }
  if (tempC < MIN_TEMP_C) return MIN_TEMP_C;
  if (tempC > MAX_TEMP_C) return MAX_TEMP_C;
  return Math.round(tempC);
}
