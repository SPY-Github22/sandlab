/**
 * Versioned RLE-compressed JSON snapshot serializer, strict validator, and undo stack.
 * Zero DOM dependencies — safe to import in both browser and Node tests.
 */

import { Grid, RawGridState } from './grid.js';
import {
  AMBIENT_TEMP_C,
  MAX_TEMP_C,
  MIN_TEMP_C,
  isValidMaterialId,
} from './materials.js';

export const SNAPSHOT_FORMAT = 'sandlab-snapshot';
export const SNAPSHOT_VERSION = 1;
export const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
export const MAX_LIFE_VALUE = 5000;
export const DEFAULT_MAX_UNDO = 12;

export type RleRun = readonly [number, number];

export interface SnapshotPayload {
  readonly format: typeof SNAPSHOT_FORMAT;
  readonly version: typeof SNAPSHOT_VERSION;
  readonly width: number;
  readonly height: number;
  readonly tick: number;
  readonly material: readonly RleRun[];
  readonly temp: readonly RleRun[];
  readonly life: readonly RleRun[];
}

export type SnapshotImportResult =
  | { readonly ok: true; readonly state: RawGridState }
  | { readonly ok: false; readonly error: string };

interface NumericArrayLike {
  readonly length: number;
  readonly [index: number]: number;
}

function encodeRle(values: NumericArrayLike): RleRun[] {
  const runs: RleRun[] = [];
  if (values.length === 0) return runs;

  let current = values[0] ?? 0;
  let count = 1;
  for (let i = 1; i < values.length; i++) {
    const v = values[i] ?? 0;
    if (v === current) {
      count++;
    } else {
      runs.push([current, count]);
      current = v;
      count = 1;
    }
  }
  runs.push([current, count]);
  return runs;
}

function decodeRle(
  raw: unknown,
  expectedLength: number,
  label: string,
  validateValue: (value: number) => string | null,
): { ok: true; data: number[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, error: `Snapshot "${label}" must be an array of [value, count] runs.` };
  }
  if (raw.length === 0 && expectedLength > 0) {
    return { ok: false, error: `Snapshot "${label}" is empty.` };
  }

  const out = new Array<number>(expectedLength);
  let cursor = 0;

  for (let r = 0; r < raw.length; r++) {
    const entry: unknown = raw[r];
    if (!Array.isArray(entry) || entry.length !== 2) {
      return { ok: false, error: `Invalid RLE pair at ${label}[${r}].` };
    }
    const value: unknown = entry[0];
    const count: unknown = entry[1];

    if (typeof value !== 'number' || !Number.isInteger(value)) {
      return { ok: false, error: `Non-integer value at ${label}[${r}].` };
    }
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
      return { ok: false, error: `Invalid run length at ${label}[${r}].` };
    }
    if (count > expectedLength || cursor + count > expectedLength) {
      return { ok: false, error: `RLE overflow in "${label}" at run ${r}.` };
    }

    const valueError = validateValue(value);
    if (valueError !== null) {
      return { ok: false, error: `${label}[${r}]: ${valueError}` };
    }

    for (let k = 0; k < count; k++) {
      out[cursor++] = value;
    }
  }

  if (cursor !== expectedLength) {
    return {
      ok: false,
      error: `Snapshot "${label}" decoded to ${cursor} cells, expected ${expectedLength}.`,
    };
  }

  return { ok: true, data: out };
}

export function serializeSnapshot(grid: Grid): string {
  const payload: SnapshotPayload = {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    width: grid.width,
    height: grid.height,
    tick: grid.tick,
    material: encodeRle(grid.material),
    temp: encodeRle(grid.temp),
    life: encodeRle(grid.life),
  };
  return JSON.stringify(payload);
}

