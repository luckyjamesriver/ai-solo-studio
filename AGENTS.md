# AGENTS.md — AI Solo Studio 工程执行与治理指南

> 本文件适用于所有参与 **AI Solo Studio**（`luckyjamesriver/ai-solo-studio`）的 AI 客户端与代理（Antigravity、Codex、Claude Code、Gemini 等）。
> 2026-12-20 经维护者（Owner）授权升级：整合项目既有 [7 字段交付规范](docs/standards/AGENT_REPORTING_STANDARD.md)、安全红线、唯一主仓目录铁律与根因工程纪律。合入 `rebuild` 后作为全局常驻执行权威生效；不变更既有已批准 ADR 与产品安全底线。

## 1. 文件用途、语言与适用范围

中文为本项目的正式执行与汇报语言；代码标识符、配置键、命令、Git 分支/SHA 及标准工程术语（如 ADR、PR、CI、E2E、CAS、WAL、IPC、Diff、Worktree）保留原文。

每次开始、恢复或切换角色前，必须先核对当前 `origin/rebuild` 的本文件、[当前工程基线](docs/CURRENT_BASELINE.md) 与适用 ADR，并确认仓库身份、任务 ID、授权边界、Node 运行时版本及工作区状态。无法确认关键事实时如实标明 `NOT_VERIFIED` 或限制条件，仅暂停依赖该事实的动作，不擅自假设，也不丢弃他人改动。

每个执行会话只绑定唯一独立主仓 `/Volumes/AISS-Dev/ai-solo-studio`。项目记忆、图谱索引、证据目录与写入权限按项目严格隔离，禁止跨项目混用状态或把其他项目的规则带入本仓。

## 2. 项目目标与产品边界

交付小而可信、可控、随时可撤销的面向独立创作者的桌面端 AI 软件开发与验收工作台（Electron + React 19 + Vite + 纯 Node 核心引擎）：**你决定做什么，AI 负责实现，工作台负责证明结果、控制风险、随时可撤销。**

- **核心闭环**：`提出需求 → 讨论（首席规划 + 独立复核）→ 施工计划确认 → 隔离 Git worktree 施工 → 证据先行验收 → 安全保存 / 撤销`。
- **产品铁律**：
  1. **AI 自述不是证据**：任务状态只来自真实信号（进程退出码、宿主结构化构建/测试证据、用户确认）。
  2. **不假装原则**：没有测试就标「未检查」，不支持的能力不伪装，未验证事项标 `NOT_VERIFIED`。
  3. **默认安全与有边界恢复**：隔离施工、默认最小权限、不可撤销副作用执行前明示。
- **当前战略优先级（2026-12-20 Owner 拍板）**：
  1. **先完成全套工程治理（G0 → G1 → G2 → G3）**，清零主线高危底座缺陷、硬化门禁并对齐文档；
  2. 治理验收通过后，以**新手建站模式**（`docs/novice-website-mode`，N0–N7）作为第一产品交付目标；
  3. 自主反馈闭环后续分期（A2–A6）及多 AI 自动编排在获得真实源码与测试证据前**不预注册、不承诺、不在文档或界面中描述为已存在能力**。

<a id="authority"></a>

## 3. 权威体系与事实来源

按以下从高到低的优先级解决规则冲突；低层级文档不得推翻高层级权威：

1. **Owner 最新明确授权与专项 HOLD**：覆盖明示范围，规范性批准仍由 Owner 作出。
2. **已批准的正式 ADR 与冻结规格**：
   - [ADR 0005 数据存储](docs/adr/0005-data-storage.md)、[ADR 0006 代码分层](docs/adr/0006-code-layering.md)、[ADR 0007 测试分层](docs/adr/0007-test-layers.md)、[ADR 0008 依赖治理](docs/adr/0008-dependencies.md)、[ADR 0010 多执行体与订阅策略](docs/adr/0010-multi-executor-and-opt-in-subscriptions.md)；
   - [需求规格索引](docs/REQUIREMENTS_REPORT.md)（v1.4 + v1.5 及其勘误表）、[UI v2.1 冻结规范](docs/ui/UI_v2.1.md)。
