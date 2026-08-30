# Phase 2：动画、情境状态与轻量运行时升级报告

日期：2026-08-30（Asia/Shanghai）

## 1. 基线与范围控制

本轮继续以当前本地工作区为唯一事实来源。开始时工作区已包含上一轮及用户自己的大量未提交修改，因此没有 reset、checkout、清理无关文件或覆盖现有数据库/配置。

基线结果：

- TypeScript typecheck：通过。
- Vitest：14 个文件、87 项通过。
- Rust：60 项通过。
- 角色包：16 张高分辨率 PNG；idle 3、walk 6、talk 3、think 3、sleep 1。
- 旧运行时：直接引用并一次性尝试 decode 全部 1024 × 1536 PNG，理论 RGBA 解码约 96 MiB。

## 2. 本轮完成内容

- 以单一 canonical 重建 idle、talk、think、sleep 四个高频基础系列。
- 保留 Phase 1 的自然 6 帧 walk，不退化为静态平移。
- 新增 curious、wave、stretch、happy、reading、doze 六个原地/情境状态。
- 新增聊天意图到姿态的确定性映射、scene/emote 保持时间、cooldown 和 idle behavior scheduler。
- 建立 `masters/` 高分辨率母版和 `runtime/1x|2x` 透明 WebP 运行时资源分层。
- 将全量预解码改为当前状态族预解码，并保留最后有效帧避免切换白闪。
- 新增 head crop、canonical overlay、face-relative 指标和完整背景/alpha QA。
- reminder、heartbeat、DND、quiet hours、cooldown、数据库和 Provider 配置保持兼容。

## 3. Canonical 与角色身份

唯一 canonical：`src/assets/pets/remi_hanfu/masters/idle_1.png`。

固定身份包括：圆润小尖下巴脸型、头身比、蓝色渐变大眼与眼距、鼻口锚点、蓝黑双马尾和呆毛、两侧深蓝花饰/白花/珍珠流苏、白蓝汉服结构与刺绣、深蓝线稿和柔和赛璐璐式阴影。

允许变化：嘴型、眼睑/视线、手臂、轻微歪头、呼吸、袖口/流苏/发尾跟随，以及状态所需同帧物件。禁止变化：脸宽、头部尺度、五官比例、服装款式、发饰数量、摄像机或无关 props。

完整规范：`docs/character-animation-spec.md`。

## 4. 状态与帧数

| 状态    | 帧数 | 用途                                  |
| ------- | ---: | ------------------------------------- |
| idle    |    5 | 呼吸、眨眼、细小发尾/袖子变化         |
| walk    |    6 | 左右脚 contact/down/passing 步态      |
| talk    |    5 | 同一 talk base 上的嘴型、眨眼和小手势 |
| think   |    4 | 托腮、视线、眼睑和轻微头部变化        |
| sleep   |    4 | 闭眼慢呼吸，不再是单帧                |
| curious |    4 | 看向两侧、歪头、回正                  |
| wave    |    5 | 抬手、挥手、收回                      |
| stretch |    5 | 准备、抬臂/保持、回正                 |
| happy   |    4 | 克制的小开心/弹动动作                 |
| reading |    4 | 同帧深蓝书本、阅读/眨眼/微翻页        |
| doze    |    3 | 垂头、困倦眼神、闭眼呼吸              |

共 49 张 master。43 张为本轮通过 built-in `image_gen` 新生成，walk 6 张为上一轮已通过的步态母版。

未实现 `sit_and_read` 和 `sleep_bed`：二者属于可选低优先级场景。本轮优先保证基础身份、reading/doze 体验和运行时内存管线，不让椅子/床场景拖低角色尺度一致性。

## 5. 图片生成方式与 prompt 约束

使用 `imagegen` skill 的默认 built-in `image_gen` 路径；没有使用 CLI、外部 Image API 或 `OPENAI_API_KEY`。每帧是独立调用，state base 先生成，微动作再从该 base 编辑。

Prompt 集合统一锁定：canonical 脸型、眼距/蓝瞳结构、头身比、双马尾体积、呆毛、花饰和流苏、汉服结构/配色/刺绣、正面/轻微三分之四正交镜头、1024 × 1536 画布、bottom-center 和安全边距。统一禁止 checker、场景背景、文字、投影、光晕、运动线、模糊、裁切、服装变化、额外 props 和 detached effects。

