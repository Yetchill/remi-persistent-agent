# Phase 1 — 3-hour high-yield optimization report

Date: 2026-08-30 (Asia/Shanghai)

## 1. Baseline and scope control

The local workspace, not the remote repository, was used as the source of truth. The worktree already contained extensive uncommitted changes before this pass, including Agent runtime, heartbeat, provider, settings, window, and item work. No reset, cleanup, checkout, or unrelated overwrite was performed, and no commit was created.

Baseline verification before implementation:

- TypeScript typecheck: passed.
- Vitest: 13 files / 71 tests passed.
- Rust: 52 tests passed.
- Existing animation pack: idle 3 frames, talk 3 frames, think 1 frame, sleep 1 frame, with no walk state.
- Existing reminder layer: persistent CRUD existed, but there was no independent due-time dispatcher.

## 2. Completed changes

- Added real multi-frame walking and thinking art, normalized the complete character pack, and connected five visual states: idle, walk, talk, think, and sleep.
- Replaced interval-based animation playback with requestAnimationFrame plus elapsed-time frame selection.
- Made wander movement play walk, face the movement direction, favor short/medium horizontal trips, pause for higher-priority interactions, and reject stale/concurrent loops.
- Added an independent deterministic one-shot reminder scheduler with persistence, cancellation, restart recovery, overdue delivery, lease-based retry, and provider-independent local bubbles.
- Added a tokenized reminder UI-ready handshake and serialized bubble mutations so startup or interactive-chat races do not silently consume reminders.
- Made heartbeat quieter, grounded, less repetitive, and observably capable of choosing NOOP.
- High-impact review fix selected for the optional improvement: startup reminder delivery readiness and bubble race hardening.

## 3. Core files changed

Animation and movement:

- `src/pet/animation.ts`, `animation.test.ts`
- `src/pet/motion.ts`, `motion.test.ts`
- `src/pet/PetArtwork.tsx`, `PetView.tsx`, `packs.ts`, `packs.test.ts`, `assets.ts`
- `src/windows/PetWindow.tsx`, `src/styles.css`
- `src-tauri/src/pet_pack.rs`
- `src/assets/pets/remi_hanfu/*`
- `scripts/validate_animation_assets.py`
- `docs/character-animation-spec.md`

Reminder and local time:

- `src-tauri/src/reminder.rs`, `database.rs`, `items.rs`, `lib.rs`, `window.rs`
- `src/items/items.ts`, `reminderUi.ts`, `reminderUi.test.ts`
- `src/skills/builtins.ts`, `registry.test.ts`
- `src/chat/ChatPanel.tsx`, `bubbleState.ts`, `bubbleState.test.ts`
- `src/windows/events.ts`

Heartbeat:

- `src/agent/heartbeat.ts`, `heartbeat.test.ts`
- `src/agent/context.ts`, `context.test.ts`
- `src/agent/runtime.ts`, `runtime.test.ts`

## 4. Animation states and frame counts

| State |   Unique PNG files | Runtime loop | Result                                       |
| ----- | -----------------: | -----------: | -------------------------------------------- |
| idle  |                  3 |      4 steps | breathing/blink/sway loop                    |
| walk  |              6 new |      6 steps | alternating-foot gait during actual movement |
| talk  |                  3 |      4 steps | mouth and restrained gesture changes         |
| think | 3, including 2 new |      4 steps | multi-frame thinking micro-motion            |
| sleep |                  1 |       static | highest-priority resting pose                |

The pack contains 16 unique PNG files in total. Visual priority is `sleep > think > talk > walk > idle`. Leftward motion mirrors the approved walk art at runtime; stopping returns to idle. Talking, thinking, sleeping, dragging, disabled auto-wander, and the post-drag cooldown pause movement.

## 5. Canonical character reference

Canonical frame: `src/assets/pets/remi_hanfu/idle_1.png`.

The unrelated root-level Miku images were deliberately excluded. The stable identity contract fixes the rounded chibi face, blue eye construction, navy twin-tail hair and ahoge, two symmetric flower/tassel ornaments, white-and-navy Hanfu structure, soft cel-painterly shading, front/restrained three-quarter camera, and whole-body registration.

Full specification: `docs/character-animation-spec.md`.

## 6. Image generation and consistency results

The `imagegen` skill used its default built-in `image_gen` path—no CLI, API key, or fallback model—to produce six walk frames and two additional think frames. One output had native alpha; seven used baked neutral/checker mattes. The deterministic Pillow normalizer removed edge-connected matte plus conservatively classified enclosed checker components, converted to true RGBA, uniformly scaled without stretching, bottom-centered each figure, cleared alpha below 12, and cleared hidden RGB under transparent pixels.

