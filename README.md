# Remi

English · [简体中文](README.zh-CN.md)

Remi is a macOS desktop companion. Click to chat, drag to reposition, or ask her to remember a preference, write a note or set a reminder. Personality and memory stay with Remi when you change models or character packs.

![Remi's eleven animation loops](docs/screenshots/remi-actions.gif)

## Get started

Right-click Remi, open **设置… → 模型连接**, then choose OpenAI, DeepSeek, Qwen, Kimi, Codex or a custom OpenAI-compatible endpoint. If a provider is already configured, use **添加服务商** to add another.

1. Enter a key. Remi automatically requests the [model directory](https://developers.openai.com/api/reference/resources/models/methods/list/) for HTTPS and loopback endpoints. Click **获取模型** for keyless endpoints or remote HTTP. Use a trusted connection.
2. Search and check one or more models. Click **添加到可用列表** to save the connection and add your selection. Use **添加自定义** to enter an ID directly, including if discovery is unavailable.
3. Choose **设为默认** next to the model you want. Refreshing the directory leaves saved models and the default unchanged. A returned ID does not guarantee chat compatibility or inference access.

[Provider picker](docs/screenshots/remi-providers.png) · [Model selection with sample data](docs/screenshots/remi-model-picker.png)

### Codex with ChatGPT

Install the [Codex CLI](https://developers.openai.com/codex/cli/) and select **Codex**. Remi checks for an existing ChatGPT sign-in. If needed, choose **使用 ChatGPT 登录** and authorize in your browser. The [Codex App Server](https://developers.openai.com/codex/app-server/) manages OAuth, lists models and handles ephemeral turns. The CLI keeps its credentials. Removing this connection leaves the CLI signed in. Using Codex as the default routes both chat and proactive turns through that account.

### Desktop interaction

Click Remi to open the input bubble. Try “hello”, “study with me” or “good night”. Click her again to wake her. You can type while she speaks. Esc closes the bubble.

![A chat bubble](docs/screenshots/remi-chat.png)

| Settings page          | Controls                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------- |
| 桌面形象 · Appearance  | Preview all eleven animations, edit name, size and opacity, import and switch PNG character packs |
| 互动偏好 · Interaction | Proactive chat, quiet hours, Do Not Disturb, wandering and the SOUL.md persona editor             |
| 记忆管理 · Memory      | Search, filter, edit, pin, archive, restore, merge and delete memories, inspect provenance        |
| 模型连接 · Models      | Manage providers, keys and models and choose the active backend                                   |
| 高级设置 · Advanced    | Tool list, profile transfer, proactive limits, diagnostics and request logs                       |

![Appearance settings](docs/screenshots/remi-settings.png)

Fresh profiles stay in place by default. Upgrades preserve the user's previous movement setting. The context menu toggles automatic wandering. Under 互动偏好, choose the interval between walks and the pace independently. Each step takes 1.35 seconds on slow, 1 second on normal and 0.8 seconds on brisk. The desktop window advances once per footfall. [Watch the walking preview](docs/screenshots/remi-walk.gif). Local animation needs no model call. Reduced motion displays a still exposure for each pose.

## Tools, proactive chat and privacy

- Chat can use 25 local tools for time, memory, notes, reminders, todos, agenda, companion status and diagnostics. Autonomous turns have access to 12 read-only tools.
- The default scheduler checks about every ten minutes. A check may call the configured model. Remi can stay silent. The default speech cooldown is 30 minutes with at most two proactive messages per hour.
- One-shot reminders run locally once scheduled. If the app is closed they can be delivered after restart. A busy bubble defers delivery. Quiet hours and Do Not Disturb apply to proactive chat.
- The selected model receives the persona, relevant memories and up to twelve recent messages. Using a remote provider sends that context to the provider.
- App data stays under the existing `dev.remi.personal-agent` identifier. SQLite stores conversations, memory, notes, tasks, settings and traces. API keys live in a separate owner-only plaintext file. Profile export includes identity, persona, long-term memories, relationships and preferences. Keys, recent messages, tasks and logs stay local. Import creates a backup first.
- Clear conversation retains long-term memory and logs. Advanced shows the latest 50 request summaries and can clear the entire model request log independently. New request and response bodies are off by default. Enabling them lasts until the app exits. Previously captured bodies remain on disk until cleared.

## Develop and build

Start with [AgentRuntime.runTurn](src/agent/runtime.ts), the [Agent guide in Chinese](src/agent/README.md) and the [module map](ARCHITECTURE.md). Edit personality in **互动偏好 → 性格与说话方式**. The [built-in prompt files](src/agent/prompts/) define the shared action format and separate rules for chat and proactive turns.

Use macOS with Node.js, stable Rust and the Apple Command Line Tools.

```bash
npm ci
npm run tauri -- dev
```

When no provider is configured, `REMI_LLM_BASE_URL` and `REMI_LLM_MODEL` seed the initial provider. Configure any API key in Settings.

```bash
npm run typecheck
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --bundles app
```

Copy `src-tauri/target/release/bundle/macos/Remi.app` to Applications for local use. A local build does not include Developer ID distribution or notarization by default. See the [architecture](ARCHITECTURE.md), [animation guide](docs/character-animation-spec.md) and [changelog](CHANGELOG.md).
