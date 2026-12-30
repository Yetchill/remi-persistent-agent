# Remi 本地运行指南

Remi 0.4.0 使用 Python 3.12 运行 Agent，桌面和命令行共享同一段对话。应用标识为 `dev.remi.python-agent`，新用户从空库开始，已有 Python 单表库会自动升级。

## 代码目录

| 目录                             | 职责                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------- |
| [remi/](remi/)                   | 唯一的 Agent 实现。对话、工具、记忆、模型请求、调度和 SQLite 存储均在 Python 中运行             |
| [frontend/](frontend/)           | React 界面。`api/` 封装桌面调用，`windows/` 连接窗口事件，`chat/`、`pet/`、`settings/` 展示结果 |
| [src-tauri/src/](src-tauri/src/) | Rust 程序入口、窗口管理、角色资源包、macOS 适配和 Python 进程通信                               |
| [tests/](tests/)                 | Python 测试和模拟服务。前端测试放在相应组件旁，Rust 测试放在原生模块内                          |
| [evaluation/](evaluation/)       | 使用当前 Python 运行时回放合成样本                                                              |
| [scripts/](scripts/)             | 角色资源检查与桌面验收                                                                          |

## 运行

在 macOS 的仓库根目录执行以下命令。开发桌面还需要 Node.js、Rust 和 Xcode 命令行工具。

```sh
uv sync --locked --python 3.12
npm ci
npm run tauri -- dev
```

右键打开设置，进入「模型连接」，添加服务商、填写密钥或登录 Codex，选择默认模型。配置真实服务后，聊天和主动检查可能产生费用。首次使用前可以先在设置里关闭主动聊天。

命令行可以单独使用。激活环境后可直接运行 `remi`，也可以使用 `uv run remi`。

```sh
source .venv/bin/activate
remi chat
remi history
remi status
```

交互模式用 `/exit` 或 Ctrl-D 退出。单次发送使用 `remi chat "我今天有哪些待办？"`。涉及个人信息时建议在交互模式中输入，以免留在 shell 历史里。

没有桌面时，可以用 `remi configure --url https://example.org/v1 --model MODEL_ID` 添加并选择一个 OpenAI 兼容模型。请替换示例地址和模型 ID。密钥在终端隐藏输入。远程接口要求 HTTPS，本机回环地址可使用 HTTP。

## 从一条消息读起

1. [桌面适配器](frontend/api/agent.ts) 和 [CLI](remi/cli.py) 都发出 `chat` 请求。桌面由 [Rust 桥接](src-tauri/src/bridge.rs) 转发，同时保留原生窗口、位置、拖动、气泡和外观包。角色播放由 [React](frontend/windows/PetWindow.tsx) 和 [PosePlayer](frontend/pet/playback.ts) 处理。
2. [服务](remi/server.py) 持有一个 [Runtime](remi/agent/runtime.py)。用户消息、主动回合、清空对话、切换模型和替换档案共用 FIFO 锁。收到第二条消息时，第一轮完成后才记录第二条。等待模型的过程中，窗口状态和勿扰设置仍可更新。
3. [上下文](remi/agent/context.py) 每轮组装一次 SOUL、模型、角色状态、最近 12 条消息、相关记忆和工具清单。当前输入已写入历史。系统消息单列本地时间、时区和按序号对应的发送时间，聊天正文保留原角色。最近 128 条追踪中，最多附上与当前历史相关的 8 条成功回执，仅含工具名、时间和任务状态等字段。过去创建成功与现在是否仍然待办要分别判断。
4. [模型循环](remi/agent/loop.py) 最多请求五次。[解析器](remi/agent/actions.py) 校验整批动作，支持 JSON、完整 XML 和 DSML。格式纠正占用同一预算。只接受完整的协议消息。说明文字、代码围栏、嵌套示例以及工具和回复混在同一步的内容都不会执行。工具结果以完整 JSON 回填，超过 12000 个 UTF-8 字节会缩短文本、减少列表项并注明截断。连续重复的调用会被阻止。成功执行的工具写入立即提交，后续模型失败也保留写入。
5. [工具清单](remi/prompts/tools.json) 同时供模型和设置界面使用。[注册表](remi/tools/registry.py) 在执行时再次核对权限，25 个工具中有 12 个允许主动回合调用。最终动作批次在一个 SQLite 事务内执行。桌面拿到已提交的回复和动画指令。
6. [记忆策略](remi/memory/policy.py) 解析偏好属性与主体，同句改口可继承主语，跨句、指代不明或涉及多人时保留原记录。[写入和管理](remi/memory/manager.py) 处理来源、更新、取代、归档及操作记录。声明为用户原话时采用本轮输入。模型通过 `memory.update` 提交的更正还须匹配有效记录的 ID、属性和主体。纯提问、转述和未确认的推断不能替换已知事实。只有设置页的手工编辑会写入 `memory-inspector` 来源。无法识别的更正可以在设置页手动编辑。[检索](remi/memory/retrieval.py) 只选择有效记忆，姓名问题要求确认过的来源。这些规则覆盖有限的中英文表达。

## 进程、数据与提醒

