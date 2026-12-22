# sandlab — Context & Checks

One job: run a deterministic, 60 FPS cellular physics & thermodynamics sandbox (`480 × 320` grid) in the browser with zero runtime dependencies.

## Inputs
- Project rules: [AGENTS.md](AGENTS.md)
- Public usage: [README.md](README.md)

Do NOT load: `node_modules/` or `dist/` into agent context.

## Architecture Invariants
- Pure core (`src/materials.ts`, `src/grid.ts`, `src/simulation.ts`, `src/snapshot.ts`) must never import DOM globals (`window`, `document`, `HTMLCanvasElement`).
- Every relative import in `src/*.ts` uses the explicit `.js` extension so `tsc` output runs directly in both browser ES modules and Node 22.
- All grid coordinates are bounds-checked; particle temperatures are clamped to `[-200, 2000]` °C.
- Snapshot imports validate schema version, dimensions, byte size, RLE counts, material IDs (`0..15`), and temperatures before mutating the live grid.

## Verification Checks
```bash
npm run typecheck
npm run build
npm test
```
All three must exit `0` before committing changes.