基础 state base 中 talk/think/sleep 首次获得真实 RGBA；idle 重试后获得 RGBA。14 张基础派生帧反复出现 RGB checker，因此改用“只替换背景为 `#00FF00`、人物像素完全不变”的 background-only edit，再确定性去色。第二批从 base 开始统一使用绿幕，避免双倍生成。一张 happy 首版因肩旁出现脱离白色气团被拒绝并替换。

## 6. Master 归一化与 props 规则

- 母版统一为 1024 × 1536 RGBA。
- Canonical 可见目标高度 1473 px，中心约 x=512，脚底 baseline y=1489。
- 基础站姿可统一缩放后 bottom-center。
- curious/wave/stretch/happy/reading/doze 使用 fixed-scale 归一化：不因抬手或书本扩大 bbox 而缩小人物，只平移完整人物/物件组。
- reading 的书本与人物同帧，白色书页默认视为前景，绿幕去色不会误删。
- 最终 `phase2-master-assets.json`：49 帧、0 error；仅保留 `walk_6` 白袜亮中性组件的已审阅 warning，它不是 matte。

## 7. Face/head QA

新增 `scripts/qa_master_identity.py`：

- 固定上半身/head crop，不按每帧 bbox 自适应缩放。
- canonical 红通道与目标 cyan 通道固定注册 overlay。
- 暖肤色 face component，排除近中性白袖/书页。
- face width 为硬错误；head height、眼距/face width、眼睛在 face 内相对高度、发饰相对 face 中心为候选 warning。
- legacy walk、闭眼、托腮、抬臂等容易误导自动 landmark 的状态必须结合 head crop/overlay 目视复核。

最终结果：`phase2-master-identity.json` 为 `ok=true`、0 error；43 条候选 warning 均在固定 head crop/overlay 中由闭眼、歪头、托腮、抬臂或 legacy walk 解释，没有可见身份断裂。

权威 QA：

- `reports/phase2-full-contact-sheet.png`
- `reports/phase2-full-zoom-qa.png`
- `reports/phase2-full-head-crops.png`
- `reports/phase2-full-canonical-overlay.png`
- `reports/phase2-master-assets.json`
- `reports/phase2-master-identity.json`

早期使用绝对坐标、会误报姿势平移的 basic identity 中间产物已删除，避免与最终结果混淆。

## 8. Intent-to-pose 与状态调度

新增 `src/pet/poseDirector.ts`，使用可注入 clock/random 的纯逻辑：

- `你好 / 早安 / hello` → `wave`
- `陪我读书 / 一起学习 / 写作业` → `reading`
- `休息一下 / 歇一会` → `stretch`
- `困了 / sleepy` → `doze`
- `晚安 / good night` → `sleep`
- `谢谢 / 开心` → `happy`
- `加油 / encourage me` → supportive `happy`

优先级：`sleep > reading/doze > talk > think > explicit emote > walk > idle micro > idle`。

场景时长：reading 45 秒、doze 30 秒；wave/happy 4 秒、stretch 5 秒、curious 6 秒；同类 emote cooldown 20 秒。慢 Provider 回复不会耗光 emote 可见时间：显式 emote 在交互结束后重新获得完整 dwell，随后恢复未过期的 reading/doze 或 idle。普通消息可唤醒 sleep；晚安回复后持久进入 sleep。

Idle scheduler 每 45–120 秒低频选择：curious 62%、stretch 20%、happy 13%、wave 5%。sleep、scene、talk、think、emote、walk、drag 时均禁止触发；这些状态也暂停自动 wander。原有 wander generation、取消坐标同步、短中程位移和 walk 步频逻辑保留。

## 9. Master → runtime 资源管线

`scripts/build_runtime_assets.py` 从 manifest 的 `masters/*.png` 可复现导出：

- 1x：256 × 384 透明 lossless WebP。
- 2x：512 × 768 透明 lossless WebP。
- 运行时 manifest：master/runtime hash、尺寸、压缩字节、RGBA decode 估算、state/loop mapping。
- `--check` 检测 stale/missing runtime 输出；普通构建会清除不再引用的旧 WebP。

最终 49 master → 98 WebP；所有文件存在性、字节数和 SHA-256 与 runtime manifest 一致。

