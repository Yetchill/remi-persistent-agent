# Remi Hanfu v3

The stable pack ID remains `remi-hanfu-v1` so that existing profiles keep working.

- `masters/idle_1.png` is the original character reference.
- `strips/*.png` are registered source rows, with 336 × 448 transparent cells.
- `manifest.json` maps states to source rows and ordered [frame index, hold in milliseconds] pairs.
- `runtime/*.webp` are the only built-in animation images imported by Vite.

Run `python3 scripts/build_runtime_assets.py --check` from the project root with Pillow installed. See [the animation guide](../../../../docs/character-animation-spec.md) for details.
