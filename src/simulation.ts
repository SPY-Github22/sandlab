/**
 * Pure cellular automaton physics, thermodynamics, and chemistry engine.
 * Flat lookup tables and vertical velocity keep 480×320 running smoothly at 60 FPS.
 * Zero DOM dependencies — runs identically in browser and Node 22.
 */

import { CHUNK_SIZE, Grid } from './grid.js';
import {
  AMBIENT_TEMP_C,
  MATERIAL_COUNT,
  MATERIALS,
  MaterialId,
  clampTemp,
} from './materials.js';

// Precomputed flat material tables avoid object allocation/lookup in hot loops.
const MAT_DENSITY = new Uint8Array(MATERIAL_COUNT);
const MAT_DISPERSION = new Uint8Array(MATERIAL_COUNT);
const MAT_CONDUCTIVITY = new Float32Array(MATERIAL_COUNT);
const MAT_FLAMMABILITY = new Float32Array(MATERIAL_COUNT);
const MAT_CORRODIBLE = new Uint8Array(MATERIAL_COUNT);
const MAT_IS_SOLID_OR_POWDER = new Uint8Array(MATERIAL_COUNT);
const MAT_IS_GAS_OR_ENERGY = new Uint8Array(MATERIAL_COUNT);

for (let id = 0; id < MATERIAL_COUNT; id++) {
  const def = MATERIALS[id]!;
  MAT_DENSITY[id] = def.density;
  MAT_DISPERSION[id] = def.dispersion;
  MAT_CONDUCTIVITY[id] = def.conductivity;
  MAT_FLAMMABILITY[id] = def.flammability;
  MAT_CORRODIBLE[id] = def.corrodible ? 1 : 0;
  MAT_IS_SOLID_OR_POWDER[id] = def.state === 'solid' || def.state === 'powder' ? 1 : 0;
  MAT_IS_GAS_OR_ENERGY[id] = def.state === 'gas' || def.state === 'energy' ? 1 : 0;
}

const NEIGHBORS_4: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const NEIGHBORS_8: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];

const MAX_FALL_SPEED = 4;

function canDisplace(targetMat: number, myDensity: number): boolean {
  if (targetMat === MaterialId.Empty) return true;
  if (MAT_IS_SOLID_OR_POWDER[targetMat] === 1) return false;
  return (MAT_DENSITY[targetMat] ?? 0) < myDensity;
}

function canGasDisplace(targetMat: number): boolean {
  return targetMat === MaterialId.Empty || MAT_IS_GAS_OR_ENERGY[targetMat] === 1;
}

