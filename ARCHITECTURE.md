# Remi architecture

## Start with the Agent

[中文代码导读](src/agent/README.md) follows a question from the chat bubble to long-term memory and back.

| Entry                                                                                     | Responsibility                                                                                                                        |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| [runtime.ts](src/agent/runtime.ts)                                                        | `handleUserMessage` and `recordAgentHeartbeat` queue work. `runTurn` coordinates one turn.                                            |
| [desktop.ts](src/agent/desktop.ts)                                                        | Bind the runtime to native commands, skills and window callbacks.                                                                     |
| [context.ts](src/agent/context.ts) and [prompts/](src/agent/prompts/)                     | Combine the editable persona, recent messages and retrieved facts with the action contract and either chat or heartbeat instructions. |
| [modelLoop.ts](src/agent/modelLoop.ts)                                                    | Request model steps, pass tool observations back and return validated final actions.                                                  |
| [actions.ts](src/agent/actions.ts) and [protocol.ts](src/agent/protocol.ts)               | Validate the full action envelope and recognize provider-specific markup.                                                             |
| [execute.ts](src/agent/execute.ts)                                                        | Apply speech, memory and state changes. Tool calls are excluded from its input type.                                                  |
| [events.ts](src/agent/events.ts)                                                          | Identify turns and correlate traces.                                                                                                  |
| [heartbeat.ts](src/agent/heartbeat.ts) and [heartbeatTurn.ts](src/agent/heartbeatTurn.ts) | Compute the proactive policy and enforce it at request and delivery time.                                                             |

See [tests/](src/agent/tests/) for executable examples with scripted providers. The [skill registry](src/skills/registry.ts) owns permission checks. The [built-ins](src/skills/builtins.ts) own argument validation and each tool's implementation.

## Window boundaries

`src/App.tsx` loads one React entry point per Tauri WebView. Rust owns window placement, storage, HTTP and background scheduling. The main process uses a single SQLite connection protected by a mutex. It keeps the existing app identifier and initializes older databases in place.

| Entry                        | Responsibility                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| `windows/PetWindow.tsx`      | Owns the agent, bridges chat and scheduler events, restores placement and handles the context menu |
| `chat/ChatPanel.tsx`         | Interactive input, latest reply, timed speech and reminder delivery                                |
| `windows/SettingsWindow.tsx` | Loads settings, serializes edits and publishes committed changes                                   |
| `settings/SettingsPanel.tsx` | Five pages with direct controls for appearance and interaction                                     |
| `settings/Advanced.tsx`      | Expandable tool catalog, profiles, scheduler controls, diagnostics and request history             |

`windows/subscriptions.ts` defers native listener registration past a discarded React mount and disposes registrations that finish after unmount. The chat WebView registers its listener before telling Rust that reminders can be delivered.

The desktop window and settings preview share `pet/PetArtwork.tsx`. `pet/playback.ts` schedules scene transitions and gestures. The Web Animations API plays stationary actions and settings previews. During desktop walks, `pet/motion.ts` schedules the poses and `pet/useWander.ts` commits one native position per footfall. The local drag handler takes ownership of position before canceling an active walk. See the [animation guide](docs/character-animation-spec.md).

## Chat and tools

`agent/desktop.ts` binds the Tauri clients to `AgentRuntime`. Local clicks, drag events and normal animation do not call the model. User messages and proactive checks share a serialized queue. The queue also covers recording a user message, so a second turn cannot change the first turn's input before it runs.

1. Apply local policy. For proactive turns, check quiet hours, recent interaction, sleep, in-flight activity, bubble visibility, cooldown and hourly limits.
2. Build one base context per turn from SOUL, model metadata, mood, activity, goal, up to 12 messages, relevant active memories and the relationship summary. User input stays in a user message. Coordinates and opacity are omitted from the normal state block.
3. Describe enabled tools as short signatures. A user turn has 25 built-ins. A proactive turn sees only the 12 read-only tools. The registry checks permissions again at execution time.
4. Parse and validate the entire model response before executing any action. The agent can request local tools, speak, remember, change a high-level state or do nothing. The model never supplies desktop coordinates.
5. Feed tool observations back to the model. Repeated consecutive calls with identical inputs are blocked. The loop stops after five steps. A proactive turn can finish with one safe action and cannot write memory.

