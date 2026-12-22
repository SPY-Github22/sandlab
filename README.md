# sandlab

A real-time **falling-sand, thermodynamics, and cellular chemistry sandbox** built with zero runtime dependencies, TypeScript, and HTML5 Canvas.

## Features
- **High-resolution `480 × 320` pixel world** (153,600 cells) with procedural material textures (sedimentary stone strata, wood grain, brushed metal, crystalline ice, translucent glass refraction, Beer-Lambert depth-darkened water with wave crests, iridescent oil sheen, blackbody fire core), contact bevels/AO, and a quarter-res blurred additive glow lightmap.
- **16 materials**: Empty, Sand, Water, Oil, Stone, Wood, Glass, Metal, Ice, Fire, Smoke, Steam, Acid, Seed, Plant, and Spark.
- **Realistic physics**: Gravity acceleration (`velY`), fast-falling water splashes, convective rising smoke/steam/fire plumes, organic branching plant growth, charring wood heat darkening, thermal diffusion to `22 °C`, Water ↔ Ice (`< 0 °C` / `> 2 °C`), Water ↔ Steam (`>= 100 °C` / `< 85 °C`), and Sand → Glass (`>= 900 °C`).
- **Low-power engine**: `16×16` dirty-chunk sleeping, incremental thermal diffusion, automatic pause on hidden tabs (`visibilitychange`), idle redraw skipping, and a **`Power: Eco / 60 / 30`** FPS toggle.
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
