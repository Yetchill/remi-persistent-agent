# Remi Hanfu motion

## Identity

The [original master](../frontend/assets/pets/remi_hanfu/masters/idle_1.png) defines Remi. Keep her navy twin tails and ahoge, the two white blossom ornaments and pearl drops, blue eyes, white cross-collar jacket, navy cuffs, dark sash and embroidered skirt. The full figure and both shoes must fit inside each pose. Separate expressions through gaze, sleeves, hands, posture and timing.

The v3 rows were made with the built-in image generation tool, using the local hatch-pet identity and layout workflow and native-alpha extraction from the companion creation toolkit. The [generation prompts](remi-art-prompts.json) describe the selected poses and settings illustrations. Remi uses its own eleven actions. It does not require a Codex pet installation or a ChatGPT pet upload.

![Preview of the final playback](screenshots/remi-actions.gif)

## Timing and registration

The [manifest](../frontend/assets/pets/remi_hanfu/manifest.json) is authoritative. Each pair contains a zero-based exposure index and the duration in milliseconds. Reuse an index for a returning gesture. The runtime uses step-end keyframes so adjacent cells never scroll past the viewer.

| State   | Source frames |    Cycle | Motion                                                   |
| ------- | ------------: | -------: | -------------------------------------------------------- |
| idle    |             6 | 5,153 ms | Long open-eye holds and a short blink                    |
| wave    |             4 | 2,000 ms | Hand lifts, flicks and settles                           |
| happy   |             6 | 2,000 ms | Both hands rise to the cheeks                            |
| curious |             6 | 3,000 ms | Sideways glance, lean and return                         |
| talk    |             6 | 1,298 ms | Mouth changes, hands stay down                           |
| think   |             5 | 4,126 ms | Hand to chin and a thoughtful pause                      |
| reading |             6 | 3,835 ms | Gaze follows the pages of an open book                   |
| stretch |             6 | 2,500 ms | Arms rise, hold and return through the intermediate pose |
| doze    |             6 | 5,000 ms | Slow forward nod                                         |
| sleep   |             6 | 4,800 ms | Hands together at one cheek, eyes closed                 |
| walk    |             8 | 2,000 ms | Two measured steps with hands tucked into sleeves        |

The 65 source cells measure 336 × 448 px. Each action uses a shared scale. Register planted poses by the midpoint between the shoes and a common baseline. For walking, use the head position across both half steps so the leading shoe cannot displace the torso. One clipped thinking pose was excluded. Walking faces right and the renderer reflects the full row for travel to the left.

Each desktop step is a sequence of four held poses. Frames 0 and 4 start a step. Frames 1–2 and 5–6 use a fixed horizontal offset for each pose to keep the supporting shoe on its footprint. The window moves one whole step on frame 3 or 7. It stays at that exact position through the next contact and the return to idle. There is no interpolation between exposures. The renderer mirrors the shoe offsets when walking left.

The stride is 130/448 of the physical window height, rounded once per step. Normal takes 1 second per step, slow takes 1.35 seconds and brisk takes 0.8 seconds. Walks stay level and take two to five steps where space allows. A stalled renderer stops on the last completed footprint. Imported PNG packs follow the same cadence without the built-in character's shoe offsets.

![Desktop walking with fixed foot contacts](screenshots/remi-walk.gif)

The state picker previews one full loop repeatedly. During chat, speech and thought can interrupt a scene. A short gesture resumes for its full dwell after speech, then returns to an unexpired reading or dozing scene. Sleep stops the gesture clock. Native animation pauses when the document is hidden. Reduced motion uses a still frame.

## Rebuilding assets

Use Python with Pillow and WebP support. The committed strips already contain the registered poses. Rebuilding changes only the runtime files.

```bash
python3 scripts/build_runtime_assets.py
python3 scripts/build_runtime_assets.py --check
python3 -m unittest scripts.test_build_runtime_assets
npm test
```

The builder validates frame dimensions, margins, scale, baseline, timeline coverage and the decoded alpha channel. It encodes a single WebP per action. The runtime loads the current action and keeps the previous valid frame visible until decoding finishes. Imported third-party PNG packs use their own loops and fall back to their idle frame for missing states.

For visual review, open the desktop appearance page at the default and minimum window sizes. Check the loop boundary, sleeve and foot movement, the face during blinks, and both light and dark surfaces. Test a second message while Remi is speaking. The development URL `http://localhost:1420/?preview=settings-window` also works without native commands.