内存/体积估算：

| 层            |     压缩字节 |          全量 RGBA 解码估算 |
| ------------- | -----------: | --------------------------: |
| 49 master PNG | 44,319,233 B | 308,281,344 B（约 294 MiB） |
| runtime 1x    |  3,280,884 B | 19,267,584 B（约 18.4 MiB） |
| runtime 2x    | 10,437,652 B | 77,070,336 B（约 73.5 MiB） |

实际不会全量 decode runtime：只预解码当前 state family，最大 2x 家族是 walk，约 9 MiB；常见 2x state 为约 4.5–7.5 MiB。`StateFramePreloader` 只保留两个 state family 的 URL/readiness 元数据和 in-flight Promise，不保留 `Image` 强引用，允许浏览器自然回收。目标族 decode 完成前继续显示最后有效帧，避免白闪。DPR <1.5 使用 1x，否则使用 2x。

Production build 只输出 WebP，没有打包 1024 × 1536 master PNG。

详细报告：`reports/phase2-runtime-assets.json`。

## 10. 兼容性

- Reminder 独立 Rust scheduler、UI-ready lease、overdue 和取消路径未改。
- Heartbeat 的 DND、quiet hours、recent interaction、cooldown、hourly cap、NOOP 和 visible-bubble 双 gate 保持有效。
- PetState/数据库 schema、旧用户数据、profile 和 Provider 配置未变。
- 导入的传统 PNG Pet Pack 继续可用；缺 state、缺 runtime 文件或 decode 错误回退到 idle。
- Built-in master 路径由 Rust Pet Pack manifest 正常保留，运行时 UI 只读取 WebP runtime manifest。

## 11. 测试、构建和实际运行

- Vitest：17 个文件、115 项通过。
- Rust：60 项通过。
- TypeScript typecheck：通过。
- Python runtime pipeline unittest：1 项通过。
- Runtime pipeline build + `--check`：98 帧通过。
- Master structural/background validator：0 error、1 条已审阅白袜 warning。
- Master identity QA：0 error，候选 warning 已视觉审阅。
- Production Vite build：183 modules；只输出 WebP。
- Prettier、`cargo fmt --check`、`git diff --check`、Python compile：通过。
- 最终 Tauri dev：Vite 70 ms；Rust dev build 2.91 s；`target/debug/remi` 启动后观察 10 秒无 scheduler、WebView、资源或运行时错误，Ctrl-C 正常退出。
- 启动空闲状态的 Remi 进程 RSS 快照约 104,464 KiB；该数字包含应用/WebView 基础开销，不能直接等同于图片 decode，但显著低于“仅 masters 全量 RGBA”约 294 MiB 的理论下界。

为了不修改真实用户会话、调用外部 Provider 或制造持久 reminder，本轮没有在 smoke 中发送自然语言；典型话术、慢回复、scene 恢复、idle/wander 互斥均由纯逻辑和集成测试覆盖。

## 12. 实际观察与剩余工作

观察结果：

- idle/talk/think/sleep 的固定 head crop 中脸宽、头高和眼距不再出现明显跳变。
- sleep 已成为 4 帧慢呼吸，而非静态单图。
- walk 继续保持交替步态；停止、talk、think、scene、emote 和 drag 的互斥没有退化。
- wave/stretch/happy/curious 在同一人物尺度上可读；reading 书本比例自然，doze 语义清楚。
- 黑/洋红/alpha QA 未见 checker、内部 matte、明显 fringe、裁切或空帧。

后续建议：

1. 若需要更强学习陪伴场景，再生成通过同一 face-anchor 门禁的 `sit_and_read`。
2. 为晚安场景增加 `sleep_bed`，但需独立 scene canvas/prop QA。
3. 为导入的第三方 Pet Pack 增加可选 runtime WebP 转换，而不只优化 built-in pack。
4. 监听跨显示器 DPR 变化，在窗口移动到不同缩放屏幕时切换 runtime density。
5. 加入真实但隔离的 Tauri UI/E2E harness，自动验证 intent→pose 可见时长和气泡/姿态同步。

## Commit 状态

本轮没有创建 commit。工作区开始时已经包含大量与上一轮和用户其他工作重叠的未提交修改；不提交可避免把无关变更错误归入本轮。