function diffuseHeat(grid: Grid): void {
  const { width, height, material, temp, tempScratch, chunksX, chunksY, chunkThermal, chunkThermalNext } =
    grid;
  const maxX = width - 1;
  const maxY = height - 1;

  // Fast exit when every chunk is at ambient temperature (avoids 307 KB buffer copy).
  let hasAnyThermal = false;
  for (let c = 0; c < grid.chunkCount; c++) {
    if (chunkThermal[c] === 1) {
      hasAnyThermal = true;
      break;
    }
  }
  if (!hasAnyThermal) {
    grid.thermalChunks = 0;
    return;
  }

  // Copy current temperatures first so skipped cold chunks stay exact.
  tempScratch.set(temp);
  chunkThermalNext.fill(0);
  let activeThermal = 0;

  for (let cy = 0; cy < chunksY; cy++) {
    const cRow = cy * chunksX;
    const y0 = cy * CHUNK_SIZE;
    const y1 = Math.min(height, y0 + CHUNK_SIZE);

    for (let cx = 0; cx < chunksX; cx++) {
      const cIdx = cRow + cx;
      if (chunkThermal[cIdx] === 0) continue;

      const x0 = cx * CHUNK_SIZE;
      const x1 = Math.min(width, x0 + CHUNK_SIZE);
      let chunkHasHeat = false;
      let chunkChanged = false;

      for (let y = y0; y < y1; y++) {
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          const i = row + x;
          const mat = material[i] ?? 0;
          const tSelf = temp[i] ?? AMBIENT_TEMP_C;
          const selfCond = MAT_CONDUCTIVITY[mat] ?? 0.08;

          let delta = 0;

          if (x > 0) {
            const j = i - 1;
            const tN = temp[j] ?? AMBIENT_TEMP_C;
            if (tN !== tSelf) {
              const nCond = MAT_CONDUCTIVITY[material[j] ?? 0] ?? 0.08;
              const k = selfCond < nCond ? selfCond : nCond;
              delta += (tN - tSelf) * k * 0.24;
            }
          }
          if (x < maxX) {
            const j = i + 1;
            const tN = temp[j] ?? AMBIENT_TEMP_C;
            if (tN !== tSelf) {
              const nCond = MAT_CONDUCTIVITY[material[j] ?? 0] ?? 0.08;
              const k = selfCond < nCond ? selfCond : nCond;
              delta += (tN - tSelf) * k * 0.24;
            }
          }
          if (y > 0) {
            const j = i - width;
            const tN = temp[j] ?? AMBIENT_TEMP_C;
            if (tN !== tSelf) {
              const nCond = MAT_CONDUCTIVITY[material[j] ?? 0] ?? 0.08;
              const k = selfCond < nCond ? selfCond : nCond;
              delta += (tN - tSelf) * k * 0.24;
            }
          }
          if (y < maxY) {
            const j = i + width;
            const tN = temp[j] ?? AMBIENT_TEMP_C;
            if (tN !== tSelf) {
              const nCond = MAT_CONDUCTIVITY[material[j] ?? 0] ?? 0.08;
              const k = selfCond < nCond ? selfCond : nCond;
              delta += (tN - tSelf) * k * 0.24;
            }
          }

          const coolRate = mat === MaterialId.Empty ? 0.025 : mat === MaterialId.Steam ? 0.012 : 0.003;
          delta += (AMBIENT_TEMP_C - tSelf) * coolRate;

          if (mat === MaterialId.Fire && tSelf < 980) {
            delta += 32;
          } else if (mat === MaterialId.Ice && tSelf > -8 && tSelf < 1) {
            delta -= 0.45;
          }

          const nextT = clampTemp(tSelf + delta);
          tempScratch[i] = nextT;

          if (nextT !== tSelf) {
            chunkChanged = true;
            // Wake cell's simulation chunk if temperature can trigger a phase change.
            if (mat === MaterialId.Water && (nextT <= -1 || nextT >= 100)) {
              grid.chunkDirtyNext[cIdx] = 1;
            } else if (mat === MaterialId.Ice && nextT >= 2) {
              grid.chunkDirtyNext[cIdx] = 1;
            } else if (mat === MaterialId.Sand && nextT >= 900) {
              grid.chunkDirtyNext[cIdx] = 1;
            } else if (mat === MaterialId.Oil && nextT >= 190) {
              grid.chunkDirtyNext[cIdx] = 1;
            } else if (mat === MaterialId.Wood && nextT >= 280) {
              grid.chunkDirtyNext[cIdx] = 1;
            } else if (mat === MaterialId.Plant && nextT >= 230) {
              grid.chunkDirtyNext[cIdx] = 1;
            } else if (mat === MaterialId.Steam && nextT <= 85) {
              grid.chunkDirtyNext[cIdx] = 1;
            }
          }

          if (nextT < AMBIENT_TEMP_C - 1 || nextT > AMBIENT_TEMP_C + 1) {
            chunkHasHeat = true;
          }
        }
      }

      if (chunkHasHeat || chunkChanged) {
        activeThermal++;
        chunkThermalNext[cIdx] = 1;
        // Propagate thermal wake to immediate neighbor chunks so heat flows seamlessly.
        if (chunkHasHeat) {
          if (cx > 0) chunkThermalNext[cIdx - 1] = 1;
          if (cx + 1 < chunksX) chunkThermalNext[cIdx + 1] = 1;
          if (cy > 0) chunkThermalNext[cIdx - chunksX] = 1;
          if (cy + 1 < chunksY) chunkThermalNext[cIdx + chunksX] = 1;
        }
        if (chunkChanged) {
          grid.movedLastTick++;
        }
      }
    }
  }

  temp.set(tempScratch);
  const swap = grid.chunkThermal;
  grid.chunkThermal = chunkThermalNext;
  grid.chunkThermalNext = swap;
  grid.thermalChunks = activeThermal;
}

