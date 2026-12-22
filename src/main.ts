/**
 * Browser UI controller for sandlab.
 * Connects the pure simulation core and Canvas renderer to pointer, keyboard, and file controls.
 */

import { DEFAULT_HEIGHT, DEFAULT_WIDTH, Grid } from './grid.js';
import {
  AMBIENT_TEMP_C,
  MATERIALS,
  MaterialId,
  PALETTE_ORDER,
  getMaterial,
} from './materials.js';
import { PixelRenderer, ThermalMode } from './renderer.js';
import {
  MAX_SNAPSHOT_BYTES,
  UndoStack,
  parseSnapshot,
  serializeSnapshot,
} from './snapshot.js';
import { stepSimulation } from './simulation.js';
import {
  FanSpeed,
  THERMAL_HEIGHT,
  THERMAL_MATERIALS,
  THERMAL_WIDTH,
  ThermalLab,
  ThermalMaterialId,
} from './thermal-lab.js';
import { ThermalLabRenderer, renderProbeChart } from './thermal-renderer.js';

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required DOM element: #${id}`);
  return el as T;
}

function fillRect(
  grid: Grid,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  id: MaterialId,
  tempOverride?: number,
): void {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      grid.setCell(x, y, id, tempOverride);
    }
  }
}

/** Seed a detailed 480×320 chemistry laboratory diorama showcasing lighting & physics. */
function seedStarterScene(grid: Grid): void {
  grid.clear();

  // Rolling sedimentary stone bedrock along the bottom.
  for (let x = 0; x < grid.width; x++) {
    const mound = Math.round(Math.sin(x * 0.018) * 5 + Math.cos(x * 0.05) * 2);
    const topY = grid.height - 10 + mound;
    for (let y = topY; y < grid.height; y++) {
      grid.setCell(x, y, MaterialId.Stone);
    }
  }

  // Upper-left: Thick stone brazier with burning Wood logs and glowing Fire.
  fillRect(grid, 42, 108, 118, 116, MaterialId.Stone);
  fillRect(grid, 42, 98, 49, 108, MaterialId.Stone);
  fillRect(grid, 111, 98, 118, 108, MaterialId.Stone);
  fillRect(grid, 56, 102, 104, 107, MaterialId.Wood);
  fillRect(grid, 62, 97, 98, 101, MaterialId.Wood, 195);
  grid.paintCircle(72, 90, 9, MaterialId.Fire, true);
  grid.paintCircle(88, 92, 8, MaterialId.Fire, true);
  grid.paintCircle(80, 82, 6, MaterialId.Fire, true);
  // Warm sand pile resting beside the brazier waiting to be glass-forged.
  grid.paintCircle(104, 93, 7, MaterialId.Sand, true);

  // Lower-left: Thick translucent Glass beaker filled with glowing Acid.
  fillRect(grid, 46, 168, 50, 260, MaterialId.Glass);
  fillRect(grid, 126, 168, 130, 260, MaterialId.Glass);
  fillRect(grid, 46, 256, 130, 262, MaterialId.Glass);
  // Flared beaker lip.
  fillRect(grid, 41, 165, 48, 169, MaterialId.Glass);
  fillRect(grid, 128, 165, 135, 169, MaterialId.Glass);
  // Acid pool safely contained inside Glass.
  fillRect(grid, 51, 204, 125, 255, MaterialId.Acid);
  // Small glass shelf ledge holding stone blocks under an acid drip.
  fillRect(grid, 44, 263, 132, 267, MaterialId.Stone);

  // Upper-center: Timber arch holding a faceted Ice block with hanging icicles.
  fillRect(grid, 200, 128, 286, 134, MaterialId.Wood);
  fillRect(grid, 204, 135, 211, 152, MaterialId.Stone);
  fillRect(grid, 275, 135, 282, 152, MaterialId.Stone);
  fillRect(grid, 214, 88, 272, 127, MaterialId.Ice);
  // Icicle tips below the wood shelf.
  for (let i = 0; i < 4; i++) {
    const cx = 224 + i * 14;
    for (let dy = 0; dy < 10 - (i % 2) * 3; dy++) {
      const half = Math.max(0, 2 - Math.floor(dy / 4));
      fillRect(grid, cx - half, 135 + dy, cx + half, 135 + dy, MaterialId.Ice);
    }
  }

  // Center-left: Brushed Metal conductor rail carrying bright Sparks.
  fillRect(grid, 162, 204, 298, 209, MaterialId.Metal);
  fillRect(grid, 160, 198, 165, 212, MaterialId.Metal);
  fillRect(grid, 295, 198, 300, 212, MaterialId.Metal);
  grid.paintCircle(170, 201, 4, MaterialId.Spark, true);
  grid.setCell(178, 202, MaterialId.Spark);

  // Center-bottom: Deep Stone cistern with Beer-Lambert Water + iridescent Oil layer.
  fillRect(grid, 162, 240, 168, 308, MaterialId.Stone);
  fillRect(grid, 322, 240, 328, 308, MaterialId.Stone);
  fillRect(grid, 162, 302, 328, 309, MaterialId.Stone);
  fillRect(grid, 169, 260, 321, 301, MaterialId.Water);
  fillRect(grid, 169, 250, 321, 259, MaterialId.Oil);

  // Right: Layered Stone plateau with lush Sand dune, falling Water stream & sprouting Seeds.
  fillRect(grid, 356, 254, 456, 262, MaterialId.Stone);
  fillRect(grid, 362, 263, 372, 312, MaterialId.Stone);
  fillRect(grid, 440, 263, 450, 312, MaterialId.Stone);
  // Sculpted natural sand dune.
  for (let x = 376; x <= 448; x++) {
    const dx = (x - 412) / 36;
    const h = Math.round(Math.max(0, (1 - dx * dx) * 34));
    for (let y = 253 - h; y <= 253; y++) {
      grid.setCell(x, y, MaterialId.Sand);
    }
  }
  // Tiny overhead stone spout feeding water droplets onto seeds & sand.
  fillRect(grid, 384, 152, 412, 160, MaterialId.Stone);
  grid.paintCircle(398, 174, 7, MaterialId.Water, true);
  // Cluster of living plants and sprouting seeds on the left ledge of the plateau.
  for (let py = 236; py <= 253; py++) {
    const sway = Math.round(Math.sin(py * 0.24) * 2);
    grid.setCell(366 + sway, py, MaterialId.Plant);
    grid.setCell(367 + sway, py, MaterialId.Plant);
    if (py % 4 === 0) {
      grid.setCell(364 + sway, py, MaterialId.Plant);
      grid.setCell(369 + sway, py, MaterialId.Plant);
    }
  }
  grid.paintCircle(372, 252, 3, MaterialId.Seed, true);
  grid.paintCircle(376, 252, 3, MaterialId.Water, true);

  // Subtle decorative ember glow on a distant floating steel ledge.
  fillRect(grid, 368, 92, 434, 97, MaterialId.Metal);
  fillRect(grid, 378, 86, 424, 91, MaterialId.Wood);
  grid.paintCircle(401, 79, 6, MaterialId.Fire, true);
}

