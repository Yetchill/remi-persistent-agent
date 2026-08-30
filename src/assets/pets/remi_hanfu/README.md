# Remi Hanfu Character Pack v2

Asset layers:

- `masters/*.png`: 49 high-resolution 1024 × 1536 RGBA editing masters.
- `runtime/1x/*.webp`: 256 × 384 transparent lossless runtime frames.
- `runtime/2x/*.webp`: 512 × 768 Retina runtime frames.
- `runtime/runtime-manifest.json`: deterministic master/runtime/state mapping and memory metadata.
- `manifest.json`: state families and loop order. Runtime code never directly imports the master PNGs.

States:

- idle 5, walk 6, talk 5, think 4, sleep 4
- curious 4, wave 5, stretch 5, happy 4
- reading 4 with a same-frame book, doze 3

Build runtime assets with `scripts/build_runtime_assets.py`; use `--check` in validation. Identity, registration, props, generation, and QA rules live in `docs/character-animation-spec.md`.