/** Move a falling powder with gravity acceleration and organic angle of repose. */
function tryMovePowder(grid: Grid, x: number, y: number, i: number, density: number): boolean {
  const { width, height, material, velY } = grid;
  if (y + 1 >= height) {
    velY[i] = 0;
    return false;
  }

  const below = i + width;
  if (canDisplace(material[below] ?? 0, density)) {
    const speed = Math.min(MAX_FALL_SPEED, (velY[i] ?? 0) + 1);
    let destIdx = below;
    let curY = y + 1;

    // Step through clear air cells based on current velocity for weighty falls.
    for (let s = 1; s < speed && curY + 1 < height; s++) {
      const nextIdx = destIdx + width;
      if (material[nextIdx] === MaterialId.Empty) {
        destIdx = nextIdx;
        curY++;
      } else {
        break;
      }
    }

    velY[i] = speed;
    grid.swapIndices(i, destIdx);
    return true;
  }

  // Slight impact damping + natural diagonal slip.
  velY[i] = 0;
  const firstLeft = (grid.nextUint32() & 1) === 0;
  const dx1 = firstLeft ? -1 : 1;
  const dx2 = -dx1;

  const nx1 = x + dx1;
  if (nx1 >= 0 && nx1 < width && canDisplace(material[below + dx1] ?? 0, density)) {
    grid.swapIndices(i, below + dx1);
    return true;
  }

  const nx2 = x + dx2;
  if (nx2 >= 0 && nx2 < width && canDisplace(material[below + dx2] ?? 0, density)) {
    grid.swapIndices(i, below + dx2);
    return true;
  }

  return false;
}

/** Move a liquid with acceleration, surface splashing, and wide horizontal leveling. */
function tryMoveLiquid(
  grid: Grid,
  x: number,
  y: number,
  i: number,
  density: number,
  dispersion: number,
  allowSplash: boolean,
): boolean {
  const { width, height, material, velY } = grid;
  const prevVel = velY[i] ?? 0;

  if (y + 1 < height) {
    const below = i + width;
    if (canDisplace(material[below] ?? 0, density)) {
      const speed = Math.min(MAX_FALL_SPEED, prevVel + 1);
      let destIdx = below;
      let curY = y + 1;

      for (let s = 1; s < speed && curY + 1 < height; s++) {
        const nextIdx = destIdx + width;
        if (material[nextIdx] === MaterialId.Empty) {
          destIdx = nextIdx;
          curY++;
        } else {
          break;
        }
      }

      velY[i] = speed;
      grid.swapIndices(i, destIdx);
      return true;
    }

    // Realistic splash: fast-falling liquid hitting a surface kicks out laterally.
    if (allowSplash && prevVel >= 3 && y > 0 && grid.rand() < 0.35) {
      const dir = (grid.nextUint32() & 1) === 0 ? -1 : 1;
      const sx = x + dir;
      if (sx >= 0 && sx < width && material[y * width + sx - width] === MaterialId.Empty) {
        velY[i] = 0;
        grid.swapIndices(i, y * width + sx - width);
        return true;
      }
    }

    velY[i] = 0;

    const firstLeft = (grid.nextUint32() & 1) === 0;
    const dx1 = firstLeft ? -1 : 1;
    const dx2 = -dx1;

    if (x + dx1 >= 0 && x + dx1 < width && canDisplace(material[below + dx1] ?? 0, density)) {
      grid.swapIndices(i, below + dx1);
      return true;
    }
    if (x + dx2 >= 0 && x + dx2 < width && canDisplace(material[below + dx2] ?? 0, density)) {
      grid.swapIndices(i, below + dx2);
      return true;
    }
  } else {
    velY[i] = 0;
  }

  // Horizontal dispersion scans preferred side first for crisp level pools.
  const firstLeft = (grid.nextUint32() & 1) === 0;
  const row = y * width;
  for (let side = 0; side < 2; side++) {
    const dir = (side === 0 ? firstLeft : !firstLeft) ? -1 : 1;
    let targetIdx = -1;
    for (let step = 1; step <= dispersion; step++) {
      const nx = x + dir * step;
      if (nx < 0 || nx >= width) break;
      const ni = row + nx;
      if (canDisplace(material[ni] ?? 0, density)) {
        targetIdx = ni;
      } else {
        break;
      }
    }
    if (targetIdx !== -1) {
      grid.swapIndices(i, targetIdx);
      return true;
    }
  }

  return false;
}

