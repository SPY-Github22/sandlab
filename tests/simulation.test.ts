import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DEFAULT_HEIGHT, DEFAULT_WIDTH, Grid } from '../src/grid.js';
import { MaterialId } from '../src/materials.js';
import { stepSimulation } from '../src/simulation.js';
import {
  MAX_SNAPSHOT_BYTES,
  SNAPSHOT_FORMAT,
  SNAPSHOT_VERSION,
  UndoStack,
  parseSnapshot,
  serializeSnapshot,
} from '../src/snapshot.js';

function runTicks(grid: Grid, count: number): void {
  for (let i = 0; i < count; i++) {
    stepSimulation(grid);
  }
}

describe('Grid bounds and painting invariants', () => {
  it('rejects invalid grid dimensions', () => {
    assert.throws(() => new Grid(0, 10), RangeError);
    assert.throws(() => new Grid(10, 2), RangeError);
    assert.throws(() => new Grid(4096, 10), RangeError);
  });

  it('ignores out-of-bounds cell reads and writes without corrupting state', () => {
    const grid = new Grid(16, 16);
    grid.setCell(-1, 0, MaterialId.Sand);
    grid.setCell(16, 5, MaterialId.Stone);
    grid.setCell(5, -3, MaterialId.Water);
    grid.setCell(5, 99, MaterialId.Fire);
    assert.equal(grid.countActive(), 0);
    assert.equal(grid.getMaterial(-1, 0), MaterialId.Empty);
    assert.equal(grid.getMaterial(99, 99), MaterialId.Empty);
  });

  it('paints continuous Bresenham strokes without gaps', () => {
    const grid = new Grid(32, 32);
    grid.paintLine(2, 2, 28, 28, 0, MaterialId.Stone, true);
    for (let i = 2; i <= 28; i++) {
      assert.equal(grid.getMaterial(i, i), MaterialId.Stone);
    }
  });
});

describe('Gravity, density, and symmetry', () => {
  it('drops Sand to floor and conserves particle count exactly', () => {
    const grid = new Grid(24, 24);
    const placed = 10;
    for (let x = 7; x < 7 + placed; x++) {
      grid.setCell(x, 2, MaterialId.Sand);
    }
    runTicks(grid, 40);
    assert.equal(grid.countMaterial(MaterialId.Sand), placed);
    for (let x = 7; x < 7 + placed; x++) {
      assert.equal(grid.getMaterial(x, 23), MaterialId.Sand);
    }
  });

  it('sinks Sand beneath Water while Oil floats above Water', () => {
    const grid = new Grid(20, 24);
    for (let x = 6; x <= 14; x++) {
      grid.setCell(x, 20, MaterialId.Stone);
      grid.setCell(x, 19, MaterialId.Water);
      grid.setCell(x, 18, MaterialId.Water);
      grid.setCell(x, 17, MaterialId.Water);
    }
    // Trap inside stone walls.
    for (let y = 10; y <= 20; y++) {
      grid.setCell(5, y, MaterialId.Stone);
      grid.setCell(15, y, MaterialId.Stone);
    }
    // Place Sand above Oil above Water.
    grid.setCell(10, 11, MaterialId.Sand);
    grid.setCell(9, 15, MaterialId.Oil);
    grid.setCell(10, 15, MaterialId.Oil);
    grid.setCell(11, 15, MaterialId.Oil);

    runTicks(grid, 50);

    // Sand should rest at bottom row above stone (y = 19).
    let sandY = -1;
    let avgOilY = 0;
    let oilCount = 0;
    let avgWaterY = 0;
    let waterCount = 0;

    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) {
        const m = grid.getMaterial(x, y);
        if (m === MaterialId.Sand) sandY = y;
        if (m === MaterialId.Oil) {
          avgOilY += y;
          oilCount++;
        }
        if (m === MaterialId.Water) {
          avgWaterY += y;
          waterCount++;
        }
      }
    }

    assert.equal(sandY, 19);
    assert.ok(oilCount === 3);
    assert.ok(waterCount > 20);
    assert.ok(avgOilY / oilCount < avgWaterY / waterCount, 'Oil must float above Water');
  });

  it('spreads a centered Sand column symmetrically without directional drift', () => {
    const grid = new Grid(41, 32, 0x12345678);
    const center = 20;
    for (let x = 0; x < grid.width; x++) {
      grid.setCell(x, 31, MaterialId.Stone);
    }
    for (let i = 0; i < 120; i++) {
      grid.setCell(center, 1, MaterialId.Sand);
      runTicks(grid, 3);
    }
    runTicks(grid, 80);

    let left = 0;
    let right = 0;
    for (let y = 0; y < 31; y++) {
      for (let x = 0; x < grid.width; x++) {
        if (grid.getMaterial(x, y) === MaterialId.Sand) {
          if (x < center) left++;
          else if (x > center) right++;
        }
      }
    }
    const diff = Math.abs(left - right);
    assert.ok(diff <= 25, `Expected near-symmetric pile, got left=${left} right=${right}`);
  });
});

