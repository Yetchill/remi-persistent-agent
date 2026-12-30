# Changelog

## 0.4.0 - 2026-12-31

- Share one local Python agent between the macOS desktop and the CLI. Install Python 3.12 and run `uv sync --locked --python 3.12` before starting.
- Keep message times and recent tool receipts available across turns. Guard memory revisions, reject quoted tool examples and shorten large tool results without breaking JSON.
- Use indexed SQLite tables and a separate local credential store. The Python data directory is separate from 0.3.4. Existing Rust profiles are not automatically migrated.
- Create the settings window on demand and release it after closing when there are no pending edits.

## 0.3.4 - 2026-12-29

- Separated turn scheduling, model steps, tool validation, final actions and proactive checks. Added an [Agent guide](https://github.com/Yetchill/remi-persistent-agent/blob/ffbdbd22eeebaa75b09ffaaa8d296508652a3f68/src/agent/README.md) and separate prompt files.
- Recognize complete XML skill requests, keep internal tool instructions out of speech and allow one bounded format correction. Loading older conversations skips leaked assistant markup.
- Retrieve confirmed names for identity questions and preserve corrections across restarts. Keep memory replacement and reminder claims atomic.
- Grouped native persistence, memory and provider modules by responsibility. Historical animation reports remain available with [v0.2.0](https://github.com/Yetchill/remi-persistent-agent/tree/v0.2.0/reports).

## 0.3.3 - 2026-12-29

- Anchor the supporting shoe during weight transfer and advance the window exactly once per step. Keep it level and still between footfalls.
- Render the desktop walking frames from the same sequence as the native moves. Hold the final pose while the resting action loads.

## 0.3.2 - 2026-12-29

- Slowed walking from 0.55 to 1 second per step at normal speed. All three speeds now control both the footsteps and the desktop window.
- Replaced screen-width acceleration with short walks measured in full steps. Pause at each footfall and settle in place after a long rendering stall.

## 0.3.1 - 2026-12-29

- Discover models after key entry. Search, select multiple models, add custom IDs and independently choose a default.
- Connect through the local Codex CLI with ChatGPT OAuth. Read model availability and run ephemeral text turns without copying OAuth credentials into Remi.
- Keep discovery results transient, preserve existing provider settings and prevent saved keys from following an edited endpoint or a redirect.

## 0.3.0 - 2026-12-29

- Rebuilt eleven Remi Hanfu actions as 65 registered exposures in eleven WebP strips. Added a matching macOS icon and live preview.
- Reorganized settings into five Chinese-language pages with light and dark appearances. Moved diagnostics, tools, request history and profile transfer into Advanced.
- Kept all 25 local tools. Compact signatures reduce the default chat prompt. Reply entry no longer waits for speech animation to finish.
- Disabled wandering for new profiles, preserved existing movement settings and retired energy and boredom from runtime state.
- Replaced idle database polling with deadline-aware waits and wake notifications. Fixed cooldowns longer than an hour.
- Made new model request and response body logging opt-in for the current run. Older logs can be cleared independently of chat history.

## 0.2.0 - 2026-08-30

- Rebuilt the Remi Hanfu animation system with consistent idle, talk, think, sleep, walk, emote, reading, and doze states.
- Added deterministic chat intent-to-pose mapping and low-frequency idle behavior scheduling.
- Added reliable persistent one-shot reminders and quieter, context-aware heartbeat behavior.
- Split high-resolution master art from 1x/2x WebP runtime assets with state-scoped preloading.
- Added face/head, transparency, contact-sheet, runtime-memory, and asset provenance QA.
- Improved provider credential persistence, profile/memory tools, speech bubbles, and imported pet-pack fallback behavior.