/** Rise gases/flames with gentle convective lateral swirl. */
function tryMoveGas(grid: Grid, x: number, y: number, i: number, dispersion: number): boolean {
  const { width, material, tick } = grid;
  const wind = Math.sin(y * 0.075 + tick * 0.055);
  const windBias = wind > 0.28 ? 1 : wind < -0.28 ? -1 : 0;

  if (y > 0) {
    const above = i - width;
    const drift = windBias !== 0 && grid.rand() < 0.5 ? windBias : grid.randInt(3) - 1;
    const nx = x + drift;
    if (nx >= 0 && nx < width && canGasDisplace(material[above + drift] ?? 0)) {
      const dest = above + drift;
      if (material[dest] === MaterialId.Empty) {
        grid.swapIndices(i, dest);
        return true;
      }
    }
    if (material[above] === MaterialId.Empty) {
      grid.swapIndices(i, above);
      return true;
    }
  }

  const dir = windBias !== 0 && grid.rand() < 0.65 ? windBias : (grid.nextUint32() & 1) === 0 ? -1 : 1;
  const row = y * width;
  for (let step = 1; step <= dispersion; step++) {
    const nx = x + dir * step;
    if (nx < 0 || nx >= width) break;
    const ni = row + nx;
    if (material[ni] === MaterialId.Empty) {
      grid.swapIndices(i, ni);
      return true;
    }
    break;
  }

  return false;
}

function stepSand(grid: Grid, x: number, y: number, i: number): void {
  if ((grid.temp[i] ?? AMBIENT_TEMP_C) >= 900) {
    grid.setIndex(i, MaterialId.Glass, grid.temp[i]);
    grid.updated[i] = grid.stepStamp;
    return;
  }
  tryMovePowder(grid, x, y, i, MAT_DENSITY[MaterialId.Sand] ?? 70);
}