3. **本文件（`AGENTS.md`）与项目级通用规范**：[代理交付回复标准](docs/standards/AGENT_REPORTING_STANDARD.md)、[交接协议](docs/PROTOCOL.md)。
4. **当前工程基线与代码地图**：[CURRENT_BASELINE](docs/CURRENT_BASELINE.md)、[CODE_MAP](docs/engineering/CODE_MAP.md)（必须 100% 映射 `origin/rebuild` 真实代码与测试）。
5. **历史背景与阶段记录**：`docs/PROJECT_CONTEXT.md`、`docs/ARCHITECTURE.md`、`docs/plans/`、`docs/reports/` 仅作历史演进参考，与上述权威冲突时以上述权威为准。

**三类 SHA 严格解耦**（禁止自引用循环）：① **产品代码合入 SHA**（静态代码准绳）、② **动态主干 HEAD**（含文档与治理推进）、③ **本地索引构建 SHA**（CRG 构建时点）各自独立登记，互不替代。

## 4. 核心工程原则与命名规范

- **文档先行**：已批准的需求、ADR 与接口合同决定实现，禁止从代码倒推重定义需求。
- **单一事实来源**：引用权威文档而不复制定义；新增文件前先查现有模块、目录与文档，避免另造平行体系。
- **证据先于断言**：严格区分事实、需求、观察、假设、提议与未知；禁止编造验证结果、测试数量、CI 链接、指标或仓库状态。
- **只增不减的安全基线**：`tests/security.test.ts` 的既有断言原则上只允许收紧，不得静默删除或放宽；任何必要的精确化修订须经授权并在报告中逐条列明原断言与新断言 verbatim diff。
- **面向用户的诚实文案**：渲染层严禁泄露内部实现术语（如 `sandbox`、`danger-full-access`、`default_permissions`、`seatbelt` 等），一切状态如实表达。

## 5. 当前开发阶段与特别授权

- **当前阶段**：工程治理与新手建站模式持续加固阶段（活跃主干 `origin/rebuild`，开发运行时锁定 **Node 26 LTS**，见 `.nvmrc` 与 `package.json` `engines >=26.0.0 <27`）。
- **CONTROL 授权**：Owner 于 2026-12-20 正式授权 **Gemini 担任本项目 `CONTROL`（技术与任务总负责）**，直接负责技术路线裁决、治理与开发任务拆解派发、候选验收、复核仲裁与两轮熔断判定。
- **现阶段任务协作分工**（按任务指令生效）：**Antigravity** 承担主开发编码与本地验收；**Codex** 承担独立复核并直接整改发现的缺陷。
- **Owner 保留的不可委托人工节点**：
  1. 合并到 `main` 分支与对外正式发布；
  2. 产品定位、核心交互范式或重大架构/数据语义变更（如新手建站模式 5 项前置架构裁决）；
  3. 涉及第三方服务商条款或账号合规风险的新接入（如 Sign in with ChatGPT 正式 OAuth、新的消费级订阅接入）；
  4. 跨大版本依赖升级或放宽任何安全基线断言；
  5. 接触真实账号凭证或消耗外部付费额度的实测授权。

<a id="roles"></a>

## 6. AI 任务角色与协作机制

- 角色按 CONTROL 派发的任务合同生效，严禁越权代行他人职责。
- **主开发（Antigravity）**：在核实源码与调用链后实施根因修复/功能开发，补齐测试与反向探针，实跑全量验证并将详细报告落盘至 `.review/<TASK_ID>/`。
- **独立复核与整改（Codex）**：独立对照源码、git diff、ADR 与运行结果做对抗性审查；对确认缺陷直接在本分支/隔离工作树完成根因整改并复验，不迁就主开发结论。
- **默认串行主线，仅并行真正独立任务**：并行前须明确共同基线、可写文件边界与各自隔离 worktree，严禁两个代理同时修改同一工作树。
- **两轮熔断机制**：若**同一模块或同一反复出现的症状**经连续两轮整改仍未清零（按实际 `git log` 计数，防止换个标签继续打补丁），立即暂停机械修补，升级至 CONTROL / Owner 对比「局部修复 vs 机制简化/替换」后再行推进。