Prompt set summary:

- Walk used six separately generated contact/down/passing poses: right-foot contact, right-foot recoil, left-foot passing, left-foot contact, left-foot recoil, and right-foot passing. Every prompt locked the canonical face, eye spacing, navy twin tails/ahoge, flower-and-tassel ornaments, Hanfu construction, proportions, camera, canvas, bottom-center registration, and baseline, while forbidding scenery, checkerboard, shadows, effects, text, blur, crop, props, or costume changes.
- Think used `think.png` as the edit target: one frame adds a slight breathing rise, half blink, tiny up-right gaze and tassel lag; the next reopens the eyes, shifts gaze slightly screen-left, and settles the head/breathing pose. Identity, clothing, scale, baseline, and all non-motion details were locked.

Final deterministic results (`reports/animation-assets.json`):

- Canvas: 1024 × 1536 for every frame.
- Format: RGBA with real transparent pixels.
- Target visible height: 1473 px.
- Foot baseline: y=1489.
- Horizontal center: approximately x=512.
- Missing/blank frames: 0.
- Visible pixels touching the canvas edge: 0.
- Validator errors: 0.
- Validator warnings: 1 reviewed visual candidate. `walk_6` contains a narrow bright-neutral component at `[512,1160,527,1314]`; zoom/alpha review confirms it is the character's white stocking, not matte.

The three-background contact sheet (`reports/animation-contact-sheet.png`) and new-frame zoom sheet (`reports/animation-new-frames-zoom-qa.png`) were visually reviewed on checker, black, magenta, and alpha views. An independent review initially found enclosed matte in the generated hair loops; all eight raw generated frames were rebuilt with the stricter cleanup and re-reviewed. The final sheets show no obvious checker residue, colored alpha fringe, cropped hair/sleeves/feet, white-edge loss, empty frames, severe face-size jump, or baseline pop. The walk row shows alternating foot contact and weight changes; think is now a coherent three-pose micro-animation. The JSON report preserves eight source hashes and per-frame background-removal provenance across ordinary validation reruns.

## 7. Animation runtime and movement implementation

- Explicit clip metadata defines per-state frame timing and loop behavior.
- `requestAnimationFrame` derives frames from elapsed time, avoiding interval drift and unnecessary frame-zero resets.
- All built-in or selected pack frames are decoded ahead of use when possible.
- Wander targets are mostly short/medium horizontal moves, with restrained vertical drift and distance-scaled duration.
- Movement direction is explicit (`left`, `right`, `none`); left uses a runtime horizontal flip.
- Generation guards and AbortSignal cleanup prevent overlapping wander loops and stale callbacks.
- Abort listeners are removed on normal timeout/frame completion to avoid long-running listener accumulation.
- Interrupted moves preserve the last native position, preventing snap-back after talk, think, drag, or setting changes.
- Window preparation now completes size/position recovery and releases the opacity-ready gate before wander pause decisions. Persisted sleep remains visible; interrupted talk/think/wander recovers to idle.
- Drag start synchronously invalidates the old wander generation before React cleanup, preventing an in-flight native position call from seeding or persisting a stale post-drag coordinate.
- Empty imported loops fall back to a non-empty state. Imported-frame decode or `<img>` failure falls back to built-in idle instead of leaving a blank pet.

## 8. Reminder and scheduler implementation

The Rust reminder scheduler is independent of heartbeat and the model provider. It polls local SQLite for the earliest due pending reminder, atomically leases it, asks the local bubble window to display it, and finalizes it as done only for the matching lease token.

Supported behavior:

- Create, list, cancel, complete, and delete persistent reminders.
- Trigger during application runtime without an LLM/provider.
- Recover pending reminders after restart.
- Deliver overdue reminders once after the UI listener is ready.
- Retry when the interactive/proactive/reminder bubble is busy or when emission fails.
- Prevent ordinary duplicate delivery through status plus exact-token finalize/release.
- Invalidate an in-flight token when the reminder is cancelled.
- Resolve elapsed times such as “20 minutes later” and local calendar times such as “tomorrow at 09:00”. Nonexistent DST wall-clock times are rejected instead of silently shifted.

Reliability hardening added during review:

- The ChatPanel registers its speech listener before enabling reminder delivery.
- Registration IDs prevent an old page cleanup from disabling a newer reload.
- UI-not-ready reminders are not claimed.
- Startup no longer clears all claims; abandoned claims become eligible only after a 30-second lease timeout, preserving multi-instance safety.
- Interactive and speech bubble mutations share one Rust mutex, closing the visible-check/open race.
- Scheduler errors are logged and use a one-second retry delay.

## 9. Heartbeat improvements

- Existing hard gates remain: heartbeat disabled, proactive interaction off, DND, quiet hours, sleeping/busy state, recent user interaction, hourly cap, and cooldown.
- Grounded context now includes local time/time-of-day, interaction age, mood, energy, boredom, activity, current goal, recent proactive history, and reminder counts only.
- Reminder titles and due text are not injected; heartbeat cannot impersonate the deterministic scheduler.
- The prompt treats NOOP as healthy and forbids customer-service phrasing, fixed openings, fabricated user activity, or claims of seeing the screen.
- Production proactive speech is limited to 80 Unicode characters and checked for normalized near-duplicates across punctuation/spacing variants.
- Trace outcomes distinguish policy blocking, model NOOP, malformed output, near-duplicate suppression, excessive length, and the final NOOP outcome.
- Any visible chat, reminder, or speech bubble blocks heartbeat before the Provider and is checked again before execution, so an unseen proactive message does not enter history or consume cooldown/hourly quota.

## 10. Final verification and actual run

- Vitest: 14 files / 87 tests passed.
- Rust: 60 tests passed.
- TypeScript typecheck: passed.
- Production Vite build: passed (100 modules transformed).
- Animation validator: passed with 0 errors / 1 reviewed white-stocking warning.
- Prettier check: passed.
- `cargo fmt --check`: passed.
- `git diff --check`: passed.
- Python validator compile check: passed.
- Final Tauri dev launch: Vite ready in 99 ms; Rust dev build finished in 1.23 s; `target/debug/remi` launched and remained running during the observation window with no scheduler, WebView, or runtime error output; the session then exited normally via Ctrl-C.

Observed effect change:

- Movement now has visible foot cadence instead of translating a static idle picture.
- Idle, talk, and think loops share one size/baseline contract; think no longer freezes on one pose.
- Higher-priority interaction interrupts movement cleanly and resumes from the last native position.
- Reminder delivery no longer waits for a heartbeat/chat turn or provider availability.
- Heartbeat can remain silent for a recorded reason and repeated wording is deterministically suppressed.

## 11. Known limits

- SQLite-to-WebView delivery uses an at-least-once lease. A process crash after a successful UI emission but before DB finalization can repeat that reminder after the 30-second lease expires; eliminating both loss and duplication across that boundary would require durable frontend acknowledgements/idempotency.
- A crash-abandoned reminder may therefore be delayed by up to 30 seconds after restart.
- Recent proactive text similarity history is in memory for the current process (up to eight messages). Persisted cooldown/hourly gates still survive restart, but textual similarity does not.
- Sleep remains a deliberate static pose; the four required animated groups are idle, walk, talk, and think.
- Walk is a front/restrained three-quarter gait mirrored for left movement, not a separately generated side-profile pair.
- The 16 bundled 1024×1536 PNGs total roughly 16 MB and may approach roughly 96 MiB of decoded RGBA surface area when all are cached; runtime-sized WebP derivatives or state-scoped preloading are worthwhile later optimizations.
- Speech timers still lack a backend generation/owner token. The normal interactive-open path cancels the timer, but a very narrow cross-thread ordering window could let an already-issued old hide command race a newly opened bubble.
- A real user-data reminder was not created during the smoke launch, to avoid mutating the user's persistent profile. Delivery paths were exercised through deterministic Rust and TypeScript tests.

## 12. Next five highest-value tasks

1. Add durable reminder render acknowledgements keyed by reminder/attempt ID for stronger crash-boundary idempotency and an end-to-end Tauri reminder test.
2. Produce runtime-sized WebP derivatives while retaining PNG masters, reducing bundle size, decode latency, and memory use.
3. Add a small animation preview/debug panel for manual state, direction, FPS, and transition inspection.
4. Persist a privacy-safe hash/signature of recent proactive copy so duplicate suppression survives restart without storing unnecessary message text.
5. Generate a separate side-facing walk family, or a carefully validated second direction, if stronger directional readability is more valuable than the current mirrored front-three-quarter gait.

## Commit status

No commit was created because the workspace was already substantially dirty before this pass and the touched shared files overlap existing uncommitted work. This avoids accidentally grouping or claiming unrelated user changes.