function stepWater(grid: Grid, x: number, y: number, i: number): void {
  const t = grid.temp[i] ?? AMBIENT_TEMP_C;
  if (t <= -1) {
    grid.setIndex(i, MaterialId.Ice, Math.min(t, -4));
    grid.updated[i] = grid.stepStamp;
    return;
  }
  if (t >= 100) {
    grid.setIndex(i, MaterialId.Steam, Math.max(t, 125));
    grid.updated[i] = grid.stepStamp;
    return;
  }

  const { width, height, material } = grid;
  if (x + 1 < width && material[i + 1] === MaterialId.Fire) {
    grid.setIndex(i + 1, MaterialId.Steam, 145);
    grid.setIndex(i, MaterialId.Steam, 125);
    grid.updated[i] = grid.stepStamp;
    grid.updated[i + 1] = grid.stepStamp;
    return;
  }
  if (x > 0 && material[i - 1] === MaterialId.Fire) {
    grid.setIndex(i - 1, MaterialId.Steam, 145);
    grid.setIndex(i, MaterialId.Steam, 125);
    grid.updated[i] = grid.stepStamp;
    grid.updated[i - 1] = grid.stepStamp;
    return;
  }
  if (y + 1 < height && material[i + width] === MaterialId.Fire) {
    grid.setIndex(i + width, MaterialId.Steam, 145);
    grid.setIndex(i, MaterialId.Steam, 125);
    grid.updated[i] = grid.stepStamp;
    grid.updated[i + width] = grid.stepStamp;
    return;
  }
  if (y > 0 && material[i - width] === MaterialId.Fire) {
    grid.setIndex(i - width, MaterialId.Steam, 145);
    grid.setIndex(i, MaterialId.Steam, 125);
    grid.updated[i] = grid.stepStamp;
    grid.updated[i - width] = grid.stepStamp;
    return;
  }

  tryMoveLiquid(
    grid,
    x,
    y,
    i,
    MAT_DENSITY[MaterialId.Water] ?? 40,
    MAT_DISPERSION[MaterialId.Water] ?? 5,
    true,
  );
}

function stepIce(grid: Grid, i: number): void {
  const t = grid.temp[i] ?? AMBIENT_TEMP_C;
  if (t >= 2) {
    grid.setIndex(i, MaterialId.Water, Math.max(t, 4));
    grid.updated[i] = grid.stepStamp;
  }
}

function stepOil(grid: Grid, x: number, y: number, i: number): void {
  const t = grid.temp[i] ?? AMBIENT_TEMP_C;
  if (t >= 190 && grid.rand() < 0.35) {
    grid.setIndex(i, MaterialId.Fire, 1280);
    grid.updated[i] = grid.stepStamp;
    return;
  }
  const { width, height, material } = grid;
  if (
    (x + 1 < width && material[i + 1] === MaterialId.Fire) ||
    (x > 0 && material[i - 1] === MaterialId.Fire) ||
    (y > 0 && material[i - width] === MaterialId.Fire) ||
    (y + 1 < height && material[i + width] === MaterialId.Fire)
  ) {
    grid.setIndex(i, MaterialId.Fire, 1320);
    grid.updated[i] = grid.stepStamp;
    return;
  }

  tryMoveLiquid(
    grid,
    x,
    y,
    i,
    MAT_DENSITY[MaterialId.Oil] ?? 28,
    MAT_DISPERSION[MaterialId.Oil] ?? 4,
    false,
  );
}

function stepAcid(grid: Grid, x: number, y: number, i: number): void {
  const start = grid.randInt(NEIGHBORS_4.length);
  for (let k = 0; k < NEIGHBORS_4.length; k++) {
    const pair = NEIGHBORS_4[(start + k) % NEIGHBORS_4.length]!;
    const nx = x + pair[0];
    const ny = y + pair[1];
    if (!grid.inBounds(nx, ny)) continue;
    const ni = grid.index(nx, ny);
    const nMat = grid.material[ni] ?? 0;
    if (MAT_CORRODIBLE[nMat] === 1) {
      grid.wakeIndex(i, 2, false);
      if (grid.rand() < 0.24) {
        grid.setIndex(ni, MaterialId.Smoke, 105);
        grid.updated[ni] = grid.stepStamp;
        if (grid.rand() < 0.52) {
          grid.setIndex(i, MaterialId.Empty, 60);
          grid.updated[i] = grid.stepStamp;
          return;
        }
        grid.temp[i] = clampTemp((grid.temp[i] ?? 34) + 14);
        break;
      }
    }
  }

  tryMoveLiquid(
    grid,
    x,
    y,
    i,
    MAT_DENSITY[MaterialId.Acid] ?? 48,
    MAT_DISPERSION[MaterialId.Acid] ?? 4,
    false,
  );
}

