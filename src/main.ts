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

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required DOM element: #${id}`);
  return el as T;
}

/** Seed a compact living chemistry diorama so the first frame is immediately alive. */
function seedStarterScene(grid: Grid): void {
  grid.clear();

  // Floor shelf of stone across bottom edge.
  for (let x = 0; x < grid.width; x++) {
    grid.setCell(x, grid.height - 1, MaterialId.Stone);
    grid.setCell(x, grid.height - 2, MaterialId.Stone);
  }

  // Left: Glass beaker holding safe Acid above a thin Metal bridge.
  for (let y = 78; y <= 118; y++) {
    grid.setCell(26, y, MaterialId.Glass);
    grid.setCell(62, y, MaterialId.Glass);
  }
  for (let x = 26; x <= 62; x++) {
    grid.setCell(x, 118, MaterialId.Glass);
    grid.setCell(x, 119, MaterialId.Glass);
  }
  for (let y = 92; y <= 116; y++) {
    for (let x = 28; x <= 60; x++) {
      grid.setCell(x, y, MaterialId.Acid);
    }
  }

  // Center-left: Metal conductor bar leading toward an oil tray.
  for (let x = 86; x <= 148; x++) {
    grid.setCell(x, 116, MaterialId.Metal);
    grid.setCell(x, 117, MaterialId.Metal);
  }
  grid.setCell(88, 114, MaterialId.Spark);

  // Center: Stone basin filled with Water, floating Oil, and a sprouting Seed.
  for (let y = 126; y <= 156; y++) {
    grid.setCell(84, y, MaterialId.Stone);
    grid.setCell(160, y, MaterialId.Stone);
  }
  for (let x = 84; x <= 160; x++) {
    grid.setCell(x, 156, MaterialId.Stone);
  }
  for (let y = 136; y <= 154; y++) {
    for (let x = 86; x <= 158; x++) {
      grid.setCell(x, y, y < 141 ? MaterialId.Oil : MaterialId.Water);
    }
  }
  // Small wood shelf with Ice above the basin so water drips slowly.
  for (let x = 112; x <= 136; x++) {
    grid.setCell(x, 66, MaterialId.Wood);
    grid.setCell(x, 67, MaterialId.Wood);
  }
  for (let y = 52; y <= 64; y++) {
    for (let x = 116; x <= 132; x++) {
      grid.setCell(x, y, MaterialId.Ice);
    }
  }

  // Right: Sand dune + glass-melting ember bowl + plants.
  for (let x = 178; x <= 228; x++) {
    grid.setCell(x, 140, MaterialId.Stone);
    grid.setCell(x, 141, MaterialId.Stone);
  }
  grid.paintCircle(203, 128, 11, MaterialId.Sand, true);
  grid.paintCircle(198, 92, 4, MaterialId.Water, true);
  grid.setCell(186, 138, MaterialId.Seed);
  grid.setCell(190, 138, MaterialId.Seed);
  grid.setCell(188, 139, MaterialId.Water);

  // Subtle decorative torch flame on left upper shelf.
  for (let x = 36; x <= 52; x++) {
    grid.setCell(x, 58, MaterialId.Wood);
    grid.setCell(x, 59, MaterialId.Wood);
  }
  grid.paintCircle(44, 53, 3, MaterialId.Fire, true);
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
  const toastEl = requireEl<HTMLDivElement>('toast');

  const grid = new Grid(DEFAULT_WIDTH, DEFAULT_HEIGHT);
  const renderer = new PixelRenderer(canvas, DEFAULT_WIDTH, DEFAULT_HEIGHT);
  const undoStack = new UndoStack(12);

  seedStarterScene(grid);

  let selectedMaterial: MaterialId = MaterialId.Sand;
  let brushRadius = Number(brushRange.value) || 4;
  let overwrite = overwriteToggle.checked;
  let paused = false;
  let thermalMode: ThermalMode = 'off';
  let toastTimer: number | null = null;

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
  }

  function setBrushRadius(next: number): void {
    brushRadius = Math.max(1, Math.min(16, Math.round(next)));
    brushRange.value = String(brushRadius);
    brushValue.textContent = `${brushRadius}px`;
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

  function clientToGrid(clientX: number, clientY: number): { x: number; y: number } {
    const rect = canvas.getBoundingClientRect();
    const nx = (clientX - rect.left) / Math.max(1, rect.width);
    const ny = (clientY - rect.top) / Math.max(1, rect.height);
    const gx = Math.max(0, Math.min(grid.width - 1, Math.floor(nx * grid.width)));
    const gy = Math.max(0, Math.min(grid.height - 1, Math.floor(ny * grid.height)));
    return { x: gx, y: gy };
  }

  function updateProbe(): void {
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
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 2) return;
    canvas.setPointerCapture(e.pointerId);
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
    const pos = clientToGrid(e.clientX, e.clientY);
    hoverPos = pos;
    if (isDrawing) {
      paintAt(pos);
    }
    updateProbe();
  });

  function stopStroke(): void {
    isDrawing = false;
    isErasing = false;
    lastGridPos = null;
  }

  canvas.addEventListener('pointerup', stopStroke);
  canvas.addEventListener('pointercancel', stopStroke);
  canvas.addEventListener('pointerleave', () => {
    hoverPos = null;
    stopStroke();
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
    updateProbe();
  });

  btnThermal.addEventListener('click', cycleThermalMode);

  btnUndo.addEventListener('click', () => {
    if (undoStack.popInto(grid)) {
      updateUndoButton();
      updateProbe();
      showToast('Undid last change');
    }
  });

  btnDemo.addEventListener('click', () => {
    undoStack.push(grid);
    seedStarterScene(grid);
    updateUndoButton();
    updateProbe();
    showToast('Demo lab restored');
  });

  btnClear.addEventListener('click', () => {
    if (grid.countActive() === 0) return;
    undoStack.push(grid);
    grid.clear();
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
      setPaused(!paused);
      return;
    }

    const lower = e.key.toLowerCase();
    if (lower === 's') {
      e.preventDefault();
      if (!paused) setPaused(true);
      stepSimulation(grid);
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

  // Main render/simulation loop with clamped dt so background tabs never spike.
  const STEP_MS = 1000 / 60;
  let lastTime = performance.now();
  let accumulator = 0;
  let fpsFrames = 0;
  let fpsLast = lastTime;

  function frame(now: number): void {
    const rawDt = now - lastTime;
    lastTime = now;
    const clampedDt = Math.min(50, Math.max(0, rawDt));

    if (!paused) {
      accumulator += clampedDt;
      let steps = 0;
      while (accumulator >= STEP_MS && steps < 2) {
        stepSimulation(grid);
        accumulator -= STEP_MS;
        steps++;
      }
      if (steps >= 2) accumulator = 0;
    }

    renderer.render(
      grid,
      thermalMode,
      hoverPos ? { x: hoverPos.x, y: hoverPos.y, radius: brushRadius } : undefined,
    );

    fpsFrames++;
    if (now - fpsLast >= 400) {
      const fps = Math.round((fpsFrames * 1000) / (now - fpsLast));
      statFps.textContent = `${fps} FPS`;
      statParticles.textContent = `${grid.countActive().toLocaleString()} cells`;
      statTick.textContent = `t=${grid.tick}`;
      if (hoverPos) updateProbe();
      fpsFrames = 0;
      fpsLast = now;
    }

    window.requestAnimationFrame(frame);
  }

  // Expose ambient constant reference for clarity in initial probe readout.
  void AMBIENT_TEMP_C;
  window.requestAnimationFrame(frame);
}

init();
