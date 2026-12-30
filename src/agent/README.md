# Remi 的 Agent

> 本目录保留 755db10 的 TypeScript 对照实现和测试。日常入口见 [Python 运行指南](../../ARCHITECTURE.md) 和 [桌面适配器](../windows/agent.ts)。

[项目首页](../../README.zh-CN.md) · [整体架构 / Architecture](../../ARCHITECTURE.md) · [运行测试](#运行测试)

从 [runtime.ts](runtime.ts) 的 `AgentRuntime.runTurn` 开始。它负责读取上下文、让模型选择动作并执行最终动作。改对话逻辑通常只需阅读本目录。窗口、SQLite 和网络请求通过 `RuntimeDependencies` 接入。

## 一条消息怎样变成回复

以「我是谁？」为例，假设用户之前明确告诉过 Remi「我叫小林」。

1. **接收消息**。[PetWindow.tsx](../windows/PetWindow.tsx) 把输入交给 `handleUserMessage`。消息进入串行队列后才写入近期对话。即使连续发送两句，第一轮也不会提前读到第二句。
2. **准备上下文**。[desktop.ts](desktop.ts) 的 `loadContextSources` 并行读取角色性格、状态、长期记忆、关系摘要和模型选择。姓名检索会优先检查明确告知或手动更正的姓名记录。[context.ts](context.ts) 的 `buildContext` 组合系统指令和最近至多 12 条消息，当前问题只作为用户消息出现。
3. **请求模型**。[modelLoop.ts](modelLoop.ts) 的 `runModelLoop` 在每轮开始时构造一次基础消息。若已有足够信息，模型可以直接给出 `speak`。需要再查时，模型可以请求 `memory.search`。
4. **处理工具**。[actions.ts](actions.ts) 校验整份响应。[registry.ts](../skills/registry.ts) 核对工具是否启用、调用方是否有权限，随后才调用工具。结果只作为本轮的观察结果交回模型。若同一步还附带了回答，先搁置回答，等下一步根据实际结果重新生成。
5. **执行回复**。[execute.ts](execute.ts) 处理最终动作。`speak` 把「你叫小林。」写入近期对话并通知气泡。若没有可靠姓名，聊天提示词要求模型说明不确定，并询问如何称呼用户。

一次对话最多请求模型 5 次。工具调用、格式纠正和诊断重试共用这 5 次。模型给出的动作不包含桌面坐标。

## 按职责找代码

| 要改的行为               | 入口                                                                | 关键分工                                                                                                         |
| ------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 排队、恢复历史、清空对话 | [runtime.ts](runtime.ts)                                            | `enqueue` 串行化对话与主动聊天。`hydrate` 只加载一次近期记录，`runTurn` 组织单轮执行                             |
| 桌面服务                 | [desktop.ts](desktop.ts)                                            | `createDesktopRuntime` 绑定本机命令与窗口回调。单元测试可替换这些依赖                                            |
| 事件与诊断               | [events.ts](events.ts)                                              | `createEvent` 标识一次事件，`createTurnTrace` 用同一个事件 ID 关联模型步骤、工具与动作                           |
| 提示词                   | [context.ts](context.ts) · [prompts/](prompts/)                     | 组合本轮数据与固定规则。工具列表来自已启用且当前调用方有权使用的工具                                             |
| 模型与工具循环           | [modelLoop.ts](modelLoop.ts)                                        | `parseStep` 处理格式错误，`runSkill` 记录耗时和结果。连续相同调用只执行第一次                                    |
| 响应格式                 | [actions.ts](actions.ts) · [protocol.ts](protocol.ts)               | `parseAgentResponse` 解析 JSON 和自然语言。`readSkillMarkup` 兼容单个完整的 XML 工具请求，仍须通过动作和权限校验 |
| 最终动作                 | [execute.ts](execute.ts)                                            | `executeAction` 处理发言、记忆和状态。类型 `FinalAction` 排除了工具请求                                          |
| 主动聊天                 | [heartbeat.ts](heartbeat.ts) · [heartbeatTurn.ts](heartbeatTurn.ts) | 前者只计算安静时段、冷却、配额与相似度。后者在请求前和发言前分别检查实时条件，限制最后只能执行一个安全动作       |
| 测试                     | [tests/](tests/)                                                    | [fixtures.ts](tests/fixtures.ts) 提供内存中的运行环境和预设模型回复。各测试文件与对应模块同名                    |

### 修改性格和内置规则

- **调整个人使用时的口吻**。打开「设置 → 互动偏好 → 性格与说话方式」，编辑 `SOUL.md` 后点「保存性格」。下一轮会重新读取内容。「高级设置 → 角色档案」可备份或导入这份文件。
- **调整新安装的默认性格**。改 [src/soul/SOUL.md](../soul/SOUL.md)。[soul.rs](../../src-tauri/src/soul.rs) 只在本机文件不存在时写入初始内容。
- **修改内置规则**。通用格式在 [actions.txt](prompts/actions.txt)，用户对话在 [chat.txt](prompts/chat.txt)，主动聊天在 [heartbeat.txt](prompts/heartbeat.txt)。这些文件随应用构建。调整动作格式时同步检查解析、权限、执行和测试。

### 工具、记忆与本机服务

| 目录                                           | 主要文件与职责                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [src/skills](../skills/)                       | [builtins.ts](../skills/builtins.ts) 定义工具、参数和执行函数。[registry.ts](../skills/registry.ts) 在列出和执行时检查权限。主动聊天仅允许 `SAFE_READ`                                                                                                                                                                                                                     |
| [src/memory](../memory/)                       | [working.ts](../memory/working.ts) 保存和恢复近期消息。[grounding.ts](../memory/grounding.ts) 让 `remember` 和 `memory.save` 共用同一条来源规则，标为用户明确陈述的内容必须取自当前用户原话。[retrieval.ts](../memory/retrieval.ts) 读取相关记忆，[manager.ts](../memory/manager.ts) 负责写入和管理                                                                        |
| [Rust 记忆模块](../../src-tauri/src/memory/)   | [policy.rs](../../src-tauri/src/memory/policy.rs) 识别事实类别、有效期和来源可信度。[write.rs](../../src-tauri/src/memory/write.rs) 决定新增、忽略、补充或替换。[retrieve.rs](../../src-tauri/src/memory/retrieve.rs) 排序并选择有效记忆。[inspect.rs](../../src-tauri/src/memory/inspect.rs) 处理查看和手动编辑                                                           |
| [Rust 模型模块](../../src-tauri/src/provider/) | [mod.rs](../../src-tauri/src/provider/mod.rs) 管理可用模型和当前选择，[completion.rs](../../src-tauri/src/provider/completion.rs) 处理推理和请求记录。[model_list.rs](../../src-tauri/src/provider/model_list.rs) 拉取可选目录，[credential.rs](../../src-tauri/src/provider/credential.rs) 管理 API Key，[codex.rs](../../src-tauri/src/provider/codex.rs) 连接本机 Codex |
| [Rust 数据库](../../src-tauri/src/database/)   | [schema.sql](../../src-tauri/src/database/schema.sql) 定义新库，[schema.rs](../../src-tauri/src/database/schema.rs) 升级旧库。`history.rs`、`memory.rs`、`items.rs`、`profile.rs`、`providers.rs` 分别处理历史记录、记忆、任务与笔记、角色与偏好、模型配置                                                                                                                 |

主动聊天由 [heartbeat.rs](../../src-tauri/src/heartbeat.rs) 唤起。已创建的一次性提醒由 [reminder.rs](../../src-tauri/src/reminder.rs) 独立计时和投递。点击、拖动、待机和提醒到期都不需要模型请求。

## 运行测试

[Agent Evaluation](../../evaluation/README.md) 提供 19 个合成场景、成对写入与可选的限额模型复测。首次结果与失败案例见[实验摘要](../../docs/remi-evaluation.md)。

从仓库根目录运行。以下测试使用预设回复和临时数据库，无需 API Key。

```bash
npm test -- src/agent src/skills
cargo test --manifest-path src-tauri/Cargo.toml memory::
```

排查工具指令出现在气泡里的问题时，先看 [protocol.test.ts](tests/protocol.test.ts)。该测试覆盖格式兼容、拒绝残缺请求、限制写入、历史记录过滤和最终可见回复。排查记忆丢失时，先看 [Rust 记忆测试](../../src-tauri/src/memory/tests.rs)，再核对 [context.test.ts](tests/context.test.ts) 里的上下文组装。
