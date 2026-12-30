<h1 align="center">Remi</h1>

<p align="center">
  A desktop companion for macOS who remembers you, even when you switch models.
</p>

<p align="center">
  <a href="#what-remi-can-do">What Remi can do</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="docs/screenshots/remi-walk.gif" width="640" alt="Remi walking by a lake beneath cherry blossoms">
</p>

## What Remi can do

Remi is a local-first macOS desktop companion powered by LLMs. Her memories, notes, reminders, and personality live on your Mac rather than inside a single model provider.

- **Persistent memory across models**: Remembers facts, preferences, and shared history locally. You can switch models or providers anytime without losing continuity, and inspect or edit what she remembers in Settings.
- **Desktop companionship & 11 animations**: Lives on your desktop, wanders around (or stays put), and responds with 11 built-in animations such as waving, reading, and sleeping. Customize her name, size, opacity, and character pack.
- **Reminders, todos & notes**: Ask her in natural language to set reminders, track todos, or save notes. Reminders are scheduled locally on your Mac and still trigger even when Do Not Disturb is on.
- **Flexible model connections**: Connect via API key (OpenAI, DeepSeek, Qwen, Kimi, or any OpenAI-compatible endpoint) or sign in with your ChatGPT account through the [Codex CLI](https://developers.openai.com/codex/cli/).
- **Customizable personality & pace**: Edit her tone and persona (`SOUL.md`), toggle proactive chat, and set chat frequency, Do Not Disturb, or quiet hours.

### Preview

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/remi-settings.png" alt="Desktop appearance and animation settings">
      <br><sub>Appearance, size, opacity &amp; character packs</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/remi-providers.png" alt="Model provider connections">
      <br><sub>Built-in providers, Codex login &amp; custom endpoints</sub>
    </td>
  </tr>
</table>

<details>
  <summary>More previews: chat bubble &amp; all 11 animations</summary>
  <br>
  <p align="center">
    <img src="docs/screenshots/remi-chat.png" width="360" alt="Remi chat bubble">
  </p>
  <p align="center">
    <img src="docs/screenshots/remi-actions.gif" width="640" alt="All 11 Remi animations">
  </p>
</details>

## Quick start

### 1. Run locally

Install **Python 3.12**, **uv**, **Node.js**, **stable Rust** and the **Xcode Command Line Tools** on your Mac. Run these commands from the project root.

```bash
uv sync --locked --python 3.12
npm ci
npm run tauri -- dev
```

### 2. Connect a model

> Note: The app interface is currently in Chinese.

1. Right-click Remi on your desktop and open **Settings** → **Model Connection**.
2. Choose a provider (OpenAI, DeepSeek, Qwen, Kimi, or Custom OpenAI-compatible API) and enter your API key — or select **Codex** to sign in with ChatGPT via the [Codex CLI](https://developers.openai.com/codex/cli/).
3. In the [model picker](docs/screenshots/remi-model-picker.png), check the models you want (or enter a custom model ID), add them to your available list, and set one as the default.

### 3. Interact with Remi

Run `uv run remi chat` in the project directory to continue the same conversation in a terminal.

- **Click Remi** to open the chat bubble (or wake her up if she is asleep).
- **Drag Remi** to move her anywhere on your screen.
- **Right-click Remi** to open Settings, where you can adjust her appearance, edit her personality, configure proactive chat / quiet hours, or review and correct her memories.

A few things you can try saying:
- *“Remind me to stretch in 25 minutes.”* — sets a local reminder.
- *“Save a note: currently on page 42.”* — saves a searchable note.
- *“Read with me”* / *“Good night”* — switches her desktop animation to reading or sleeping.

## Privacy

Remi stores chats, notes, reminders, and memories locally on your Mac. When you chat with a remote provider, that provider receives recent messages, relevant retrieved memories, and Remi’s persona. Proactive chat can also send requests in the background; you can turn it off or set quiet hours in Settings.

API keys are saved in a local plaintext file that only your user account can read.

---

[Architecture](ARCHITECTURE.md) · [Animation guide](docs/character-animation-spec.md) · [Changelog](CHANGELOG.md)