function deriveColorVar(width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  let x = 0x9e3779b9;
  for (let i = 0; i < out.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

export function parseSnapshot(
  jsonText: string,
  expectedWidth: number,
  expectedHeight: number,
): SnapshotImportResult {
  if (typeof jsonText !== 'string' || jsonText.trim().length === 0) {
    return { ok: false, error: 'Snapshot file is empty.' };
  }
  if (jsonText.length > MAX_SNAPSHOT_BYTES) {
    return { ok: false, error: 'Snapshot exceeds maximum allowed size (4 MB).' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'Snapshot is not valid JSON.' };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: 'Snapshot root must be a JSON object.' };
  }

  const obj = parsed as Record<string, unknown>;

  if (obj['format'] !== SNAPSHOT_FORMAT) {
    return { ok: false, error: `Unsupported snapshot format (expected "${SNAPSHOT_FORMAT}").` };
  }
  if (obj['version'] !== SNAPSHOT_VERSION) {
    return { ok: false, error: `Unsupported snapshot version (expected ${SNAPSHOT_VERSION}).` };
  }

  const width = obj['width'];
  const height = obj['height'];
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isInteger(width) ||
    !Number.isInteger(height)
  ) {
    return { ok: false, error: 'Snapshot dimensions must be integers.' };
  }
  if (width !== expectedWidth || height !== expectedHeight) {
    return {
      ok: false,
      error: `Snapshot size ${width}×${height} does not match grid ${expectedWidth}×${expectedHeight}.`,
    };
  }

  const tick = obj['tick'];
  if (typeof tick !== 'number' || !Number.isInteger(tick) || tick < 0 || tick > 1_000_000_000) {
    return { ok: false, error: 'Snapshot tick must be a non-negative integer.' };
  }

  const expectedSize = width * height;

  const matResult = decodeRle(obj['material'], expectedSize, 'material', (v) =>
    isValidMaterialId(v) ? null : `Unknown material id ${v}.`,
  );
  if (!matResult.ok) return matResult;

  let tempArr: Int16Array;
  if (obj['temp'] === undefined) {
    tempArr = new Int16Array(expectedSize);
    tempArr.fill(AMBIENT_TEMP_C);
  } else {
    const tempResult = decodeRle(obj['temp'], expectedSize, 'temp', (v) =>
      v >= MIN_TEMP_C && v <= MAX_TEMP_C
        ? null
        : `Temperature ${v} °C outside [${MIN_TEMP_C}, ${MAX_TEMP_C}].`,
    );
    if (!tempResult.ok) return tempResult;
    tempArr = Int16Array.from(tempResult.data);
  }

  let lifeArr: Uint16Array;
  if (obj['life'] === undefined) {
    lifeArr = new Uint16Array(expectedSize);
  } else {
    const lifeResult = decodeRle(obj['life'], expectedSize, 'life', (v) =>
      v >= 0 && v <= MAX_LIFE_VALUE ? null : `Life ${v} outside [0, ${MAX_LIFE_VALUE}].`,
    );
    if (!lifeResult.ok) return lifeResult;
    lifeArr = Uint16Array.from(lifeResult.data);
  }

  return {
    ok: true,
    state: {
      width,
      height,
      tick,
      material: Uint8Array.from(matResult.data),
      temp: tempArr,
      life: lifeArr,
      colorVar: deriveColorVar(width, height),
    },
  };
}

export class UndoStack {
  private readonly maxDepth: number;
  private readonly entries: RawGridState[] = [];

  constructor(maxDepth = DEFAULT_MAX_UNDO) {
    this.maxDepth = Math.max(1, Math.min(32, Math.floor(maxDepth)));
  }

  get size(): number {
    return this.entries.length;
  }

  push(grid: Grid): void {
    this.entries.push(grid.cloneState());
    if (this.entries.length > this.maxDepth) {
      this.entries.shift();
    }
  }

  popInto(grid: Grid): boolean {
    const previous = this.entries.pop();
    if (!previous) return false;
    return grid.restoreState(previous);
  }

  clear(): void {
    this.entries.length = 0;
  }
}