<a id="execution"></a>

## 7. 执行授权与停止条件

**先核实，后行动；授权范围内自主闭环。**

- **范围内可自主执行**：源码核查、问题复现、根因定位、范围内编码与重构、单元测试/反向探针/冒烟与 E2E 编写与运行、在指定特性分支做清晰提交、输出落盘报告。
- **必须暂停受影响动作并提请 CONTROL / Owner 裁决的情形**：
  1. 需求或权威文档存在实质冲突且无法机械判定；
  2. 需要修改既有安全红线、扩大权限边界、或变更核心数据/状态机语义；
  3. 需要跨出授权范围修改无关模块、升级跨大版本依赖、或执行不可逆数据清理；
  4. 发现凭据暴露风险或工具链权限缺口；
  5. 对同一技术故障进行三次实质不同的排查尝试仍失败。
- 暂停时必须提供：具体决策点、已核实的源码/命令证据、2–3 个备选方案及其影响、明确推荐意见；不阻塞的独立工作继续推进。

## 8. 开工检查、代码复用及影响分析

开工前必须执行以下检查并记入报告：
1. 核对当前目录、分支、`HEAD` SHA、`git status` 与 `git worktree list`，确认处于授权的独立分支或 `.worktrees/<TASK_ID>`；
2. 核对运行时：`node -v` 满足 `.nvmrc`（Node 26 LTS），Electron 二进制可用（`node node_modules/electron/cli.js --version`）；
3. 核对影响范围：先检索现有模块、调用方、IPC 契约、状态机与测试，确认可复用或根因修复的路径后再决定新增文件；
4. 仅修改授权文件及必要一致性文件；删除、重命名或迁移任何文件前必须先核实全部引用与恢复手段。

## 9. 软件实现、数据完整性与安全隔离红线

所有代码改动必须严格遵守以下不可动摇的技术边界：