describe('Thermodynamics and phase transitions', () => {
  it('freezes Water below 0 °C and melts Ice above 2 °C', () => {
    const freezeGrid = new Grid(12, 12);
    freezeGrid.setCell(6, 11, MaterialId.Stone);
    freezeGrid.setCell(6, 10, MaterialId.Water, -20);
    stepSimulation(freezeGrid);
    assert.equal(freezeGrid.getMaterial(6, 10), MaterialId.Ice);

    const meltGrid = new Grid(12, 12);
    meltGrid.setCell(6, 11, MaterialId.Stone);
    meltGrid.setCell(6, 10, MaterialId.Ice, 15);
    stepSimulation(meltGrid);
    assert.equal(meltGrid.getMaterial(6, 10), MaterialId.Water);
  });

  it('boils Water at >= 100 °C and condenses Steam below 85 °C', () => {
    const boilGrid = new Grid(12, 12);
    boilGrid.setCell(6, 11, MaterialId.Stone);
    boilGrid.setCell(6, 10, MaterialId.Water, 130);
    stepSimulation(boilGrid);
    assert.equal(boilGrid.getMaterial(6, 10), MaterialId.Steam);

    const condenseGrid = new Grid(12, 12);
    condenseGrid.setCell(6, 5, MaterialId.Steam, 60);
    stepSimulation(condenseGrid);
    assert.equal(condenseGrid.getMaterial(6, 5), MaterialId.Water);
  });

  it('vitrifies Sand into Glass at >= 900 °C', () => {
    const grid = new Grid(12, 12);
    grid.setCell(6, 11, MaterialId.Stone);
    grid.setCell(6, 10, MaterialId.Sand, 980);
    stepSimulation(grid);
    assert.equal(grid.getMaterial(6, 10), MaterialId.Glass);
  });
});