const KEY_TO_MATERIAL: Record<string, MaterialId> = {
  '0': MaterialId.Empty,
  '1': MaterialId.Sand,
  '2': MaterialId.Water,
  '3': MaterialId.Oil,
  '4': MaterialId.Stone,
  '5': MaterialId.Wood,
  '6': MaterialId.Glass,
  '7': MaterialId.Metal,
  '8': MaterialId.Ice,
  '9': MaterialId.Fire,
};

function init(): void {
  const canvas = requireEl<HTMLCanvasElement>('sim-canvas');
  const paletteEl = requireEl<HTMLDivElement>('palette');
  const brushRange = requireEl<HTMLInputElement>('brush-size');
  const brushValue = requireEl<HTMLSpanElement>('brush-value');
  const overwriteToggle = requireEl<HTMLInputElement>('overwrite-toggle');
  const btnPause = requireEl<HTMLButtonElement>('btn-pause');
  const btnStep = requireEl<HTMLButtonElement>('btn-step');
  const btnThermal = requireEl<HTMLButtonElement>('btn-thermal');
  const btnPower = requireEl<HTMLButtonElement>('btn-power');
  const btnUndo = requireEl<HTMLButtonElement>('btn-undo');
  const btnDemo = requireEl<HTMLButtonElement>('btn-demo');
  const btnClear = requireEl<HTMLButtonElement>('btn-clear');
  const btnSave = requireEl<HTMLButtonElement>('btn-save');
  const btnLoad = requireEl<HTMLButtonElement>('btn-load');
  const fileInput = requireEl<HTMLInputElement>('snapshot-file');
  const statusBadge = requireEl<HTMLSpanElement>('status-badge');
  const statFps = requireEl<HTMLSpanElement>('stat-fps');
  const statParticles = requireEl<HTMLSpanElement>('stat-particles');
  const statTick = requireEl<HTMLSpanElement>('stat-tick');
  const probeEl = requireEl<HTMLSpanElement>('probe-readout');
  const matDescEl = requireEl<HTMLParagraphElement>('material-desc');
  const thermalLegend = requireEl<HTMLDivElement>('thermal-legend');
  const legendMinEl = requireEl<HTMLSpanElement>('legend-min');
  const legendMaxEl = requireEl<HTMLSpanElement>('legend-max');
  const legendBarEl = requireEl<HTMLSpanElement>('legend-bar');
  const toastEl = requireEl<HTMLDivElement>('toast');
  const brandSub = requireEl<HTMLSpanElement>('brand-sub');
  const modeSandboxBtn = requireEl<HTMLButtonElement>('mode-sandbox');
  const modeThermalBtn = requireEl<HTMLButtonElement>('mode-thermal');
  const sandboxDock = requireEl<HTMLDivElement>('sandbox-dock');
  const thermalDock = requireEl<HTMLDivElement>('thermal-dock');
  const thermalPaletteEl = requireEl<HTMLDivElement>('thermal-palette');
  const thermalDescEl = requireEl<HTMLParagraphElement>('thermal-desc');
  const btnProbeTool = requireEl<HTMLButtonElement>('btn-probe-tool');
  const thermalBrushRange = requireEl<HTMLInputElement>('thermal-brush-size');
  const thermalBrushValue = requireEl<HTMLSpanElement>('thermal-brush-value');
  const btnTlabPause = requireEl<HTMLButtonElement>('btn-tlab-pause');
  const btnHeaterMode = requireEl<HTMLButtonElement>('btn-heater-mode');
  const btnFanSpeed = requireEl<HTMLButtonElement>('btn-fan-speed');
  const btnTlabPreset = requireEl<HTMLButtonElement>('btn-tlab-preset');
  const btnTlabClear = requireEl<HTMLButtonElement>('btn-tlab-clear');
  const probeReadoutsEl = requireEl<HTMLDivElement>('probe-readouts');
  const probeChartCanvas = requireEl<HTMLCanvasElement>('probe-chart');

  const grid = new Grid(DEFAULT_WIDTH, DEFAULT_HEIGHT);
  const renderer = new PixelRenderer(canvas, DEFAULT_WIDTH, DEFAULT_HEIGHT);
  const undoStack = new UndoStack(12);

  const thermalLab = new ThermalLab(THERMAL_WIDTH, THERMAL_HEIGHT);
  thermalLab.loadCpuHeatsinkPreset();
  const thermalRenderer = new ThermalLabRenderer(thermalLab);

  type AppMode = 'sandbox' | 'thermal';
  let appMode: AppMode = window.location.hash === '#thermal' ? 'thermal' : 'sandbox';
  let thermalSelectedMat: ThermalMaterialId = ThermalMaterialId.Paste;
  let thermalProbeTool = false;
  let thermalBrushRadius = Number(thermalBrushRange.value) || 2;
  let thermalPaused = false;
  let thermalHoverPos: { x: number; y: number } | null = null;
  let thermalLastPos: { x: number; y: number } | null = null;

  seedStarterScene(grid);

  let selectedMaterial: MaterialId = MaterialId.Sand;
  let brushRadius = Number(brushRange.value) || 8;
  let overwrite = overwriteToggle.checked;
  let paused = false;
  let thermalMode: ThermalMode = 'off';
  type PowerMode = 'eco' | 'fps60' | 'fps30';
  let powerMode: PowerMode = 'eco';
  let toastTimer: number | null = null;
  let needsRender = true;
  let lastRenderedRevision = -1;
  let rafId: number | null = null;
  let idleSince: number | null = null;

  let isDrawing = false;
  let isErasing = false;
  let lastGridPos: { x: number; y: number } | null = null;
  let hoverPos: { x: number; y: number } | null = null;

  const paletteButtons = new Map<MaterialId, HTMLButtonElement>();

  function showToast(message: string, isError = false): void {
    toastEl.textContent = message;
    toastEl.classList.toggle('is-error', isError);
    toastEl.classList.add('is-visible');
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(() => {
      toastEl.classList.remove('is-visible');
      toastTimer = null;
    }, isError ? 4200 : 2400);
  }

  function updateUndoButton(): void {
    btnUndo.disabled = undoStack.size === 0;
    btnUndo.textContent = undoStack.size > 0 ? `Undo (${undoStack.size})` : 'Undo';
  }

  function selectMaterial(id: MaterialId): void {
    selectedMaterial = id;
    for (const [matId, btn] of paletteButtons) {
      const active = matId === id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const def = getMaterial(id);
    matDescEl.textContent = `${def.name}: ${def.summary}`;
  }

  function setPaused(next: boolean): void {
    paused = next;
    btnPause.textContent = paused ? 'Resume' : 'Pause';
    btnPause.setAttribute('aria-pressed', paused ? 'true' : 'false');
    btnStep.disabled = !paused;
    statusBadge.textContent = paused ? 'PAUSED' : 'RUNNING';
    statusBadge.classList.toggle('is-paused', paused);
  }

  function cycleThermalMode(): void {
    if (thermalMode === 'off') thermalMode = 'blend';
    else if (thermalMode === 'blend') thermalMode = 'thermal';
    else thermalMode = 'off';

    const labels: Record<ThermalMode, string> = {
      off: 'Thermal: Off',
      blend: 'Thermal: Blend',
      thermal: 'Thermal: Full',
    };
    btnThermal.textContent = labels[thermalMode];
    btnThermal.classList.toggle('is-highlight', thermalMode !== 'off');
    thermalLegend.classList.toggle('is-visible', thermalMode !== 'off');
    needsRender = true;
  }

  function cyclePowerMode(): void {
    if (powerMode === 'eco') powerMode = 'fps60';
    else if (powerMode === 'fps60') powerMode = 'fps30';
    else powerMode = 'eco';

    const labels: Record<PowerMode, string> = {
      eco: 'Power: Eco',
      fps60: 'Power: 60',
      fps30: 'Power: 30',
    };
    btnPower.textContent = labels[powerMode];
    btnPower.classList.toggle('is-highlight', powerMode !== 'fps60');
    idleSince = null;
  }

  function setBrushRadius(next: number): void {
    brushRadius = Math.max(1, Math.min(28, Math.round(next)));
    brushRange.value = String(brushRadius);
    brushValue.textContent = `${brushRadius}px`;
    needsRender = true;
  }

  // Build material palette buttons dynamically from single source of truth.
  for (const id of PALETTE_ORDER) {
    const def = MATERIALS[id]!;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mat-btn';
    btn.title = `${def.name}: ${def.summary}`;
    btn.setAttribute('aria-pressed', 'false');

    const swatch = document.createElement('span');
    swatch.className = 'mat-swatch';
    if (id === MaterialId.Empty) {
      swatch.style.background = 'repeating-linear-gradient(45deg, #273142, #273142 3px, #121720 3px, #121720 6px)';
    } else {
      swatch.style.backgroundColor = `rgb(${def.r}, ${def.g}, ${def.b})`;
    }

    const label = document.createElement('span');
    label.className = 'mat-name';
    label.textContent = def.name;

    btn.appendChild(swatch);
    btn.appendChild(label);

    if (def.keyHint) {
      const kbd = document.createElement('kbd');
      kbd.className = 'mat-key';
      kbd.textContent = def.keyHint;
      btn.appendChild(kbd);
    }

    btn.addEventListener('click', () => selectMaterial(id));
    paletteEl.appendChild(btn);
    paletteButtons.set(id, btn);
  }

  selectMaterial(MaterialId.Sand);
  setPaused(false);
  updateUndoButton();
  statParticles.textContent = `${grid.countActive().toLocaleString()} cells`;
  statTick.textContent = `t=${grid.tick}`;

  // Build Thermal Lab palette dynamically from real W/(m·K) material table.
  const thermalButtons = new Map<ThermalMaterialId, HTMLButtonElement>();

  function selectThermalMaterial(id: ThermalMaterialId): void {
    thermalSelectedMat = id;
    thermalProbeTool = false;
    btnProbeTool.classList.remove('is-active');
    for (const [matId, btn] of thermalButtons) {
      const active = matId === id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const def = THERMAL_MATERIALS[id]!;
    thermalDescEl.textContent = `${def.name} (${def.kLabel === 'SRC' || def.kLabel === 'FAN' ? def.kLabel : `${def.kLabel} W/m·K`}): ${def.summary}`;
  }

  for (const def of THERMAL_MATERIALS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mat-btn';
    btn.title = `${def.name}: ${def.summary}`;
    btn.setAttribute('aria-pressed', 'false');

    const swatch = document.createElement('span');
    swatch.className = 'mat-swatch';
    swatch.style.backgroundColor = `rgb(${def.r}, ${def.g}, ${def.b})`;

    const label = document.createElement('span');
    label.className = 'mat-name';
    label.textContent = def.name;

    const kBadge = document.createElement('kbd');
    kBadge.className = 'mat-key';
    kBadge.textContent = def.kLabel;

    btn.appendChild(swatch);
    btn.appendChild(label);
    btn.appendChild(kBadge);
    btn.addEventListener('click', () => selectThermalMaterial(def.id));
    thermalPaletteEl.appendChild(btn);
    thermalButtons.set(def.id, btn);
  }

  selectThermalMaterial(ThermalMaterialId.Paste);

  function updateProbeChips(): void {
    probeReadoutsEl.textContent = '';
    for (const p of thermalLab.probes) {
      const chip = document.createElement('div');
      chip.className = 'probe-chip';
      const label = document.createElement('span');
      label.textContent = `T${p.id}`;
      label.style.color = p.color;
      label.style.fontWeight = '700';
      const val = document.createElement('span');
      val.textContent = `${thermalLab.getTemp(p.x, p.y).toFixed(1)}°C`;
      chip.appendChild(label);
      chip.appendChild(val);
      probeReadoutsEl.appendChild(chip);
    }
  }

  function applyAppMode(next: AppMode): void {
    appMode = next;
    const isThermal = next === 'thermal';
    sandboxDock.classList.toggle('is-hidden', isThermal);
    thermalDock.classList.toggle('is-hidden', !isThermal);
    modeSandboxBtn.classList.toggle('is-active', !isThermal);
    modeSandboxBtn.setAttribute('aria-selected', !isThermal ? 'true' : 'false');
    modeThermalBtn.classList.toggle('is-active', isThermal);
    modeThermalBtn.setAttribute('aria-selected', isThermal ? 'true' : 'false');
    brandSub.textContent = isThermal
      ? '160×100 2D Heat-Transfer Lab'
      : '480×320 Thermal Chemistry Sandbox';
    thermalLegend.classList.toggle('is-visible', isThermal || thermalMode !== 'off');
    legendMinEl.textContent = isThermal ? '20 °C' : '-50 °C';
    legendMaxEl.textContent = isThermal ? '115 °C' : '1200 °C';
    legendBarEl.classList.toggle('is-electronics', isThermal);
    if (isThermal) {
      const dieTemp = thermalLab.probes[0]
        ? thermalLab.getTemp(thermalLab.probes[0].x, thermalLab.probes[0].y).toFixed(1)
        : '—';
      statParticles.textContent = `T1: ${dieTemp} °C`;
      statTick.textContent = `n=${thermalLab.stepCount}`;
      statusBadge.textContent = thermalPaused ? 'PAUSED' : thermalLab.converged ? 'STEADY' : 'SOLVING';
      statusBadge.classList.toggle('is-paused', thermalPaused);
      updateProbeChips();
      renderProbeChart(probeChartCanvas, thermalLab);
    } else {
      statParticles.textContent = `${grid.countActive().toLocaleString()} cells`;
      statTick.textContent = `t=${grid.tick}`;
      setPaused(paused);
    }
    needsRender = true;
    updateProbe();
  }

  modeSandboxBtn.addEventListener('click', () => applyAppMode('sandbox'));
  modeThermalBtn.addEventListener('click', () => applyAppMode('thermal'));

  btnProbeTool.addEventListener('click', () => {
    thermalProbeTool = !thermalProbeTool;
    btnProbeTool.classList.toggle('is-active', thermalProbeTool);
    if (thermalProbeTool) {
      for (const btn of thermalButtons.values()) {
        btn.classList.remove('is-active');
        btn.setAttribute('aria-pressed', 'false');
      }
      thermalDescEl.textContent =
        'Probe tool: click anywhere to pin T1–T4 (click an existing pin to remove it).';
    } else {
      selectThermalMaterial(thermalSelectedMat);
    }
  });

  thermalBrushRange.addEventListener('input', () => {
    thermalBrushRadius = Math.max(0, Math.min(10, Number(thermalBrushRange.value) || 0));
    thermalBrushValue.textContent = `${thermalBrushRadius}px`;
    needsRender = true;
  });

  btnTlabPause.addEventListener('click', () => {
    thermalPaused = !thermalPaused;
    btnTlabPause.textContent = thermalPaused ? 'Resume' : 'Pause';
    btnTlabPause.setAttribute('aria-pressed', thermalPaused ? 'true' : 'false');
    if (appMode === 'thermal') {
      statusBadge.textContent = thermalPaused ? 'PAUSED' : thermalLab.converged ? 'STEADY' : 'SOLVING';
      statusBadge.classList.toggle('is-paused', thermalPaused);
    }
  });

  btnHeaterMode.addEventListener('click', () => {
    const next = thermalLab.heaterMode === 'watts' ? 'fixed' : 'watts';
    thermalLab.setHeaterMode(next);
    btnHeaterMode.textContent = next === 'watts' ? 'Src: 65 W' : 'Src: 95 °C';
    needsRender = true;
    showToast(next === 'watts' ? 'Constant power source (65 W equiv.)' : 'Fixed-temp source (95 °C)');
  });

  const FAN_ORDER: readonly FanSpeed[] = ['low', 'med', 'high'];
  btnFanSpeed.addEventListener('click', () => {
    const idx = FAN_ORDER.indexOf(thermalLab.fanSpeed);
    const next = FAN_ORDER[(idx + 1) % FAN_ORDER.length]!;
    thermalLab.setFanSpeed(next);
    btnFanSpeed.textContent = `Fan: ${next[0]!.toUpperCase()}${next.slice(1)}`;
    needsRender = true;
  });

  btnTlabPreset.addEventListener('click', () => {
    thermalLab.loadCpuHeatsinkPreset();
    updateProbeChips();
    renderProbeChart(probeChartCanvas, thermalLab);
    needsRender = true;
    showToast('CPU Heatsink preset loaded');
  });

  btnTlabClear.addEventListener('click', () => {
    thermalLab.clear();
    updateProbeChips();
    renderProbeChart(probeChartCanvas, thermalLab);
    needsRender = true;
    showToast('Thermal Lab cleared');
  });

  applyAppMode(appMode);

  function clientToGrid(clientX: number, clientY: number): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    const gx = Math.max(0, Math.min(grid.width - 1, Math.floor(nx * grid.width)));
    const gy = Math.max(0, Math.min(grid.height - 1, Math.floor(ny * grid.height)));
    return { x: gx, y: gy };
  }

  function clientToThermal(clientX: number, clientY: number): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    const tx = Math.max(0, Math.min(thermalLab.width - 1, Math.floor(nx * thermalLab.width)));
    const ty = Math.max(0, Math.min(thermalLab.height - 1, Math.floor(ny * thermalLab.height)));
    return { x: tx, y: ty };
  }

  function updateProbe(): void {
    if (appMode === 'thermal') {
      if (!thermalHoverPos) {
        probeEl.textContent = 'Hover to inspect k & °C · Right-click erases to Air';
        return;
      }
      const { x, y } = thermalHoverPos;
      const mat = THERMAL_MATERIALS[thermalLab.getMaterial(x, y)] ?? THERMAL_MATERIALS[0]!;
      const t = thermalLab.getTemp(x, y);
      probeEl.textContent = `(${x}, ${y}) · ${mat.name} (k=${mat.kLabel}) · ${t.toFixed(1)} °C`;
      return;
    }
    if (!hoverPos) {
      probeEl.textContent = 'Hover canvas to inspect cell · Right-click erases';
      return;
    }
    const { x, y } = hoverPos;
    const mat = getMaterial(grid.getMaterial(x, y));
    const temp = grid.getTemp(x, y);
    const name = mat.id === MaterialId.Empty ? 'Air' : mat.name;
    probeEl.textContent = `(${x}, ${y}) · ${name} · ${temp} °C`;
  }

  function paintAt(pos: { x: number; y: number }): void {
    const mat = isErasing ? MaterialId.Empty : selectedMaterial;
    const forceReplace = isErasing || overwrite || mat === MaterialId.Empty;
    if (lastGridPos) {
      grid.paintLine(lastGridPos.x, lastGridPos.y, pos.x, pos.y, brushRadius, mat, forceReplace);
    } else {
      grid.paintCircle(pos.x, pos.y, brushRadius, mat, forceReplace);
    }
    lastGridPos = pos;
    needsRender = true;
  }

  function paintThermalAt(pos: { x: number; y: number }): void {
    const mat = isErasing ? ThermalMaterialId.Air : thermalSelectedMat;
    if (thermalLastPos) {
      thermalLab.paintLine(
        thermalLastPos.x,
        thermalLastPos.y,
        pos.x,
        pos.y,
        thermalBrushRadius,
        mat,
      );
    } else {
      thermalLab.paintCircle(pos.x, pos.y, thermalBrushRadius, mat);
    }
    thermalLastPos = pos;
    needsRender = true;
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 2) return;
    canvas.setPointerCapture(e.pointerId);

    if (appMode === 'thermal') {
      const pos = clientToThermal(e.clientX, e.clientY);
      thermalHoverPos = pos;
      if (e.button === 0 && thermalProbeTool) {
        thermalLab.pinProbe(pos.x, pos.y);
        updateProbeChips();
        renderProbeChart(probeChartCanvas, thermalLab);
        needsRender = true;
        updateProbe();
        return;
      }
      isDrawing = true;
      isErasing = e.button === 2;
      thermalLastPos = null;
      paintThermalAt(pos);
      updateProbe();
      return;
    }

    undoStack.push(grid);
    updateUndoButton();

    isDrawing = true;
    isErasing = e.button === 2;
    const pos = clientToGrid(e.clientX, e.clientY);
    hoverPos = pos;
    lastGridPos = null;
    paintAt(pos);
    updateProbe();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (appMode === 'thermal') {
      const pos = clientToThermal(e.clientX, e.clientY);
      thermalHoverPos = pos;
      if (isDrawing) {
        paintThermalAt(pos);
      }
      needsRender = true;
      updateProbe();
      return;
    }

    const pos = clientToGrid(e.clientX, e.clientY);
    hoverPos = pos;
    if (isDrawing) {
      paintAt(pos);
    }
    needsRender = true;
    updateProbe();
  });

  function stopStroke(): void {
    isDrawing = false;
    isErasing = false;
    lastGridPos = null;
    thermalLastPos = null;
  }

  canvas.addEventListener('pointerup', stopStroke);
  canvas.addEventListener('pointercancel', stopStroke);
  canvas.addEventListener('pointerleave', () => {
    hoverPos = null;
    thermalHoverPos = null;
    stopStroke();
    needsRender = true;
    updateProbe();
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 1 : -1;
      setBrushRadius(brushRadius + delta);
    },
    { passive: false },
  );

  brushRange.addEventListener('input', () => {
    setBrushRadius(Number(brushRange.value));
  });

  overwriteToggle.addEventListener('change', () => {
    overwrite = overwriteToggle.checked;
  });

  btnPause.addEventListener('click', () => setPaused(!paused));

  btnStep.addEventListener('click', () => {
    if (!paused) setPaused(true);
    stepSimulation(grid);
    needsRender = true;
    updateProbe();
  });

  btnThermal.addEventListener('click', cycleThermalMode);
  btnPower.addEventListener('click', cyclePowerMode);

  btnUndo.addEventListener('click', () => {
    if (undoStack.popInto(grid)) {
      needsRender = true;
      updateUndoButton();
      updateProbe();
      showToast('Undid last change');
    }
  });

  btnDemo.addEventListener('click', () => {
    undoStack.push(grid);
    seedStarterScene(grid);
    needsRender = true;
    idleSince = null;
    updateUndoButton();
    updateProbe();
    showToast('Demo lab restored');
  });

  btnClear.addEventListener('click', () => {
    if (grid.countActive() === 0) return;
    undoStack.push(grid);
    grid.clear();
    needsRender = true;
    idleSince = null;
    updateUndoButton();
    updateProbe();
    showToast('Canvas cleared (Ctrl+Z to undo)');
  });

  btnSave.addEventListener('click', () => {
    const json = serializeSnapshot(grid);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `sandlab-tick-${grid.tick}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Saved snapshot (${Math.max(1, Math.round(json.length / 1024))} KB)`);
  });

  btnLoad.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    if (file.size > MAX_SNAPSHOT_BYTES) {
      showToast('Snapshot exceeds 4 MB limit', true);
      return;
    }
    try {
      const text = await file.text();
      const result = parseSnapshot(text, grid.width, grid.height);
      if (!result.ok) {
        showToast(result.error, true);
        return;
      }
      undoStack.push(grid);
      grid.restoreState(result.state);
      needsRender = true;
      idleSince = null;
      updateUndoButton();
      updateProbe();
      showToast(`Loaded snapshot (tick ${grid.tick})`);
    } catch {
      showToast('Failed to read snapshot file', true);
    }
  });

  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (undoStack.popInto(grid)) {
        updateUndoButton();
        updateProbe();
        showToast('Undid last change');
      }
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      if (appMode === 'thermal') {
        btnTlabPause.click();
      } else {
        setPaused(!paused);
      }
      return;
    }

    const lower = e.key.toLowerCase();
    if (lower === 's') {
      e.preventDefault();
      if (appMode === 'thermal') {
        if (!thermalPaused) btnTlabPause.click();
        thermalLab.step(4);
        updateProbeChips();
        renderProbeChart(probeChartCanvas, thermalLab);
        needsRender = true;
      } else {
        if (!paused) setPaused(true);
        stepSimulation(grid);
      }
      updateProbe();
    } else if (lower === 't') {
      e.preventDefault();
      cycleThermalMode();
    } else if (e.key === '[') {
      setBrushRadius(brushRadius - 1);
    } else if (e.key === ']') {
      setBrushRadius(brushRadius + 1);
    } else if (KEY_TO_MATERIAL[e.key] !== undefined) {
      selectMaterial(KEY_TO_MATERIAL[e.key]!);
    }
  });

  // Main render/simulation loop with visibility pause, adaptive Eco FPS, and idle skip.
  const STEP_60_MS = 1000 / 60;
  const STEP_30_MS = 1000 / 30;
  const STEP_IDLE_MS = 1000 / 12;
  let lastTime = performance.now();
  let lastRenderTime = 0;
  let accumulator = 0;
  let fpsFrames = 0;
  let fpsLast = lastTime;

  function scheduleNextFrame(): void {
    if (rafId === null && !document.hidden) {
      rafId = window.requestAnimationFrame(frame);
    }
  }

  function frame(now: number): void {
    rafId = null;
    if (document.hidden) return;

    if (appMode === 'thermal') {
      const didStep = !thermalPaused && !thermalLab.converged;
      if (didStep) {
        thermalLab.step(4);
      }

      if (needsRender || didStep) {
        thermalRenderer.render(
          canvas,
          thermalHoverPos
            ? {
                x: thermalHoverPos.x,
                y: thermalHoverPos.y,
                radius: thermalBrushRadius,
                isProbeTool: thermalProbeTool,
              }
            : undefined,
        );
        needsRender = false;
        fpsFrames++;
      }

      if (now - fpsLast >= 250) {
        const fps = Math.round((fpsFrames * 1000) / (now - fpsLast));
        statFps.textContent = thermalLab.converged && !thermalPaused ? 'STEADY' : `${fps} FPS`;
        const dieTemp = thermalLab.probes[0]
          ? thermalLab.getTemp(thermalLab.probes[0].x, thermalLab.probes[0].y).toFixed(1)
          : '—';
        statParticles.textContent = `T1: ${dieTemp} °C`;
        statTick.textContent = `n=${thermalLab.stepCount}`;
        statusBadge.textContent = thermalPaused
          ? 'PAUSED'
          : thermalLab.converged
            ? 'STEADY'
            : 'SOLVING';
        statusBadge.classList.toggle('is-paused', thermalPaused);
        updateProbeChips();
        renderProbeChart(probeChartCanvas, thermalLab);
        if (thermalHoverPos) updateProbe();
        fpsFrames = 0;
        fpsLast = now;
      }

      scheduleNextFrame();
      return;
    }

    const rawDt = now - lastTime;
    lastTime = now;
    const clampedDt = Math.min(50, Math.max(0, rawDt));

    const worldActive =
      isDrawing || grid.activeChunks > 0 || grid.thermalChunks > 0 || grid.movedLastTick > 0;
    if (worldActive || paused) {
      idleSince = null;
    } else if (idleSince === null) {
      idleSince = now;
    }
    const isIdleSettled =
      powerMode === 'eco' && !paused && idleSince !== null && now - idleSince > 800;

    const stepInterval =
      powerMode === 'fps30' ? STEP_30_MS : isIdleSettled ? STEP_IDLE_MS : STEP_60_MS;

    let didStep = false;
    if (!paused) {
      accumulator += clampedDt;
      let steps = 0;
      while (accumulator >= stepInterval && steps < 2) {
        stepSimulation(grid);
        accumulator -= stepInterval;
        steps++;
        didStep = true;
      }
      if (steps >= 2) accumulator = 0;
    }

    const revisionChanged = grid.renderRevision !== lastRenderedRevision;
    const renderDue =
      powerMode === 'fps30' ? now - lastRenderTime >= STEP_30_MS - 1 : true;
    const shouldRender =
      needsRender || revisionChanged || (didStep && !isIdleSettled && renderDue);

    if (shouldRender) {
      renderer.render(
        grid,
        thermalMode,
        hoverPos ? { x: hoverPos.x, y: hoverPos.y, radius: brushRadius } : undefined,
      );
      needsRender = false;
      lastRenderedRevision = grid.renderRevision;
      lastRenderTime = now;
      fpsFrames++;
    }

    if (now - fpsLast >= 500) {
      const fps = Math.round((fpsFrames * 1000) / (now - fpsLast));
      const modeTag = isIdleSettled ? 'IDLE' : `${fps} FPS`;
      statFps.textContent = modeTag;
      statParticles.textContent = `${grid.countActive().toLocaleString()} cells`;
      statParticles.title = `Awake chunks: ${grid.activeChunks}/${grid.chunkCount} · Thermal chunks: ${grid.thermalChunks}/${grid.chunkCount}`;
      statTick.textContent = `t=${grid.tick}`;
      if (hoverPos) updateProbe();
      fpsFrames = 0;
      fpsLast = now;
    }

    scheduleNextFrame();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    } else {
      lastTime = performance.now();
      accumulator = 0;
      needsRender = true;
      scheduleNextFrame();
    }
  });

  // Expose ambient constant reference for clarity in initial probe readout.
  void AMBIENT_TEMP_C;
  scheduleNextFrame();
}

init();