设置窗口首次打开时才创建。关闭前会等自动保存完成，再释放窗口。还有未保存的模型或性格草稿、正在编辑的记忆等内容时，只隐藏窗口，重新打开可接着编辑。聊天气泡常驻，以便接收提醒。

- 默认目录为 `~/Library/Application Support/RemiAgent`。测试可设置 `REMI_HOME` 为新的绝对路径，权限须为 0700。目录要短，以满足 macOS 的 Unix socket 路径长度限制。
- `desktop.lock` 保护桌面实例，`agent.lock` 保护服务实例。两个客户端都能拉起服务。每条连接传输换行分隔的 JSON。连接建立前可以重试，发送后断线不重放聊天。一次模型回合上限 150 秒，排队在内的普通服务请求上限 170 秒。超时后先检查历史和任务状态。
- 桌面每秒报告窗口状态。[调度器](remi/scheduler.py) 决定到期提醒与主动检查。提醒优先，需气泡监听器已就绪。数据库原子领取 30 秒租约，显示后按令牌确认，窗口忙则释放。确认途中服务断开时，桌面只重试确认。若桌面也在显示和确认之间崩溃，过期租约仍可能导致补发。
- [主动检查](remi/agent/heartbeat.py) 考虑睡眠、勿扰、安静时段、近期交互、冷却和小时限额。准备发言时通过原连接向 Rust 再询问气泡可见性，再检查策略和等待中的用户消息。无窗口时可以对话、创建提醒，气泡和主动检查随桌面恢复。
- 退出桌面后，服务空闲约 90 秒自动退出。手动管理使用 `remi start`、`remi status` 和 `remi stop`。桌面仍运行时会重新连接并按需重启服务。改完 Python 代码请重启服务，应用包内的代码要重新构建。

## 数据文件与升级

[表结构](remi/schema.sql) 定义同一业务库 `agent.sqlite3` 中的 11 张表。[存储适配器](remi/storage.py) 把 SQL 列映射回原来的 Python 字典和桌面字段。业务库平时使用 SQLite WAL。

| 数据                                                | 查询方式                                                                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `messages`、`proactive_messages`                    | 用插入顺序恢复历史，用事件 ID 关联回执，保留最近 100 条主动发言                                                |
| `memories`、`memory_relations`、`memory_operations` | 按状态和类别检索，用外键关联修订和操作。操作详情及关联 ID 列表使用 JSON                                        |
| `tasks`、`notes`                                    | 待办和提醒共用任务表，按到期时间索引待提醒项，领取和确认都带状态条件                                           |
| `traces`、`requests`、`request_bodies`              | 事件、耗时、模型和结果可直接查询。可变详情使用 JSON。保留最近 2000 条追踪和 200 条请求，移除请求会级联删除正文 |
| `settings`                                          | 以 JSON 保留界面设置、人格、角色状态、外观和模型目录                                                           |

普通记忆相关性仍逐条计算，只对有效候选读取评分所需字段，最多保留 8 个命中。关系摘要按类别索引查询可信来源，沿用从新到旧的顺序和 2000 字符上限。日志默认关闭请求正文，主动开启后会保存提示、记忆和回复。不要分享业务库及其 WAL。

API 密钥独立保存在 `credentials/agent.sqlite3`。目录权限为 0700，文件为 0600。文件是明文，当前账户的其他程序也可能读取。服务通过 SQLite ATTACH 访问该私有库，读取时核对服务商和接口。只复制业务库无法恢复密钥。Codex 登录仍由本机 CLI 管理。导出档案不包含密钥、日志、聊天或任务。

首次用新版服务打开 `0f5804d` 的 Python 单表库时，[升级代码](remi/storage.py) 在同一事务中按顺序搬移数据和凭证。升级期间使用回滚日志，校验记录数量和外键后才移除 `records` 并设置 `user_version=1`。遇到未知集合、损坏引用或不支持的版本会停止，保留旧库供排查。升级后请使用同一版本的桌面和 CLI，旧服务需先退出。此流程不迁移 v0.3.4 的 Rust 数据库。

## 离线验证

```sh
uv run python -m unittest discover -s tests
uv run python -m evaluation.offline
npm test
cargo test --offline --locked --manifest-path src-tauri/Cargo.toml
```

[Python 回放](evaluation/offline.py) 每题创建独立内存库，复用正式循环，核对 16 组 G 样本的操作、内容、来源与取代关系。历史对照实验的版本和操作方式见[评测说明](evaluation/README.md)。脚本输出能检验机制，无法衡量真实模型选择工具或回答问题的准确率。时间通过 `Database(clock=...)` 注入。

本地调试包可用下列命令构建和冒烟验证。脚本会在新目录中启动工作区的调试窗口，验证断线重连、提醒确认和主动气泡渲染后退出。

```sh
npm run tauri -- build --debug --bundles app --no-sign --ci
uv run python scripts/smoke_desktop.py --bundle --legacy
```

产物位于 `src-tauri/target/debug/bundle/macos/Remi.app`。包里含 Python 源文件与提示词，解释器使用本机 Python 3.12。开发时优先使用仓库虚拟环境，应用包可使用 `~/.local/bin/python3.12` 或 Homebrew 的 Python 3.12，也可显式设置 `REMI_PYTHON` 为解释器绝对路径。该调试包未经签名或公证。
