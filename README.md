# sandlab

A real-time **falling-sand, thermodynamics, and cellular chemistry sandbox** built with zero runtime dependencies, TypeScript, and HTML5 Canvas.

## Features
- **16 materials**: Empty, Sand, Water, Oil, Stone, Wood, Glass, Metal, Ice, Fire, Smoke, Steam, Acid, Seed, Plant, and Spark.
- **Thermodynamics & phase changes**: 4-neighbor heat conduction, ambient cooling to `22 °C`, Water ↔ Ice (`< 0 °C` / `> 2 °C`), Water ↔ Steam (`>= 100 °C` / `< 85 °C`), and Sand → Glass (`>= 900 °C`).
- **Chemistry**: Acid dissolves Metal/Stone/Wood/Plant/Sand/Ice (but not Glass); Fire ignites Oil, Wood, and Plant; Water extinguishes Fire into Steam; Seeds sprout into climbing Plants when wet; Sparks conduct through Metal.
- **Thermal vision overlay**: Smooth inferno colormap (`-50 °C` to `1200 °C`), toggleable full or blended.
- **Controls & snapshots**: Pause/step, brush resizing, right-click erase, 12-slot undo (`Ctrl+Z`), hover inspector (`x, y`, material, `°C`), and validated RLE-compressed JSON save/load.

## Quickstart
```bash
npm install        # installs TypeScript (dev-only)
npm run build      # compiles src/ -> dist/ and tests/ -> dist-tests/
npm test           # runs Node 22 headless simulation & snapshot tests
npm run serve      # serves app at http://127.0.0.1:4173/public/
```

## Keyboard Shortcuts
- `1–9`, `0`: Select core materials
- `Space`: Pause / Resume
- `S`: Single-step (when paused)
- `T`: Cycle thermal view (Off → Blend → Thermal)
- `[` / `]` or Mouse Wheel: Brush size
- `Ctrl+Z` / `Cmd+Z`: Undo last stroke or clear
- Right-click drag: Erase
