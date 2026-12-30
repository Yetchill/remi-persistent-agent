<h1 align="center">Remi</h1>

<p align="center">
  A desktop companion for macOS who remembers you, even when you switch models.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/screenshots/remi-actions.gif">All 11 animations</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="docs/screenshots/remi-walk.gif" width="640" alt="Remi walking by a lake beneath cherry blossoms">
</p>

## Reading with Remi

Click Remi and say **“Read with me”** to see her open a book. Try **“Remind me to stretch in 25 minutes.”** The reminder runs on your Mac, even with Do Not Disturb on.

Before you close the book, ask her to save your page number as a note. Say **“Good night”** and she’ll fall asleep. Click her again to wake her.

## Quick start

Install Node.js, stable Rust and the Xcode Command Line Tools on your Mac. Run these commands from the project root.

```bash
npm ci
npm run tauri -- dev
```

1. Right-click Remi, open Settings and select the [model connection tab](docs/screenshots/remi-providers.png). The interface is in Chinese.
2. Enter your provider’s API key or sign in with ChatGPT through the [Codex CLI](https://developers.openai.com/codex/cli/).
3. [Choose a model](docs/screenshots/remi-model-picker.png), add it to your list and set it as the default.

In Settings, you can [change Remi’s appearance](docs/screenshots/remi-settings.png), edit her personality and review or correct what she remembers.

### Privacy

Remi stores chats and memories on your Mac. A remote provider receives recent messages, relevant memories and Remi’s persona. Proactive chat can also send requests in the background. You can turn it off in Settings.

Remi saves API keys in a local plaintext file that only your user account can read.

---

[Architecture](ARCHITECTURE.md) · [Animation guide](docs/character-animation-spec.md) · [Changelog](CHANGELOG.md)