function stepFire(grid: Grid, x: number, y: number, i: number): void {
  const currentLife = grid.life[i] ?? 0;
  if (currentLife <= 1) {
    if (grid.rand() < 0.5) {
      grid.setIndex(i, MaterialId.Smoke, 120);
    } else {
      grid.setIndex(i, MaterialId.Empty, 95);
    }
    grid.updated[i] = grid.stepStamp;
    return;
  }
  grid.life[i] = currentLife - 1;
  grid.temp[i] = clampTemp(Math.max(grid.temp[i] ?? 900, 960));
  grid.wakeIndex(i, 2, true);

  for (const [dx, dy] of NEIGHBORS_4) {
    const nx = x + dx;
    const ny = y + dy;
    if (!grid.inBounds(nx, ny)) continue;
    const ni = grid.index(nx, ny);
    const nMat = grid.material[ni] ?? 0;
    if (nMat === MaterialId.Water) {
      grid.setIndex(i, MaterialId.Steam, 145);
      grid.setIndex(ni, MaterialId.Steam, 125);
      grid.updated[i] = grid.stepStamp;
      grid.updated[ni] = grid.stepStamp;
      return;
    }

    const flam = MAT_FLAMMABILITY[nMat] ?? 0;
    if (flam > 0) {
      grid.temp[ni] = clampTemp((grid.temp[ni] ?? AMBIENT_TEMP_C) + 220);
      if (grid.rand() < flam * 0.65) {
        grid.setIndex(ni, MaterialId.Fire, nMat === MaterialId.Oil ? 1320 : 1080);
        grid.updated[ni] = grid.stepStamp;
      }
    } else if (nMat === MaterialId.Sand) {
      grid.temp[ni] = clampTemp((grid.temp[ni] ?? AMBIENT_TEMP_C) + 125);
    }
  }

  tryMoveGas(grid, x, y, i, MAT_DISPERSION[MaterialId.Fire] ?? 2);
}

function stepSteam(grid: Grid, x: number, y: number, i: number): void {
  const t = grid.temp[i] ?? 100;
  const currentLife = grid.life[i] ?? 0;

  if (t <= 85 || (currentLife <= 1 && t < 110)) {
    grid.setIndex(i, MaterialId.Water, Math.min(t, 76));
    grid.updated[i] = grid.stepStamp;
    return;
  }
  if (currentLife > 1) {
    grid.life[i] = currentLife - 1;
    grid.wakeIndex(i, 2, false);
  }

  tryMoveGas(grid, x, y, i, MAT_DISPERSION[MaterialId.Steam] ?? 3);
}

function stepSmoke(grid: Grid, x: number, y: number, i: number): void {
  const currentLife = grid.life[i] ?? 0;
  if (currentLife <= 1) {
    grid.setIndex(i, MaterialId.Empty);
    grid.updated[i] = grid.stepStamp;
    return;
  }
  grid.life[i] = currentLife - 1;
  grid.wakeIndex(i, 2, false);
  tryMoveGas(grid, x, y, i, MAT_DISPERSION[MaterialId.Smoke] ?? 3);
}

function stepSeed(grid: Grid, x: number, y: number, i: number): void {
  for (const [dx, dy] of NEIGHBORS_4) {
    const nx = x + dx;
    const ny = y + dy;
    if (!grid.inBounds(nx, ny)) continue;
    const ni = grid.index(nx, ny);
    if (grid.material[ni] === MaterialId.Water) {
      grid.setIndex(i, MaterialId.Plant);
      grid.setIndex(ni, MaterialId.Empty);
      grid.updated[i] = grid.stepStamp;
      grid.updated[ni] = grid.stepStamp;
      return;
    }
  }
  tryMovePowder(grid, x, y, i, MAT_DENSITY[MaterialId.Seed] ?? 62);
}

