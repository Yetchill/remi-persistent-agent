<h1 align="center">Remi</h1>

<p align="center">
  住在 Mac 桌面上的小伙伴，换了模型也记得你。
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/screenshots/remi-actions.gif">动作预览</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/screenshots/remi-walk.gif" width="640" alt="樱花树下，Remi 沿着湖边散步">
</p>

## 让 Remi 陪你读会儿书

点一下 Remi，说 **「陪我读书」**，她就会捧起一本书。再试试 **「25 分钟后提醒我起来走走」**。即使开了勿扰模式，到点也会弹出提醒。

合上书前，可以让她把页码记在便签里。跟她说声 **「晚安」**，她就睡了。再点一下就能叫醒她。

## 快速开始

在 Mac 上安装 Node.js、稳定版 Rust 和 Xcode 命令行工具，然后在项目根目录运行以下命令。

```bash
npm ci
npm run tauri -- dev
```

1. 右键点击 Remi，打开「设置」里的[模型连接](docs/screenshots/remi-providers.png)。
2. 选择服务商并填入密钥，或安装 [Codex 命令行工具](https://developers.openai.com/codex/cli/)，用 ChatGPT 账号登录。
3. [勾选模型](docs/screenshots/remi-model-picker.png)，点击「添加到可用列表」，再点「设为默认」。

在设置里，你还可以[给 Remi 换个形象](docs/screenshots/remi-settings.png)，调整她说话的口吻，或查看和更正她记住的事。

### 隐私

对话和记忆保存在你的 Mac 上。使用远程模型时，服务商会收到近期对话、相关记忆和 Remi 的性格设定。主动聊天也可能在后台调用模型，可在「互动偏好」中关闭。

密钥以明文保存在本机的独立文件中，仅当前用户可读写。

---

[对话流程](src/agent/README.md) · [项目架构](ARCHITECTURE.md) · [更新记录](CHANGELOG.md)