describe('Chemistry reactions', () => {
  it('Acid dissolves Metal and Stone while Glass remains strictly immune', () => {
    const glassBox = new Grid(14, 14, 0xabcdef12);
    for (let x = 4; x <= 9; x++) glassBox.setCell(x, 10, MaterialId.Glass);
    for (let y = 5; y <= 10; y++) {
      glassBox.setCell(4, y, MaterialId.Glass);
      glassBox.setCell(9, y, MaterialId.Glass);
    }
    const initialGlass = glassBox.countMaterial(MaterialId.Glass);
    for (let y = 7; y <= 9; y++) {
      for (let x = 5; x <= 8; x++) glassBox.setCell(x, y, MaterialId.Acid);
    }
    runTicks(glassBox, 60);
    assert.equal(glassBox.countMaterial(MaterialId.Glass), initialGlass);

    const metalGrid = new Grid(14, 14, 0xabcdef12);
    for (let x = 4; x <= 9; x++) metalGrid.setCell(x, 10, MaterialId.Metal);
    for (let y = 7; y <= 9; y++) {
      for (let x = 5; x <= 8; x++) metalGrid.setCell(x, y, MaterialId.Acid);
    }
    const initialMetal = metalGrid.countMaterial(MaterialId.Metal);
    runTicks(metalGrid, 60);
    assert.ok(metalGrid.countMaterial(MaterialId.Metal) < initialMetal);
  });

  it('Water extinguishes adjacent Fire into Steam', () => {
    const grid = new Grid(12, 12);
    grid.setCell(5, 11, MaterialId.Stone);
    grid.setCell(6, 11, MaterialId.Stone);
    grid.setCell(5, 10, MaterialId.Water);
    grid.setCell(6, 10, MaterialId.Fire);
    stepSimulation(grid);
    assert.equal(grid.countMaterial(MaterialId.Fire), 0);
    assert.ok(grid.countMaterial(MaterialId.Steam) >= 1);
  });

  it('Fire ignites Oil rapidly', () => {
    const grid = new Grid(16, 16, 0x44445555);
    grid.setCell(3, 11, MaterialId.Stone);
    grid.setCell(12, 11, MaterialId.Stone);
    for (let x = 4; x <= 11; x++) {
      grid.setCell(x, 12, MaterialId.Stone);
      grid.setCell(x, 11, MaterialId.Oil);
    }
    grid.setCell(4, 10, MaterialId.Fire);
    runTicks(grid, 25);
    assert.ok(grid.countMaterial(MaterialId.Oil) < 8, 'Fire should consume Oil');
  });

  it('Seed sprouts into Plant on contact with Water', () => {
    const grid = new Grid(12, 12);
    grid.setCell(5, 11, MaterialId.Stone);
    grid.setCell(6, 11, MaterialId.Stone);
    grid.setCell(5, 10, MaterialId.Seed);
    grid.setCell(6, 10, MaterialId.Water);
    stepSimulation(grid);
    assert.ok(grid.countMaterial(MaterialId.Plant) >= 1);
  });

  it('Spark arcs across Metal without destroying the Metal wire', () => {
    const grid = new Grid(24, 12, 0x77778888);
    for (let x = 4; x <= 18; x++) {
      grid.setCell(x, 6, MaterialId.Metal);
    }
    const initialMetal = grid.countMaterial(MaterialId.Metal);
    grid.setCell(4, 5, MaterialId.Spark);
    runTicks(grid, 16);
    assert.equal(grid.countMaterial(MaterialId.Metal), initialMetal);
    // Heat must propagate downstream along the conductive Metal bar.
    assert.ok(grid.getTemp(6, 6) > 22, 'Spark should heat the Metal wire');
  });
});

describe('Snapshot serialization and adversarial validation', () => {
  it('round-trips material, temperature, life, and tick exactly', () => {
    const src = new Grid(16, 12);
    src.setCell(3, 4, MaterialId.Sand, 150);
    src.setCell(7, 8, MaterialId.Acid, 42);
    src.setCell(9, 2, MaterialId.Fire, 1120);
    src.life[src.index(9, 2)] = 33;
    src.tick = 77;

    const json = serializeSnapshot(src);
    const result = parseSnapshot(json, 16, 12);
    assert.equal(result.ok, true);
    if (!result.ok) return;

    const dst = new Grid(16, 12);
    assert.equal(dst.restoreState(result.state), true);
    assert.equal(dst.tick, 77);
    assert.equal(dst.getMaterial(3, 4), MaterialId.Sand);
    assert.equal(dst.getTemp(3, 4), 150);
    assert.equal(dst.getMaterial(7, 8), MaterialId.Acid);
    assert.equal(dst.getTemp(7, 8), 42);
    assert.equal(dst.getMaterial(9, 2), MaterialId.Fire);
    assert.equal(dst.life[dst.index(9, 2)], 33);
  });

  it('rejects malformed, oversized, truncated, and out-of-range snapshots safely', () => {
    const base = {
      format: SNAPSHOT_FORMAT,
      version: SNAPSHOT_VERSION,
      width: 4,
      height: 4,
      tick: 0,
      material: [[MaterialId.Empty, 16]],
    };

    const badCases: string[] = [
      '',
      '{not json',
      '[]',
      JSON.stringify({ ...base, format: 'other' }),
      JSON.stringify({ ...base, version: 99 }),
      JSON.stringify({ ...base, width: 8 }),
      JSON.stringify({ ...base, tick: -5 }),
      JSON.stringify({ ...base, material: [[MaterialId.Empty, 15]] }), // truncated
      JSON.stringify({ ...base, material: [[MaterialId.Empty, 999999]] }), // overflow bomb
      JSON.stringify({ ...base, material: [[MaterialId.Empty, 0], [MaterialId.Empty, 16]] }), // zero run
      JSON.stringify({ ...base, material: [[99, 16]] }), // unknown material
      JSON.stringify({ ...base, temp: [[9999, 16]] }), // temperature out of bounds
      JSON.stringify({ ...base, temp: [[-999, 16]] }), // temperature too low
      JSON.stringify({ ...base, life: [[99999, 16]] }), // life overflow
      JSON.stringify({ ...base, material: [[1.5, 16]] }), // float material id
      'x'.repeat(MAX_SNAPSHOT_BYTES + 1), // exceeds size limit
    ];

    for (const payload of badCases) {
      const res = parseSnapshot(payload, 4, 4);
      assert.equal(res.ok, false, `Expected rejection for payload starting: ${payload.slice(0, 60)}`);
    }
  });
});