function stepPlant(grid: Grid, x: number, y: number, i: number): void {
  const t = grid.temp[i] ?? AMBIENT_TEMP_C;
  if (t >= 230 && grid.rand() < 0.45) {
    grid.setIndex(i, MaterialId.Fire, 980);
    grid.updated[i] = grid.stepStamp;
    return;
  }

  // Nourished plants sprout curving upward shoots and occasional leaf buds.
  for (const [dx, dy] of NEIGHBORS_4) {
    const nx = x + dx;
    const ny = y + dy;
    if (!grid.inBounds(nx, ny)) continue;
    const ni = grid.index(nx, ny);
    if (grid.material[ni] === MaterialId.Water) {
      grid.wakeIndex(i, 2, false);
      if (grid.rand() < 0.085) {
        const lean = grid.randInt(5) - 2;
        const gx = x + (lean < -1 ? -1 : lean > 1 ? 1 : 0);
        const gy = grid.rand() < 0.8 ? y - 1 : y;
        if (grid.inBounds(gx, gy) && grid.getMaterial(gx, gy) === MaterialId.Empty) {
          const gi = grid.index(gx, gy);
          grid.setIndex(gi, MaterialId.Plant);
          grid.setIndex(ni, MaterialId.Empty);
          grid.updated[gi] = grid.stepStamp;
          grid.updated[ni] = grid.stepStamp;
          return;
        }
      }
    }
  }
}

function stepWood(grid: Grid, i: number): void {
  const t = grid.temp[i] ?? AMBIENT_TEMP_C;
  if (t >= 280 && grid.rand() < 0.14) {
    grid.setIndex(i, MaterialId.Fire, 1080);
    grid.updated[i] = grid.stepStamp;
  }
}

function stepSpark(grid: Grid, x: number, y: number, i: number): void {
  const currentLife = grid.life[i] ?? 0;
  if (currentLife <= 1) {
    grid.setIndex(i, MaterialId.Empty, 48);
    grid.updated[i] = grid.stepStamp;
    return;
  }
  grid.life[i] = currentLife - 1;
  grid.wakeIndex(i, 2, true);

  for (const [dx, dy] of NEIGHBORS_8) {
    const nx = x + dx;
    const ny = y + dy;
    if (!grid.inBounds(nx, ny)) continue;
    const ni = grid.index(nx, ny);
    const nMat = grid.material[ni] ?? 0;

    if (nMat === MaterialId.Metal) {
      grid.temp[ni] = clampTemp((grid.temp[ni] ?? AMBIENT_TEMP_C) + 90);
      if (grid.rand() < 0.58) {
        const arcDir = NEIGHBORS_4[grid.randInt(NEIGHBORS_4.length)]!;
        const ax = nx + arcDir[0];
        const ay = ny + arcDir[1];
        if (grid.inBounds(ax, ay) && grid.getMaterial(ax, ay) === MaterialId.Empty) {
          const ai = grid.index(ax, ay);
          if (grid.updated[ai] !== grid.stepStamp) {
            grid.setIndex(ai, MaterialId.Spark, 620);
            grid.life[ai] = Math.max(2, currentLife - 1);
            grid.updated[ai] = grid.stepStamp;
          }
        }
      }
    } else if ((MAT_FLAMMABILITY[nMat] ?? 0) > 0 && grid.rand() < 0.7) {
      grid.setIndex(ni, MaterialId.Fire, 1240);
      grid.updated[ni] = grid.stepStamp;
    } else if (nMat === MaterialId.Water && grid.rand() < 0.3) {
      grid.setIndex(ni, MaterialId.Steam, 130);
      grid.updated[ni] = grid.stepStamp;
    }
  }

  const dx = grid.randInt(3) - 1;
  const dy = grid.randInt(3) - 1;
  if (dx !== 0 || dy !== 0) {
    const nx = x + dx;
    const ny = y + dy;
    if (grid.inBounds(nx, ny) && grid.getMaterial(nx, ny) === MaterialId.Empty) {
      grid.swapIndices(i, grid.index(nx, ny));
    }
  }
}

