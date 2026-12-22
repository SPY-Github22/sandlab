/**
 * Pure cellular automaton physics, thermodynamics, and chemistry engine.
 * Zero DOM dependencies — runs identically in browser and Node 22.
 */

import { Grid } from './grid.js';
import {
  AMBIENT_TEMP_C,
  MaterialId,
  clampTemp,
  getMaterial,
} from './materials.js';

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

function isEmptyOrLighterFluid(targetMat: MaterialId, myDensity: number): boolean {
  if (targetMat === MaterialId.Empty) return true;
  const target = getMaterial(targetMat);
  if (target.state === 'solid' || target.state === 'powder') return false;
  return target.density < myDensity;
}

function isEmptyOrGas(targetMat: MaterialId): boolean {
  if (targetMat === MaterialId.Empty) return true;
  const state = getMaterial(targetMat).state;
  return state === 'gas' || state === 'energy';
}

function diffuseHeat(grid: Grid): void {
  const { width, height, material, temp, tempScratch } = grid;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const mat = material[i] as MaterialId;
      const def = getMaterial(mat);
      const tSelf = temp[i] ?? AMBIENT_TEMP_C;

      let delta = 0;
      const selfCond = def.conductivity;

      if (x > 0) {
        const j = i - 1;
        const nCond = getMaterial(material[j] as MaterialId).conductivity;
        delta += ((temp[j] ?? AMBIENT_TEMP_C) - tSelf) * Math.min(selfCond, nCond) * 0.25;
      }
      if (x + 1 < width) {
        const j = i + 1;
        const nCond = getMaterial(material[j] as MaterialId).conductivity;
        delta += ((temp[j] ?? AMBIENT_TEMP_C) - tSelf) * Math.min(selfCond, nCond) * 0.25;
      }
      if (y > 0) {
        const j = i - width;
        const nCond = getMaterial(material[j] as MaterialId).conductivity;
        delta += ((temp[j] ?? AMBIENT_TEMP_C) - tSelf) * Math.min(selfCond, nCond) * 0.25;
      }
      if (y + 1 < height) {
        const j = i + width;
        const nCond = getMaterial(material[j] as MaterialId).conductivity;
        delta += ((temp[j] ?? AMBIENT_TEMP_C) - tSelf) * Math.min(selfCond, nCond) * 0.25;
      }

      // Gentle ambient relaxation so extreme temperatures settle realistically over time.
      const coolRate = mat === MaterialId.Empty ? 0.03 : mat === MaterialId.Steam ? 0.015 : 0.004;
      delta += (AMBIENT_TEMP_C - tSelf) * coolRate;

      // Persistent source temperatures for active Fire / Ice.
      if (mat === MaterialId.Fire && tSelf < 950) {
        delta += 28;
      } else if (mat === MaterialId.Ice && tSelf > -5 && tSelf < 1) {
        delta -= 0.4;
      }

      tempScratch[i] = clampTemp(tSelf + delta);
    }
  }

  temp.set(tempScratch);
}

function tryMovePowder(grid: Grid, x: number, y: number, i: number, density: number): boolean {
  const { width, height, material } = grid;
  if (y + 1 >= height) return false;

  const below = i + width;
  if (isEmptyOrLighterFluid(material[below] as MaterialId, density)) {
    grid.swapIndices(i, below);
    return true;
  }

  const firstLeft = (grid.nextUint32() & 1) === 0;
  const dx1 = firstLeft ? -1 : 1;
  const dx2 = -dx1;

  const nx1 = x + dx1;
  if (nx1 >= 0 && nx1 < width) {
    const diag1 = below + dx1;
    if (isEmptyOrLighterFluid(material[diag1] as MaterialId, density)) {
      grid.swapIndices(i, diag1);
      return true;
    }
  }

  const nx2 = x + dx2;
  if (nx2 >= 0 && nx2 < width) {
    const diag2 = below + dx2;
    if (isEmptyOrLighterFluid(material[diag2] as MaterialId, density)) {
      grid.swapIndices(i, diag2);
      return true;
    }
  }

  return false;
}

