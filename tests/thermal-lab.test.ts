import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MAX_PROBE_HISTORY,
  MAX_PROBES,
  THERMAL_AMBIENT_C,
  THERMAL_HEIGHT,
  THERMAL_WIDTH,
  ThermalLab,
  ThermalMaterialId,
} from '../src/thermal-lab.js';

function runSteps(lab: ThermalLab, calls: number, substeps = 4): void {
  for (let i = 0; i < calls; i++) {
    lab.step(substeps);
  }
}

describe('ThermalLab physical invariants and stability', () => {
  it('rejects invalid grid dimensions', () => {
    assert.throws(() => new ThermalLab(4, 20), RangeError);
    assert.throws(() => new ThermalLab(20, 1024), RangeError);
  });

  it('stays CFL-stable with zero NaN or Infinity across Copper/Air junctions', () => {
    const lab = new ThermalLab(THERMAL_WIDTH, THERMAL_HEIGHT);
    lab.loadCpuHeatsinkPreset();
    lab.setHeaterMode('watts');
    lab.heaterWatts = 140; // aggressive power test
    runSteps(lab, 120, 4);

    for (let i = 0; i < lab.size; i++) {
      const t = lab.temp[i] ?? NaN;
      assert.ok(Number.isFinite(t), `Non-finite temp at cell ${i}: ${t}`);
      assert.ok(t >= 0 && t <= 200, `Temp out of clamped range at cell ${i}: ${t}`);
    }
  });

  it('Copper conducts heat significantly faster than Foam insulation', () => {
    const lab = new ThermalLab(40, 20);
    lab.setHeaterMode('fixed');
    lab.heaterFixedC = 100;

    // Top bar: Copper. Bottom bar: Foam.
    lab.fillRect(4, 4, 30, 5, ThermalMaterialId.Copper);
    lab.setCell(4, 4, ThermalMaterialId.Heater);
    lab.setCell(4, 5, ThermalMaterialId.Heater);

    lab.fillRect(4, 14, 30, 15, ThermalMaterialId.Foam);
    lab.setCell(4, 14, ThermalMaterialId.Heater);
    lab.setCell(4, 15, ThermalMaterialId.Heater);

    runSteps(lab, 40, 4);

    const copperTemp = lab.getTemp(12, 4);
    const foamTemp = lab.getTemp(12, 14);
    assert.ok(
      copperTemp > foamTemp + 15,
      `Expected Copper (${copperTemp.toFixed(1)}°C) >> Foam (${foamTemp.toFixed(1)}°C)`,
    );
  });
});

describe('ThermalLab CPU Heatsink real-world intuition checks', () => {
  it('removing Thermal Paste (replacing with Air gap) raises CPU die temperature', () => {
    const withPaste = new ThermalLab(THERMAL_WIDTH, THERMAL_HEIGHT);
    withPaste.loadCpuHeatsinkPreset();
    withPaste.setHeaterMode('watts');
    withPaste.setFanSpeed('med');
    runSteps(withPaste, 180, 6);

    const noPaste = new ThermalLab(THERMAL_WIDTH, THERMAL_HEIGHT);
    noPaste.loadCpuHeatsinkPreset();
    noPaste.fillRect(58, 63, 102, 65, ThermalMaterialId.Air); // air gap instead of paste
    noPaste.setHeaterMode('watts');
    noPaste.setFanSpeed('med');
    runSteps(noPaste, 180, 6);

    const tPaste = withPaste.getTemp(80, 70);
    const tAir = noPaste.getTemp(80, 70);
    assert.ok(
      tAir > tPaste + 8,
      `Expected missing paste (${tAir.toFixed(1)}°C) to run hotter than paste (${tPaste.toFixed(1)}°C)`,
    );
  });

  it('increasing fan airflow from Low to High lowers CPU die temperature', () => {
    const lowFan = new ThermalLab(THERMAL_WIDTH, THERMAL_HEIGHT);
    lowFan.loadCpuHeatsinkPreset();
    lowFan.setFanSpeed('low');
    runSteps(lowFan, 650, 6);

    const highFan = new ThermalLab(THERMAL_WIDTH, THERMAL_HEIGHT);
    highFan.loadCpuHeatsinkPreset();
    highFan.setFanSpeed('high');
    runSteps(highFan, 650, 6);

    const tLow = lowFan.getTemp(80, 70);
    const tHigh = highFan.getTemp(80, 70);
    const finLow = lowFan.getTemp(79, 35);
    const finHigh = highFan.getTemp(79, 35);
    assert.ok(
      tLow > tHigh + 3,
      `Expected Low fan die (${tLow.toFixed(1)}°C) > High fan die (${tHigh.toFixed(1)}°C)`,
    );
    assert.ok(
      finLow > finHigh + 10,
      `Expected Low fan fin (${finLow.toFixed(1)}°C) >> High fan fin (${finHigh.toFixed(1)}°C)`,
    );
  });

  it('clamps fixed-temp Heater exactly to its target setpoint', () => {
    const lab = new ThermalLab(40, 24);
    lab.setHeaterMode('fixed');
    lab.heaterFixedC = 95;
    lab.fillRect(18, 10, 22, 12, ThermalMaterialId.Heater);
    runSteps(lab, 10, 4);
    assert.equal(lab.getTemp(20, 11), 95);
    assert.ok(lab.getTemp(17, 11) > THERMAL_AMBIENT_C);
  });
});

describe('ThermalLab probe pins and history buffer', () => {
  it('caps probes at MAX_PROBES and trims history to MAX_PROBE_HISTORY', () => {
    const lab = new ThermalLab(40, 24);
    lab.clearProbes();
    for (let i = 0; i < MAX_PROBES + 2; i++) {
      lab.pinProbe(4 + i * 6, 10);
    }
    assert.equal(lab.probes.length, MAX_PROBES);

    // Record more samples than MAX_PROBE_HISTORY.
    runSteps(lab, MAX_PROBE_HISTORY * 2 + 10, 1);
    for (const p of lab.probes) {
      assert.ok(p.history.length <= MAX_PROBE_HISTORY);
      assert.ok(p.history.length > 0);
    }
  });
});