1. **Electron 安全外壳**：
   - 主窗口强制 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webviewTag: false`；
   - `src/preload/index.cts` 白名单 API 严禁接收任何路径类参数（`path`/`dir`/`folder`/`file`/`cwd`/`url`），一切目录/文件选择仅由主进程系统对话框发起；
   - 渲染层（`src/renderer/`）对 `src/core/` **只允许 `import type`**，禁止运行时导入；禁止出现 `apiKey` 明文字段、原始命令或内部安全术语。
2. **受控持久化边界（ADR 0005 / ADR 0006）**：
   - 主进程 `RecordStore`（`src/core/persistence/`）是 `.studio/` 与 `userData` 状态的唯一写入者（本地 APFS 校验 + `proper-lockfile` 租约 + `write-file-atomic` + JSONL 事件日志 + `runId`/`attemptId`/`expectedRevision` CAS）；
   - 除 `src/core/persistence/`（以及测试用 `fake.ts` 写任务副本）外，任何业务模块严禁直接调用 `fs.writeFile*` / `mkdir*` / `rm*` / `rename*` 落盘状态。
3. **受控 Git 与隔离施工边界**：
   - `src/` 下除 `src/core/git/git.ts` 外严禁直接调用 `git`；统一禁用项目 hooks/fsmonitor/gpgsign 并检测外部 merge/filter/diff 驱动；
   - 所有子进程一律 `spawn(cmd, args, { shell: false })`，严禁经由 shell 拼接命令；
   - 运行期状态查询不得写索引（避免与执行体争抢 `.git/index.lock`）。
4. **沙箱检查与多执行体边界（ADR 0010）**：
   - 项目 `build` / `test` 自动检查必须经由受限沙箱（Codex `command/exec` 或独立 macOS Seatbelt 运行器）执行，**严禁回退到无沙箱宿主直跑**；无可用沙箱时诚实降级为 `unavailable`；
   - 本机订阅 CLI（Claude Code / Antigravity / Cursor）默认关闭，须逐服务商完成 `riskAck === true` 持久化确认方可启用，启动子进程前须剥离宿主 API Key 环境变量；
   - 路径与命令守卫必须考虑 macOS 大小写不敏感 APFS（阻断 `.GIT` 等变体绕过）及管道/重定向命令注入。
5. **可信宿主证据链（AISS-A1）**：
   - 验收与保存裁决统一走 `src/core/evidence/*` 唯一入口；失败与身份失效为硬阻断，`confirmUnchecked` 绝不可绕过真实失败、冲突、项目锁或验收失效。
6. **依赖与供应链红线（ADR 0008）**：
   - 依赖使用精确版本号（无 `^`/`~`），新引入或升级须满足发布满 14 天并完成许可证与安全核查；严禁运行 `npm audit fix --force`。

<a id="efficiency"></a>

## 10. 执行效率档位与根因修复

| 档位 | 适用范围 | 执行与验证要求 |
| --- | --- | --- |
| **SIMPLE** | 纯文档同步、文案/样式微调、单文件低风险小改 | 针对性验证 + `typecheck` + 相关单测，简明交付。 |
| **NORMAL** | 常规功能开发、普通 Bug 修复、UI 与单测补齐 | 根因排查 + 针对性及全量常规单测 + `build`/`smoke` + 按需 Codex 复核。 |
| **CRITICAL** | 主进程安全/IPC、持久化/Git/沙箱、证据链/保存门禁、多执行体适配器、跨平台底层、工作区清场迁移 | 强制先溯源后改码 + 反向回归探针 + 全量单测/冒烟/E2E + 强制 Codex 独立复核与直接整改 + 双平台 CI 绿灯。 |

**反打补丁纪律**：
- 任何非平凡缺陷必须先复现、溯源真实调用链与产生机制，再动手改码；临时止血措施须显式标注 `TEMPORARY` 且不得作为结单依据。
- **每次代码提交与独立复核必须明确回答两个架构问题**：
  1. 本次改动是**修复了缺陷产生机制**，还是仅仅在下游压制了症状？
  2. 系统整体规则是**变得更简单、更一致**，还是又增加了一个特例？

<a id="verification"></a>

## 11. 测试、业务验收与证据（ADR 0007）

遵循四层验证阶梯，实跑并记录真实命令、退出码与用例统计：
1. **类型与静态基线**：`npm run typecheck`
2. **核心与安全单测**：`npm test`（必含 `tests/security.test.ts`、`tests/design-tokens.test.ts` 及针对本次改动的正向单测 + 反向回归探针）
3. **构建与无头冒烟**：`npm run build && npm run smoke`（验证 `window.studio` 白名单与零 Node 泄露）
4. **端到端与真机验证**：`npm run test:e2e`（需真实图形环境；无图形环境或未执行时如实标注 `NOT_VERIFIED`，不得写 PASS）；涉及真实执行体/真实登录态时区分模拟与真实，未测即标 `NOT_VERIFIED`。

**严禁把 PR CI 等同于主干 CI**：合入后须确认主干 `origin/rebuild` 对应提交的 CI 结果。环境或测试失败须先查根因，严禁靠盲目重跑掩盖缺陷。

<a id="git-pr"></a>

## 12. Git、PR、CI 与合并规范

- **活跃主干**：`rebuild`（`origin/rebuild`）；`main` 为受保护发布分支。
- **分支规范**：新任务必须基于最新 `origin/rebuild` 切出清晰命名的独立分支（如 `feat/<topic>`、`fix/<topic>`、`docs/<topic>`、`chore/<topic>`），严禁直接在 `rebuild` 或 `main` 上裸改并提交。
- **精确提交**：每项逻辑改动清晰提交，精确暂存授权文件；严禁将 `.review/`、`.worktrees/`、`.code-review-graph/`、`.claude/` 或临时构建日志提交进 Git。
- **推送与合并门禁**：
  - 未经 CONTROL 明确指示，**禁止 `git push` 至远端**，禁止自行合并回 `rebuild`；
  - 合并至 `main` 必须经 Owner 明确批准；
  - 严禁强推共享分支（`--force`）、改写共享历史、绕过双平台 GitHub Actions CI（Ubuntu + macOS）。

<a id="recording"></a>

## 13. 任务报告与决策落盘规范

- **过程执行与审计报告**：统一写入 `/Volumes/AISS-Dev/ai-solo-studio/.review/<TASK_ID>/`（例如 `antigravity_report.md`、`codex_review.md`），受 `.gitignore` 保护，**严禁 `git add`**。
- **正式归档报告与评审记录**：仅在任务明确要求入库时写入 `docs/reports/` 或 `docs/reviews/`，并同步更新 `docs/CURRENT_BASELINE.md`。
- **架构与产品重大决策**：必须形成正式 ADR 落盘 `docs/adr/`，不得仅停留在聊天记录中。

<a id="resources"></a>

## 14. 唯一主仓与目录使用铁律（严禁随意建目录）

为彻底杜绝工作区散落与宿主 `.git` 错乱，所有执行体必须无条件遵守以下 5 条目录铁律：

1. **唯一独立主仓**：项目唯一合法主仓为 **`/Volumes/AISS-Dev/ai-solo-studio`**（本地 APFS 专用卷，独立 `.git` 目录）。历史一次性归档包仅存于 `/Volumes/AISS-Dev/archive/`（只读留底）。
2. **严禁在主仓外新建任何项目目录**：任何执行体（Antigravity / Codex / 其他 Agent）**绝对禁止**在 `/Users/jamesho/`、`/Volumes/AISS-Dev/` 或主仓父目录下创建任何平铺兄弟目录、临时副本、备份目录或外部 worktree（如 `../ai-solo-studio-*`、`../AI-CoWork-*`）。
3. **任务 Worktree 唯一合法位置**：需要多任务或复核隔离时，worktree **只能**创建在主仓内部 **`.worktrees/<TASK_ID>`**（由 `.gitignore` 忽略），且任务合入或结单后**必须当场执行 `git worktree remove <path>`（严禁 `--force` 或 `rm -rf`）与 `git worktree prune` 清理干净**，严禁遗留废弃 worktree。
4. **禁止跨 Worktree 软链 `node_modules`**：严禁通过 `ln -s` 在 worktree 间软链 `node_modules`（会破坏 `git status --porcelain` 并在清理时引发连带风险）。
5. **禁止破坏性 Git 维护命令**：严禁未经授权执行 `git gc --prune=now`、`git reset --hard` 覆盖未提交改动或删除 `refs/studio/rounds/*` 历史轮次引用。

<a id="graphify"></a>

## 15. 代码图谱与索引维护

- **Code Review Graph（`.code-review-graph/`，不入库）**：仅作辅助导航工具。按 [INDEX_PILOT_EVALUATION](docs/engineering/INDEX_PILOT_EVALUATION.md) 规则，仅当 `source_equivalence: true` 时可用于符号/引用辅助检索；涉及精确 HEAD 的评审、验收或发布判定时，若 `exact_head_match: false`，立即降级为 Git / Ripgrep 原生源码检索，严禁以过期图谱代替源码核实。
- **Graphify**：当前语义索引状态为 `NOT_VERIFIED`（未配置 LLM，0 语义边），严禁将纯 AST 抽取冒充语义索引，亦不得跨项目调用其他仓库的图谱 MCP。

<a id="reporting"></a>

## 16. 强制 7 字段交付回复规范与状态枚举

无论何种任务，在任务完成、阶段验收、独立复核交接或受阻汇报时，**面向用户 / CONTROL 的终端简报必须严格采用以下 7 字段固定格式**（详细过程与全量日志一律落盘 `.review/<TASK_ID>/` 或指定报告文件，严禁在对话中粘贴长篇流水账）：

```markdown
**任务：** `TASK_ID` ｜ **状态：** `STATUS`
**结果：** 一句话说明真正完成了什么。
**交付：** 分支 / PR 编号、最终 HEAD、主要成果路径。
**验证：** typecheck / 单测 / smoke / E2E / CI 的真实结果（未测写 NOT_VERIFIED）。
**风险：** 无，或最多两项尚未解决的问题。
**下一步：** 唯一明确的下一动作，注明是否需要 CONTROL 或 Owner 介入。
**详细证据：** 项目内报告的相对路径。
```

- **长度上限**：原则上不超过 8 行、300 个汉字（不计标识符、SHA、URL 与路径）。
- **状态枚举**：严格仅限 `COMPLETE`、`READY_FOR_REVIEW`、`PARTIAL`、`BLOCKED` 四种；PR 待审/待合入不得标 `COMPLETE`。
- **例外条款**：发生安全事故/凭证泄露风险，或用户/CONTROL 明确指令要求在对话中展开详述时，可突破精简限制。
- **完整细则**：以唯一权威规范 [`docs/standards/AGENT_REPORTING_STANDARD.md`](docs/standards/AGENT_REPORTING_STANDARD.md) 为准。

## 17. 安全红线、凭证保护与禁止行为

- **零跨工具凭证接触**：严禁读取、解析、复制、移动或复用其他工具的登录凭证（`~/.codex/auth.json`、`~/.claude/`、`~/.gemini/`、`macOS Keychain`、浏览器 Cookie 等）。
- **加密存储与防泄露**：本应用保存的 API Key 仅能经主进程 `Electron safeStorage` 加密落盘；`safeStorage` 不可用（含 Linux `basic_text`）一律拒存；明文绝不经 IPC 回传、绝不写入日志、报告或诊断输出。
- **进程信息脱敏**：禁止在报告、日志或证据中输出完整进程命令行或环境变量转储（禁止 `ps -ef`、`pgrep -fl`、`ps eww`、`env`）；优先使用 `ps -o pid,ppid,lstart,comm` 或 `pgrep -x <name>`，必要参数先脱敏再记录。
- **绝对禁止的危险参数与行为**：
  - 严禁在源码、脚本或命令中使用 `--dangerously-skip-permissions`、`--yolo`、`--trust`、`bypassPermissions`、`acceptWithExecpolicyAmendment`；
  - 严禁在主窗口开启 `webviewTag: true` 或程序化驱动消费级 AI 网页（`chatgpt.com` / `claude.ai`）；
  - 严禁伪造测试通过、跳过安全基线、私自强推或越权修改用户全局配置。
- **凭证意外暴露处置**：一旦发现任何真实密钥/Token 暴露，立即停止任务、切勿在报告/日志中复述明文，并第一时间上报 Owner。

## 18. 专项权威文档索引

| 类别 | 文档路径 | 用途 |
| --- | --- | --- |
| 工程基线 | [`docs/CURRENT_BASELINE.md`](docs/CURRENT_BASELINE.md) | 主线已合并能力、三类 SHA、已接受风险与未实现边界 |
| 代码地图 | [`docs/engineering/CODE_MAP.md`](docs/engineering/CODE_MAP.md) | 核心模块结构、入口与测试映射 |
| 汇报规范 | [`docs/standards/AGENT_REPORTING_STANDARD.md`](docs/standards/AGENT_REPORTING_STANDARD.md) | 7 字段汇报格式与状态枚举唯一权威 |
| 需求规格 | [`docs/REQUIREMENTS_REPORT.md`](docs/REQUIREMENTS_REPORT.md) | 现行需求索引（v1.4 + v1.5 + 勘误表） |
| 冻结界面 | [`docs/ui/UI_v2.1.md`](docs/ui/UI_v2.1.md) | UI v2.1 导航、状态机、保存与视觉规范 |
| 交接协议 | [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | 任务导出、报告导入与绑定核验协议 |
| 核心 ADR | [`docs/adr/`](docs/adr/) | 0005 存储、0006 分层、0007 测试、0008 依赖、0010 多执行体 |
| 索引规范 | [`docs/engineering/INDEX_PILOT_EVALUATION.md`](docs/engineering/INDEX_PILOT_EVALUATION.md) | Code Review Graph 有效性判定与降级策略 |
