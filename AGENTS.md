# sandlab

Real-time falling-sand, thermodynamics, and cellular chemistry sandbox built with zero-dependency TypeScript and HTML5 Canvas.

## Where things live

| Path | What it holds |
|---|---|
| `src/` | Pure simulation engine (`materials.ts`, `grid.ts`, `simulation.ts`, `snapshot.ts`), Canvas renderer (`renderer.ts`), and UI controller (`main.ts`) |
| `public/` | Static shell (`index.html`, `styles.css`) loading compiled `../dist/main.js` |
| `tests/` | Headless Node test suite (`simulation.test.ts`) verifying physics, chemistry, and snapshot safety |
| `dist/` | Compiled ES2022 JavaScript output from `tsc` (gitignored) |
| [CONTEXT.md](CONTEXT.md) | Architecture rules, inputs, outputs, and verification commands |
| [README.md](README.md) | Quickstart, controls, materials, and reaction guide |

## Route by task

| If | Go to | Then stop at |
|---|---|---|
| Editing physics, heat, or materials | `src/materials.ts`, `src/grid.ts`, `src/simulation.ts` | `npm run build && npm test` |
| Editing visuals or thermal overlay | `src/renderer.ts`, `public/styles.css` | `npm run build` + browser check |
| Editing snapshots or undo | `src/snapshot.ts` | `npm run build && npm test` |
| Checking invariants or rules | [CONTEXT.md](CONTEXT.md) | all checks pass |

## The one rule

Keep `materials.ts`, `grid.ts`, `simulation.ts`, and `snapshot.ts` strictly DOM-free so they remain fast, deterministic, and testable in Node.