/** Advance the entire world by one deterministic simulation tick (sleeping static chunks). */
export function stepSimulation(grid: Grid): void {
  grid.beginStep();
  const { width, height, material, updated, stepStamp, chunksX, chunksY, chunkAwake } = grid;
  const scanLeftToRight = (grid.tick & 1) === 0;
  const startX = scanLeftToRight ? 0 : width - 1;
  const endX = scanLeftToRight ? width : -1;
  const stepX = scanLeftToRight ? 1 : -1;

  // Bottom-up pass skips sleeping chunks entirely (0 ns for idle 16×16 regions).
  if (grid.activeChunks > 0) {
    for (let y = height - 1; y >= 0; y--) {
      const cyRow = ((y / CHUNK_SIZE) | 0) * chunksX;
      const row = y * width;

      for (let cxIdx = 0; cxIdx < chunksX; cxIdx++) {
        const cx = scanLeftToRight ? cxIdx : chunksX - 1 - cxIdx;
        if (chunkAwake[cyRow + cx] === 0) continue;

        const cxStart = cx * CHUNK_SIZE;
        const cxEnd = Math.min(width, cxStart + CHUNK_SIZE);
        const x0 = scanLeftToRight ? cxStart : cxEnd - 1;
        const x1 = scanLeftToRight ? cxEnd : cxStart - 1;

        for (let x = x0; x !== x1; x += stepX) {
          const i = row + x;
          if (updated[i] === stepStamp) continue;

          const mat = material[i] ?? 0;
          if (mat === 0) continue;

          switch (mat) {
            case MaterialId.Stone:
            case MaterialId.Glass:
            case MaterialId.Metal:
            case MaterialId.Steam:
            case MaterialId.Smoke:
              break;
            case MaterialId.Sand:
              stepSand(grid, x, y, i);
              break;
            case MaterialId.Water:
              stepWater(grid, x, y, i);
              break;
            case MaterialId.Oil:
              stepOil(grid, x, y, i);
              break;
            case MaterialId.Wood:
              stepWood(grid, i);
              break;
            case MaterialId.Ice:
              stepIce(grid, i);
              break;
            case MaterialId.Acid:
              stepAcid(grid, x, y, i);
              break;
            case MaterialId.Fire:
              stepFire(grid, x, y, i);
              break;
            case MaterialId.Seed:
              stepSeed(grid, x, y, i);
              break;
            case MaterialId.Plant:
              stepPlant(grid, x, y, i);
              break;
            case MaterialId.Spark:
              stepSpark(grid, x, y, i);
              break;
          }
        }
      }
    }

    // Top-down pass lets rising gases ascend cleanly without colliding with themselves.
    for (let y = 0; y < height; y++) {
      const cyRow = ((y / CHUNK_SIZE) | 0) * chunksX;
      const row = y * width;

      for (let cxIdx = 0; cxIdx < chunksX; cxIdx++) {
        const cx = scanLeftToRight ? cxIdx : chunksX - 1 - cxIdx;
        if (chunkAwake[cyRow + cx] === 0) continue;

        const cxStart = cx * CHUNK_SIZE;
        const cxEnd = Math.min(width, cxStart + CHUNK_SIZE);
        const x0 = scanLeftToRight ? cxStart : cxEnd - 1;
        const x1 = scanLeftToRight ? cxEnd : cxStart - 1;

        for (let x = x0; x !== x1; x += stepX) {
          const i = row + x;
          if (updated[i] === stepStamp) continue;

          const mat = material[i] ?? 0;
          if (mat === MaterialId.Steam) {
            stepSteam(grid, x, y, i);
          } else if (mat === MaterialId.Smoke) {
            stepSmoke(grid, x, y, i);
          }
        }
      }
    }
  }
  void startX;
  void endX;

  // Diffuse heat every second tick, strictly inside active thermal chunks.
  if ((grid.tick & 1) === 0 && chunksY > 0) {
    diffuseHeat(grid);
  }

  grid.tick++;
}
