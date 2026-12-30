<h1 align="center">Remi</h1>

<p align="center">
  住在 Mac 桌面上的小伙伴，换了模型也记得你。
</p>

<p align="center">
  <a href="#她可以做什么">功能介绍</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#隐私与数据">隐私与数据</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/screenshots/remi-walk.gif" width="640" alt="樱花树下，Remi 沿着湖边散步">
</p>

## 她可以做什么

Remi 是一个本地优先的 macOS 桌面 AI 陪伴助手。她的记忆、便签、提醒和性格都保存在你的 Mac 上，不绑定在某一个模型平台里。

- **跨模型持久化记忆**：在本地记住关于你的信息、偏好和共同经历。随时切换不同服务商或模型，记忆不会丢失；也可以在设置里随时查看、修改或删除。
- **桌面陪伴与 11 种动作**：常驻桌面，可以自由散步或停在原处，内置挥手、读书、睡觉等 11 种角色动作，支持自定义名字、大小、不透明度和角色包。
- **提醒、待办与便签**：用自然语言让她定提醒、记待办或存便签。提醒由本机后台调度，即使开启勿扰模式也会按时弹出。
- **灵活接入模型**：支持 OpenAI、DeepSeek、通义千问、Kimi 及任意 OpenAI 兼容接口，也支持通过 [Codex 命令行工具](https://developers.openai.com/codex/cli/) 使用 ChatGPT 账号登录。
- **可定制性格与互动节奏**：可自由编辑她的性格和说话方式，按需开启或关闭主动聊天，并设置聊天频率、勿扰模式和安静时段。

### 界面预览

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/remi-settings.png" alt="桌面形象与动作设置">
      <br><sub>桌面形象、大小、不透明度与角色包</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/remi-providers.png" alt="模型连接设置">
      <br><sub>内置服务商、Codex 登录与自定义接口</sub>
    </td>
  </tr>
</table>

<details>
  <summary>更多预览：聊天气泡与 11 种动作</summary>
  <br>
  <p align="center">
    <img src="docs/screenshots/remi-chat.png" width="360" alt="Remi 聊天气泡">
  </p>
  <p align="center">
    <img src="docs/screenshots/remi-actions.gif" width="640" alt="Remi 全部 11 种动作预览">
  </p>
</details>

## 快速开始

### 1. 本地运行

在 Mac 上安装 **Python 3.12**、**uv**、**Node.js**、**稳定版 Rust** 和 **Xcode 命令行工具**，然后在项目根目录运行以下命令。

```bash
uv sync --locked --python 3.12
npm ci
npm run tauri -- dev
```

### 2. 连接模型

1. 右键点击桌面上的 Remi，打开 **设置 → 模型连接**。
2. 选择服务商（OpenAI、DeepSeek、通义千问、Kimi 或自定义 OpenAI 兼容接口）并填入 API Key；或者选择 **Codex**，通过 [Codex 命令行工具](https://developers.openai.com/codex/cli/) 使用 ChatGPT 账号登录。
3. 在[模型目录](docs/screenshots/remi-model-picker.png)中勾选需要的模型（或手动输入模型 ID），点击 **添加到可用列表**，再将其 **设为默认**。

### 3. 日常使用

在项目根目录运行 `uv run remi chat`，就能在终端继续桌面上的对话。

- **点击 Remi**：打开聊天气泡开始对话（如果她睡着了，点一下就能叫醒）。
- **拖动 Remi**：将她移动到桌面任意位置。
- **右键 Remi**：打开设置，调整形象、编辑性格、配置主动聊天与安静时段，或管理她的长期记忆。

可以试着直接对她说：
- **「25 分钟后提醒我起来走走」** —— 创建本地定时提醒。
- **「帮我记一条便签：今天看到第 42 页」** —— 保存可检索的便签。
- **「陪我读书」** / **「晚安」** —— 切换对应的桌面陪伴动作或进入睡眠状态。

## 隐私与数据

对话、便签、提醒和记忆都保存在你的 Mac 本地。使用远程模型时，服务商会收到近期对话、检索到的相关记忆以及 Remi 的性格设定。开启主动聊天时也会在后台发起请求，你可以在 **设置 → 互动偏好** 中随时关闭或设置安静时段。

API 密钥以明文保存在本机的独立文件中，仅当前用户可读写。

---

[运行与架构](ARCHITECTURE.md) · [智能体源码](remi/agent/) · [更新记录](CHANGELOG.md)