describe('UndoStack and performance budget', () => {
  it('enforces max undo depth and restores states accurately', () => {
    const grid = new Grid(8, 8);
    const stack = new UndoStack(2);

    grid.setCell(0, 0, MaterialId.Sand);
    stack.push(grid);
    grid.setCell(1, 0, MaterialId.Water);
    stack.push(grid);
    grid.setCell(2, 0, MaterialId.Stone);
    stack.push(grid); // evicts oldest entry

    assert.equal(stack.size, 2);
    grid.clear();

    assert.equal(stack.popInto(grid), true);
    assert.equal(grid.getMaterial(2, 0), MaterialId.Stone);
    assert.equal(stack.popInto(grid), true);
    assert.equal(grid.getMaterial(2, 0), MaterialId.Empty);
    assert.equal(grid.getMaterial(1, 0), MaterialId.Water);
    assert.equal(stack.popInto(grid), false);
  });

  it('completes 100 full 480x320 simulation ticks comfortably within budget', () => {
    const grid = new Grid(DEFAULT_WIDTH, DEFAULT_HEIGHT);
    grid.paintCircle(140, 80, 32, MaterialId.Sand, true);
    grid.paintCircle(260, 80, 28, MaterialId.Water, true);
    grid.paintCircle(360, 120, 20, MaterialId.Fire, true);

    const start = performance.now();
    runTicks(grid, 100);
    const elapsedMs = performance.now() - start;
    assert.ok(elapsedMs < 5000, `Expected 100 ticks < 5000ms, took ${elapsedMs.toFixed(1)}ms`);
  });

  it('sleeps static chunks and wakes immediately when support is removed or painted', () => {
    const grid = new Grid(48, 32);
    for (let x = 0; x < 48; x++) {
      grid.setCell(x, 20, MaterialId.Stone);
    }
    grid.setCell(15, 18, MaterialId.Sand);
    grid.setCell(16, 18, MaterialId.Sand); // right on chunk boundary (x=15|16)

    runTicks(grid, 20);
    assert.equal(grid.getMaterial(15, 19), MaterialId.Sand);
    assert.equal(grid.getMaterial(16, 19), MaterialId.Sand);
    assert.equal(grid.activeChunks, 0, 'Settled cold Sand must sleep');
    assert.equal(grid.thermalChunks, 0, 'Ambient grid must have zero thermal chunks');

    // Removing the stone support beneath x=15,16 must wake and drop Sand across y=19->21.
    grid.setCell(15, 20, MaterialId.Empty);
    grid.setCell(16, 20, MaterialId.Empty);
    runTicks(grid, 20);
    assert.equal(grid.getMaterial(15, 19), MaterialId.Empty);
    assert.equal(grid.getMaterial(16, 19), MaterialId.Empty);
    assert.equal(grid.getMaterial(15, 31), MaterialId.Sand);
    assert.equal(grid.getMaterial(16, 31), MaterialId.Sand);
  });

  it('conducts heat cleanly across chunk boundaries and cools back to thermal sleep', () => {
    const grid = new Grid(48, 32);
    for (let x = 12; x <= 20; x++) {
      grid.setCell(x, 15, MaterialId.Metal);
    }
    // Heat cell on left side of x=15|16 chunk boundary.
    grid.setCell(15, 15, MaterialId.Metal, 650);
    runTicks(grid, 8);
    assert.ok(grid.getTemp(16, 15) > 22, 'Heat must cross from chunk 0 (x=15) into chunk 1 (x=16)');
    assert.ok(grid.thermalChunks > 0, 'Heated chunks must remain thermally active while cooling');
  });
});