function tryMoveLiquid(
  grid: Grid,
  x: number,
  y: number,
  i: number,
  density: number,
  dispersion: number,
): boolean {
  const { width, height, material } = grid;

  if (y + 1 < height) {
    const below = i + width;
    if (isEmptyOrLighterFluid(material[below] as MaterialId, density)) {
      grid.swapIndices(i, below);
      return true;
    }

    const firstLeft = (grid.nextUint32() & 1) === 0;
    const dx1 = firstLeft ? -1 : 1;
    const dx2 = -dx1;

    if (x + dx1 >= 0 && x + dx1 < width) {
      const diag1 = below + dx1;
      if (isEmptyOrLighterFluid(material[diag1] as MaterialId, density)) {
        grid.swapIndices(i, diag1);
        return true;
      }
    }
    if (x + dx2 >= 0 && x + dx2 < width) {
      const diag2 = below + dx2;
      if (isEmptyOrLighterFluid(material[diag2] as MaterialId, density)) {
        grid.swapIndices(i, diag2);
        return true;
      }
    }
  }

  // Horizontal dispersion tries a random preferred side first for level settling.
  const firstLeft = (grid.nextUint32() & 1) === 0;
  for (let side = 0; side < 2; side++) {
    const dir = (side === 0 ? firstLeft : !firstLeft) ? -1 : 1;
    let targetIdx = -1;
    for (let step = 1; step <= dispersion; step++) {
      const nx = x + dir * step;
      if (nx < 0 || nx >= width) break;
      const ni = y * width + nx;
      if (isEmptyOrLighterFluid(material[ni] as MaterialId, density)) {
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

function tryMoveGas(grid: Grid, x: number, y: number, i: number, dispersion: number): boolean {
  const { width, material } = grid;

  if (y > 0) {
    const above = i - width;
    const drift = grid.randInt(3) - 1;
    const nx = x + drift;
    if (nx >= 0 && nx < width && isEmptyOrGas(material[above + drift] as MaterialId)) {
      const dest = above + drift;
      const destMat = material[dest] as MaterialId;
      if (destMat === MaterialId.Empty) {
        grid.swapIndices(i, dest);
        return true;
      }
    }
    if (material[above] === MaterialId.Empty) {
      grid.swapIndices(i, above);
      return true;
    }
  }

  const dir = (grid.nextUint32() & 1) === 0 ? -1 : 1;
  for (let step = 1; step <= dispersion; step++) {
    const nx = x + dir * step;
    if (nx < 0 || nx >= width) break;
    const ni = y * width + nx;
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
  tryMovePowder(grid, x, y, i, getMaterial(MaterialId.Sand).density);
}

function stepWater(grid: Grid, x: number, y: number, i: number): void {
  const t = grid.temp[i] ?? AMBIENT_TEMP_C;
  if (t <= -1) {
    grid.setIndex(i, MaterialId.Ice, Math.min(t, -4));
    grid.updated[i] = grid.stepStamp;
    return;
  }
  if (t >= 100) {
    grid.setIndex(i, MaterialId.Steam, Math.max(t, 120));
    grid.updated[i] = grid.stepStamp;
    return;
  }

  // Quench adjacent fire into steam.
  for (const [dx, dy] of NEIGHBORS_4) {
    const nx = x + dx;
    const ny = y + dy;
    if (!grid.inBounds(nx, ny)) continue;
    const ni = grid.index(nx, ny);
    if (grid.material[ni] === MaterialId.Fire) {
      grid.setIndex(ni, MaterialId.Steam, 140);
      grid.setIndex(i, MaterialId.Steam, 120);
      grid.updated[i] = grid.stepStamp;
      grid.updated[ni] = grid.stepStamp;
      return;
    }
  }

  const def = getMaterial(MaterialId.Water);
  tryMoveLiquid(grid, x, y, i, def.density, def.dispersion);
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
    grid.setIndex(i, MaterialId.Fire, 1250);
    grid.updated[i] = grid.stepStamp;
    return;
  }
  for (const [dx, dy] of NEIGHBORS_4) {
    const nx = x + dx;
    const ny = y + dy;
    if (!grid.inBounds(nx, ny)) continue;
    if (grid.getMaterial(nx, ny) === MaterialId.Fire) {
      grid.setIndex(i, MaterialId.Fire, 1280);
      grid.updated[i] = grid.stepStamp;
      return;
    }
  }
  const def = getMaterial(MaterialId.Oil);
  tryMoveLiquid(grid, x, y, i, def.density, def.dispersion);
}

function stepAcid(grid: Grid, x: number, y: number, i: number): void {
  // Check adjacent cells to corrode (Glass is strictly immune).
  const start = grid.randInt(NEIGHBORS_4.length);
  for (let k = 0; k < NEIGHBORS_4.length; k++) {
    const pair = NEIGHBORS_4[(start + k) % NEIGHBORS_4.length]!;
    const nx = x + pair[0];
    const ny = y + pair[1];
    if (!grid.inBounds(nx, ny)) continue;
    const ni = grid.index(nx, ny);
    const nMat = grid.material[ni] as MaterialId;
    if (getMaterial(nMat).corrodible && grid.rand() < 0.22) {
      grid.setIndex(ni, MaterialId.Smoke, 95);
      grid.updated[ni] = grid.stepStamp;
      if (grid.rand() < 0.55) {
        grid.setIndex(i, MaterialId.Empty, 55);
        grid.updated[i] = grid.stepStamp;
        return;
      }
      grid.temp[i] = clampTemp((grid.temp[i] ?? 34) + 12);
      break;
    }
  }

  const def = getMaterial(MaterialId.Acid);
  tryMoveLiquid(grid, x, y, i, def.density, def.dispersion);
}

function stepFire(grid: Grid, x: number, y: number, i: number): void {
  const currentLife = grid.life[i] ?? 0;
  if (currentLife <= 1) {
    if (grid.rand() < 0.45) {
      grid.setIndex(i, MaterialId.Smoke, 110);
    } else {
      grid.setIndex(i, MaterialId.Empty, 95);
    }
    grid.updated[i] = grid.stepStamp;
    return;
  }
  grid.life[i] = currentLife - 1;
  grid.temp[i] = clampTemp(Math.max(grid.temp[i] ?? 900, 950));

  for (const [dx, dy] of NEIGHBORS_4) {
    const nx = x + dx;
    const ny = y + dy;
    if (!grid.inBounds(nx, ny)) continue;
    const ni = grid.index(nx, ny);
    const nMat = grid.material[ni] as MaterialId;
    if (nMat === MaterialId.Water) {
      grid.setIndex(i, MaterialId.Steam, 145);
      grid.setIndex(ni, MaterialId.Steam, 125);
      grid.updated[i] = grid.stepStamp;
      grid.updated[ni] = grid.stepStamp;
      return;
    }

    const nDef = getMaterial(nMat);
    if (nDef.flammability > 0) {
      grid.temp[ni] = clampTemp((grid.temp[ni] ?? AMBIENT_TEMP_C) + 220);
      if (grid.rand() < nDef.flammability * 0.65) {
        grid.setIndex(ni, MaterialId.Fire, nMat === MaterialId.Oil ? 1280 : 1080);
        grid.updated[ni] = grid.stepStamp;
      }
    } else if (nMat === MaterialId.Sand) {
      grid.temp[ni] = clampTemp((grid.temp[ni] ?? AMBIENT_TEMP_C) + 120);
    }
  }

  tryMoveGas(grid, x, y, i, getMaterial(MaterialId.Fire).dispersion);
}

function stepSteam(grid: Grid, x: number, y: number, i: number): void {
  const t = grid.temp[i] ?? 100;
  const currentLife = grid.life[i] ?? 0;

  if (t <= 85 || (currentLife <= 1 && t < 110)) {
    grid.setIndex(i, MaterialId.Water, Math.min(t, 78));
    grid.updated[i] = grid.stepStamp;
    return;
  }
  if (currentLife > 1) {
    grid.life[i] = currentLife - 1;
  }

  tryMoveGas(grid, x, y, i, getMaterial(MaterialId.Steam).dispersion);
}

function stepSmoke(grid: Grid, x: number, y: number, i: number): void {
  const currentLife = grid.life[i] ?? 0;
  if (currentLife <= 1) {
    grid.setIndex(i, MaterialId.Empty);
    grid.updated[i] = grid.stepStamp;
    return;
  }
  grid.life[i] = currentLife - 1;
  tryMoveGas(grid, x, y, i, getMaterial(MaterialId.Smoke).dispersion);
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
  tryMovePowder(grid, x, y, i, getMaterial(MaterialId.Seed).density);
}

function stepPlant(grid: Grid, x: number, y: number, i: number): void {
  const t = grid.temp[i] ?? AMBIENT_TEMP_C;
  if (t >= 230 && grid.rand() < 0.45) {
    grid.setIndex(i, MaterialId.Fire, 980);
    grid.updated[i] = grid.stepStamp;
    return;
  }

  // Grow upward or slightly sideways when nourished by adjacent Water.
  if (grid.rand() < 0.08) {
    for (const [dx, dy] of NEIGHBORS_4) {
      const nx = x + dx;
      const ny = y + dy;
      if (!grid.inBounds(nx, ny)) continue;
      const ni = grid.index(nx, ny);
      if (grid.material[ni] === MaterialId.Water) {
        const gx = x + (grid.randInt(3) - 1);
        const gy = y - 1;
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

  for (const [dx, dy] of NEIGHBORS_8) {
    const nx = x + dx;
    const ny = y + dy;
    if (!grid.inBounds(nx, ny)) continue;
    const ni = grid.index(nx, ny);
    const nMat = grid.material[ni] as MaterialId;

    if (nMat === MaterialId.Metal) {
      // Heat the conductor and arc a fresh Spark into a neighboring empty slot along the wire.
      grid.temp[ni] = clampTemp((grid.temp[ni] ?? AMBIENT_TEMP_C) + 85);
      if (grid.rand() < 0.55) {
        const arcDir = NEIGHBORS_4[grid.randInt(NEIGHBORS_4.length)]!;
        const ax = nx + arcDir[0];
        const ay = ny + arcDir[1];
        if (grid.inBounds(ax, ay) && grid.getMaterial(ax, ay) === MaterialId.Empty) {
          const ai = grid.index(ax, ay);
          if (grid.updated[ai] !== grid.stepStamp) {
            grid.setIndex(ai, MaterialId.Spark, 600);
            grid.life[ai] = Math.max(2, currentLife - 1);
            grid.updated[ai] = grid.stepStamp;
          }
        }
      }
    } else if (getMaterial(nMat).flammability > 0 && grid.rand() < 0.65) {
      grid.setIndex(ni, MaterialId.Fire, 1180);
      grid.updated[ni] = grid.stepStamp;
    } else if (nMat === MaterialId.Water && grid.rand() < 0.3) {
      grid.setIndex(ni, MaterialId.Steam, 130);
      grid.updated[ni] = grid.stepStamp;
    }
  }

  // Slight random jitter drift.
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

/** Advance the entire world by one deterministic simulation tick. */
export function stepSimulation(grid: Grid): void {
  grid.beginStep();
  const { width, height, material, updated, stepStamp } = grid;
  const scanLeftToRight = (grid.tick & 1) === 0;

  // Bottom-up pass handles powders, liquids, solids, fire, and sparks cleanly.
  // Flip scan direction per-tick (not per-row) to avoid alternating horizontal comb stripes.
  for (let y = height - 1; y >= 0; y--) {
    const row = y * width;
    const startX = scanLeftToRight ? 0 : width - 1;
    const endX = scanLeftToRight ? width : -1;
    const stepX = scanLeftToRight ? 1 : -1;

    for (let x = startX; x !== endX; x += stepX) {
      const i = row + x;
      if (updated[i] === stepStamp) continue;

      const mat = material[i] as MaterialId;
      switch (mat) {
        case MaterialId.Empty:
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

  // Top-down pass lets rising gases ascend cleanly without colliding with themselves.
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const startX = scanLeftToRight ? 0 : width - 1;
    const endX = scanLeftToRight ? width : -1;
    const stepX = scanLeftToRight ? 1 : -1;

    for (let x = startX; x !== endX; x += stepX) {
      const i = row + x;
      if (updated[i] === stepStamp) continue;

      const mat = material[i] as MaterialId;
      if (mat === MaterialId.Steam) {
        stepSteam(grid, x, y, i);
      } else if (mat === MaterialId.Smoke) {
        stepSmoke(grid, x, y, i);
      }
    }
  }

  // Diffuse heat every second tick for smooth thermal gradients and steady 60 FPS headroom.
  if ((grid.tick & 1) === 0) {
    diffuseHeat(grid);
  }

  grid.tick++;
}