A complete XML `skill_call` with flat parameters enters the same validation path as a JSON tool action. Plain text can only become speech. A user turn can request one format correction within its five-step budget. Disallowed actions fail validation. Old assistant messages containing internal tool markup are filtered when loading history, without running or deleting them.

The native bridge sizes and positions a bubble before showing it and emitting its content. Timed speech passes clicks through to the desktop. Clicking the pet reopens the interactive view. Receiving a reply unlocks the input independently of the speaking animation.

## Persistent state

- The [memory module](src-tauri/src/memory/) separates classification (`policy.rs`), lifecycle decisions (`write.rs`), ranking (`retrieve.rs`) and manual management (`inspect.rs`). A candidate can add, update, merge, supersede or leave existing records unchanged. Retrieval filters expired and inactive records. Explicit facts take precedence over lower-confidence inferences. Memory details supply provenance and relations on demand.
- The [database module](src-tauri/src/database/) shares one connection. `schema.sql` describes a new installation. `schema.rs` handles upgrades. Queries live in `history.rs`, `memory.rs`, `items.rs`, `profile.rs` and `providers.rs`. A read-modify-write state patch holds one lock. The two legacy energy and boredom columns are left intact for compatibility and excluded from runtime state.
- `soul.rs` seeds the editable app-data SOUL.md only if absent. `profile.rs` exports portable data, previews imports, backs up the local profile and replaces portable state. Provider credentials, local conversation, task lists and traces are separate.
- The [provider catalog](src-tauri/src/provider/mod.rs) supplies the active model to [completion.rs](src-tauri/src/provider/completion.rs), which selects an OpenAI-compatible endpoint or the local Codex client. `credential.rs` reads keys from an owner-only plaintext file outside SQLite. Keys are sent in the authorization header. The log body contains no HTTP headers.
- `trace.rs` exposes the 50 most recent request summaries, a single on-demand detail query, a session-only body capture switch and an explicit clear action. Request bodies are off by default. Existing logs remain until cleared. Chat history and event/action traces have independent lifecycles.

## Model discovery

The directory returned by a service is temporary. The SQLite catalog holds the user's chosen entries with stable IDs and local display names. Only the catalog is broadcast across windows. Both bulk selection and manual entry merge on the exact trimmed model ID within one provider.

- `providers/ModelDirectory.tsx` waits for input to settle, ignores late replies to superseded lookups and only runs while the model page is visible.
- [model_list.rs](src-tauri/src/provider/model_list.rs) normalizes the base URL, fetches model pages from the original endpoint and returns IDs and names. Stored keys are bound to the saved provider URL. Redirects are disabled. Discovery does not make inference calls or write request bodies.
- [codex.rs](src-tauri/src/provider/codex.rs) starts the [Codex App Server](https://developers.openai.com/codex/app-server/) over stdio in an empty temporary directory. It reads the account type, delegates browser OAuth to Codex on request and pages through visible text models. Each inference runs in a read-only ephemeral thread. Native shell, plugins, hooks, image generation, web search and multi-agent features are disabled. Remi accepts the final text and token counts through the same response path as API-backed models.

## Background work

The Rust workers in `heartbeat.rs` and `reminder.rs` each have a single wake channel. Settings and profile edits wake the heartbeat worker. New reminders and UI registration wake the reminder worker. A worker waits until its next deadline or a notification, checking the wall clock at least every 30 seconds while idle. It handles busy delivery and in-flight work separately.

Proactive speech checks use successful speech timestamps, including the previous six hours for the longest possible cooldown. The hourly quota counts only the latest hour. The runtime repeats the policy check before speaking and rejects near duplicates. Development-only acceleration is separate from the force-speech diagnostic.

Reminders use a persisted deadline and a claim token. A busy bubble releases the claim for retry. Successful delivery marks the item done. A stale claim can be recovered after restart. The reminder worker requires neither an active provider nor a mounted pet animation.
