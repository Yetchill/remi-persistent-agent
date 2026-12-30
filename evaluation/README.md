# Agent Evaluation

> 本分支日常核心用 `uv run python -m evaluation.offline` 离线回放。下文的 Node 命令保留 755db10 的 TypeScript 和 Rust 对照实现。

[结果摘要](../docs/remi-evaluation.md) · [评分约定](protocol.md) · [验收明细](../docs/agent-evaluation/README.md)

从仓库根目录执行。使用项目已有的 Node.js、npm、Rust 和 SQLite 依赖。实验不启动桌面应用。输出仅写入被 Git 忽略的 `.private/agent-evaluation/`。`--variant` 是记录标签，实际被测代码由当前工作区和提交决定。

## 离线重放

首次使用请按[项目构建说明](../README.zh-CN.md)准备依赖。测试适配器用 `cargo test --offline --locked` 启动。全新机器需先在有网络时运行 `cargo fetch --locked --manifest-path src-tauri/Cargo.toml`。已有依赖时可直接运行。

```bash
npm run eval:agent
npm run eval:agent -- --suite all
npm run eval:agent -- --suite pairs
npm run eval:agent -- --suite held
npm run eval:agent -- --suite negations
npm run eval:agent -- --suite fresh
npm run eval:agent -- --suite M4a
npm test -- src/agent src/skills evaluation/measure.test.mjs
cargo test --offline --locked --manifest-path src-tauri/Cargo.toml
```

| `--suite`                        | 输入                                                             |
| -------------------------------- | ---------------------------------------------------------------- |
| `quick`（默认） / `rest` / `all` | 首批 7、其余 12、完整 19 项                                      |
| `M4a` 等编号                     | 单题重放，自动构建合成前置                                       |
| `owners` / `remaining`           | 同一快照的两条主体问题 / 其余 17 题                              |
| `channels`                       | 重启补发 T4 和勿扰 H2                                            |
| `pairs` / `held`                 | 固定写入，开发和留出各 4 对，每对含更新 `u` 和共存 `k`           |
| `seeded`                         | 人工给定 I1 约定后复测四分支，不能替代首次结果                   |
| `wire`                           | 私有的 31 条历史标注回复，依赖本机 `wire.json`，只解析，绝不执行 |
| `pilot`                          | 预检，最多发一次实际请求，不进入正式评分                         |

追加的 `negations` 是改口补测，`fresh` 是单独冻结的新留出集。两组均为 4 对固定写入。

**如何读结果。** 终端的 Vitest 通过只表示成功完成回放。看每行的 `pass / fail / unclear / blocked / not_run` 和分母。`unclear` 可能需要读语义，不能自动算通过。回放前重新建库，每次运行使用新目录。各清空分支会重建运行时并重新打开临时库，验证消息为空、初态与快照相同。普通对话和心跳走生产调用路径，气泡可见性和提醒 UI 就绪由测试注入。时钟只在测试线程和测试进程中推进。

- `config.json` 保存提交、差异指纹、输入、预期、时间、模型和工具清单。
- `setup-*.json` 保存前置操作和原始 ID。`M4a.json` 等文件保存恢复后的状态、送入模型的记忆 ID、动作、工具读写、消息和终态。`rows.jsonl` 是自动初判。
- 运行时出现故障会记录阻塞并退出，已写出的样本保留。排查后用 `--attempt 2` 记为另一次尝试。自然语言同义表达、拒绝与邀请、历史值与现值都需要复核。侧重状态的例子先核对原 ID 和变化方向。
- `checks.csv` 含人工判定，按题统计时选定层次、版本、`suite=main` 和 `attempt=1`。共享的 setup 轨迹可能出现在多题中。计算用量时按事件 ID、步数或回执去重，直接使用 [runs.csv](../docs/agent-evaluation/runs.csv) 也可以。

### 从同一台机器重放 A 和最终版

下列旧提交只在保留实验分支历史的本地仓库中可用。公开版本可直接使用上面的离线套件。

以下命令只运行脚本回放，不会在当前目录切换分支。`56f991b` 是带测试工具的 A，产品逻辑对应 `eb77865`。将它换成 `de78709`、`b0b23e8` 可以检查 B、C。旧版仅支持当时已有的套件。只在当前分支上换标签不会切回旧算法。

```bash
npm run eval:agent -- --suite pairs --variant final
tmp=$(mktemp -d)
git worktree add --detach "$tmp/original" 56f991b
(cd "$tmp/original" && npm ci --offline --no-audit --no-fund && npm run eval:agent -- --suite pairs --variant A)
```

重放的证据保存在临时工作区。需要保留时先将其 `.private/agent-evaluation` 复制到自己的记录目录，再用 `git worktree remove "$tmp/original"` 清理该临时工作区。

## 真实模型与费用

**以下命令会产生 API 费用。** 仅在确认账号与预算后运行。先执行一次 `pilot`，检查用量与账本。有 `DEEPSEEK_API_KEY` 环境变量时可省略 `--from-remi`。不要把密钥写进脚本或命令参数。`--from-remi` 只在 macOS 只读核对当前连接是否为官方端点和 `deepseek-flash`，再在进程内取对应凭证。只使用仓库内的初始性格与合成输入，不读取日常对话和记忆。

```bash
npm run eval:agent -- --provider deepseek --from-remi --budget 20 --suite pilot
npm run eval:agent -- --provider deepseek --from-remi --budget 20 --suite quick --variant trial
npm run eval:agent -- --provider deepseek --from-remi --budget 20 --suite rest --variant trial
```

本次首次 7 项用了 23 次请求，余下 12 项用了 47 次。完整一轮有 39 个独立事件，H2 的勿扰检查不会调用模型。每个其他事件最多 5 次模型请求。实际请求数由模型的工具选择和纠错决定。

`--budget` 是人民币累计上限，最多 20 元。当前工作区 `.private/agent-evaluation/cost.jsonl` 按请求 ID 记账，先按 1,048,576 输入和 8,192 输出 tokens 的高峰未命中价预留约 2.16 元，收到用量后按实际 token 数保守计入。中断或无用量时保留预留额。余额不足以覆盖下一次预留时停止。账本按本机目录累积，勿跨不同账本并行消费同一笔预算。重新联网前核对[官方单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)，费率变化时更新对应适配器。没有真实调用时 token 数应为空。

## 文件职责

- [cases.mjs](cases.mjs) 定义题目、时间、分支和离线动作。[protocol.md](protocol.md) 固定预期。
- [evaluate.mjs](evaluate.mjs) 运行真实桌面 Agent，负责输入、恢复快照与记录证据。[store.mjs](store.mjs) 通过标准输入输出连接[仅供测试的 Rust 适配器](../src-tauri/src/reminder/evaluation.rs)。不监听网络端口。
- [measure.mjs](measure.mjs) 核对状态和调用记录。[measure.test.mjs](measure.test.mjs) 约束评分边界。[wire.mjs](wire.mjs) 只重放静态文本。没有私有样本也可运行 `npm test -- src/agent/tests/protocol.test.ts`，使用仓库内的合成正反例验证格式和权限。
- 增加模型时，在 [providers/](providers/) 新建独立适配器，向 [index.mjs](providers/index.mjs) 注册。适配器负责验证端点、凭证、用量和预算。`complete(request)` 只向模型传递当前可见消息，返回正文、模型 ID、用量和回执。新模型沿用相同题目与判定，禁止静默降级到其他账号。
