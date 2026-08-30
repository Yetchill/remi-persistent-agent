# Remi Hanfu animation specification

## Canonical identity

The single identity source is `src/assets/pets/remi_hanfu/masters/idle_1.png`. Root-level Miku images and older state frames are not identity references.

- Face: rounded chibi face with a small tapered chin; face width and cheek contour stay fixed.
- Head: stable oversized head-to-body ratio; the centered ahoge defines the top silhouette.
- Eyes: two large blue-gradient eyes with fixed spacing, iris construction, highlights, and upper lashes. Only blink, lid shape, and subtle gaze may change.
- Features: tiny centered nose and mouth; mouth shapes stay below the same nose anchor.
- Hair: navy-black fringe, short face locks, long twin tails with stable volume/length, and one ahoge.
- Ornaments: exactly two navy flower/bun ornaments, each with one white blossom and one pearl-and-white-tassel drop.
- Clothing: white cross-collar Hanfu top, navy trim, pale-blue embroidery, navy sash/bow, long white sleeves with navy cuffs, and navy skirt with white inset and pale floral/cloud embroidery.
- Rendering: clean dark-blue anime line, soft cel-painterly shading, blue-white highlights; no shadow, glow, blur, detached effects, text, or scenery.

Allowed changes are mouth shape, eyelids, gaze, hands/arms, tiny head tilt, breathing, sleeve/tassel/twin-tail follow-through, and state-relevant attached props. Forbidden changes are face width, head scale, eye construction/spacing, identity, camera, clothing design, ornament count, or unrelated props.

## Master canvas and registration

- Master format: one independent 1024 × 1536 RGBA PNG per frame under `masters/`; never a sprite sheet.
- Canonical visible target: 1473 px high, centered near x=512, foot baseline y=1489.
- Camera: front or restrained front three-quarter only.
- Safe margin: at least 24 px after normalization; generation requests at least 80 px.
- Transparent pixels have zero hidden RGB; alpha below the cleanup threshold is cleared.
- Ordinary standing states may be uniformly normalized to the canonical height and bottom center.
- Gesture/scene states use fixed-scale normalization: the generated character scale is preserved and the complete character/prop group is translated only. Raised hands, a book, chair, pillow, or bed must never make the face smaller.
- White sleeves, socks, book pages, chairs, and bedding are presumed foreground. Chroma removal targets only the known vivid-green key; bright-neutral removal is a reviewed fallback, not the scene-state default.

## Runtime clips

| State   | Frames | Frame time | Role                                                |
| ------- | -----: | ---------: | --------------------------------------------------- |
| idle    |      5 |     520 ms | breathing, blink, tiny hair/sleeve motion           |
| walk    |      6 |     125 ms | retained alternating-foot contact/down/passing gait |
| talk    |      5 |     260 ms | anchored talk pose, mouth/blink/small hand motion   |
| think   |      4 |     620 ms | hand near face, gaze/lid/head micro-motion          |
| sleep   |      4 |    1000 ms | closed-eye slow breathing/rest                      |
| curious |      4 |     620 ms | look, tilt, return                                  |
| wave    |      5 |     260 ms | raise, wave, settle                                 |
| stretch |      5 |     520 ms | prepare, raise/hold, return                         |
| happy   |      4 |     360 ms | restrained happy/bounce gesture                     |
| reading |      4 |     700 ms | same-frame book, gaze/blink/page micro-motion       |
| doze    |      3 |     900 ms | drooping head, slow blink/closed-eye breathing      |

Priority is `sleep > reading/doze > talk > think > explicit emote > walk > idle micro > idle`. Reading, doze, emotes, talk, think, sleep, and drag pause wander. Short emotes return to an unexpired scene; talk temporarily overrides and then restores it.

## Generation provenance

The default built-in `image_gen` path generated 43 new masters; no image CLI or API key was used. Each frame was a separate call grounded in the canonical or its approved state base.

- Basic families: idle 5, talk 5, think 4, sleep 4. Each state was generated from one approved base, then edited only for breathing, blink/gaze, mouth, hand, tassel, and hair micro-motion.
- Companion actions: curious 4, wave 5, stretch 5, happy 4.
- Scene actions: reading 4 with a same-frame navy book, and doze 3.
- Walk 6 remains the approved Phase 1 gait and was copied into the master layer.

Prompts locked face shape, eye spacing/design, head/body ratio, twin-tail volume, ahoge, ornaments, Hanfu construction/palette, orthographic camera, 1024 × 1536 canvas, padding, and registration. They prohibited checkerboard, scenery, text, shadows, detached effects, motion lines, blur, crop, costume changes, and extra props. After repeated transparent-edit checker failures, production variants used one uniform `#00FF00` chroma background from the start. One happy variant with detached white puffs was rejected and replaced.

## QA gates

Run master structure/background QA:

```bash
python3 scripts/validate_animation_assets.py \
  --assets-dir src/assets/pets/remi_hanfu \
  --manifest src/assets/pets/remi_hanfu/manifest.json \
  --canonical masters/idle_1.png \
  --report-json reports/phase2-master-assets.json \
  --contact-sheet reports/phase2-full-contact-sheet.png \
  --zoom-sheet reports/phase2-full-zoom-qa.png
```

Run head/face QA:

```bash
python3 scripts/qa_master_identity.py \
  --assets-dir src/assets/pets/remi_hanfu \
  --manifest src/assets/pets/remi_hanfu/manifest.json \
  --canonical src/assets/pets/remi_hanfu/masters/idle_1.png \
  --report-json reports/phase2-master-identity.json \
  --head-sheet reports/phase2-full-head-crops.png \
  --overlay-sheet reports/phase2-full-canonical-overlay.png
```

The identity script uses a warm-skin face component, face-relative eye and ornament candidates, fixed head crops, and red-canonical/cyan-target alpha overlays. Face-width errors block acceptance. Head/eye/ornament candidates remain warnings requiring visual review because blink, tilt, raised sleeves, hand-to-face poses, and legacy walk can confuse automatic landmarks.

Accepted Phase 2 outputs:

- `reports/phase2-master-assets.json`: 49 frames, zero structural/background errors.
- `reports/phase2-full-contact-sheet.png` and `phase2-full-zoom-qa.png`: checker/black/magenta/alpha review.
- `reports/phase2-master-identity.json`: zero identity errors after face-relative detection.
- `reports/phase2-full-head-crops.png` and `phase2-full-canonical-overlay.png`: fixed-scale visual identity gates.

The remaining master warning is the reviewed white-stocking component in `walk_6`, not background matte.

## Master-to-runtime pipeline

`scripts/build_runtime_assets.py` exports every referenced master to transparent lossless WebP:

- `runtime/1x`: 256 × 384.
- `runtime/2x`: 512 × 768.
- `runtime/runtime-manifest.json`: hashes, source mapping, state mapping, dimensions, compressed bytes, and estimated RGBA decode bytes.

The UI selects density by device pixel ratio and decodes only the current state family. A two-family LRU stores URL/readiness metadata only; decoded `Image` objects are released. State changes keep the last valid frame visible until the target family finishes decoding. Missing runtime assets and invalid imported-pack frames fall back to idle.

Rebuild and verify:

```bash
python3 scripts/build_runtime_assets.py
python3 scripts/build_runtime_assets.py --check
```
