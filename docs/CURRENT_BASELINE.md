# AI Solo Studio — 当前工程基线 (CURRENT_BASELINE)

**更新时间：** 2026-12-24
**权威基线分支：** `rebuild` (`origin/rebuild`)
**历史底座治理代码基线 (Governance Product Baseline SHA)：** `24d67ec28db20464fa5318c5e0aab1f3ee8d7f51`（Tree SHA `c878d30b428d6a7f651fb52e76c4d535649a07e7`，PR #12 Merged）
**当前 N1–N4 MVP 产品代码合入基线 (N1–N4 MVP Product Baseline SHA)：** `14dddee6b97c3cdd94be9560fda8c9c17668dbc6`（Tree SHA `ff0a84268865b824501c62eb7b958b680be4d3f6`，PR #24 Merged；主干 push CI Run [`51410803934`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/51410803934) 双平台 4/4 `success`）
**工程状态声明：** `AISS_GOV_G0_TO_G3_GOVERNANCE_COMPLETE` ｜ `NOVICE_WEBSITE_MODE_N1_TO_N4_COMPLETE`
**IPC 表面基线：** `window.studio` 精确收敛为 **98 键**（`src/preload/index.cts` 97 项 `invoke` 方法 + `onSaveProgress`；`src/main/index.ts` `guarded` `projectId` 校验处理器 **67 处**，全部零路径/零 URL 参数）。
**运行时与类型基线：** 开发与 CI 运行时锁定 **Node 26 LTS**（`.nvmrc` = `26`，`engines.node` = `">=26.0.0 <27"`）；`@types/node` 锁定 **`24.19.4`**（精确对齐 Electron `45.0.0` 内置 Node `v24.22.0`，防止编译期误用 Electron 运行时不具备的 Node 26 专属 API）。
**基线解耦与治理原则：** 严格区分三类 SHA，禁止自引用循环（`AGENTS.md` §3）：
1. **产品代码合入 SHA**：历史治理底座准绳为 `24d67ec28db20464fa5318c5e0aab1f3ee8d7f51`（PR #12，Tree SHA `c878d30b428d6a7f651fb52e76c4d535649a07e7`）；现行 **N1–N4 MVP 产品代码合入基线**锁定为 `14dddee6b97c3cdd94be9560fda8c9c17668dbc6`（PR #24，Tree SHA `ff0a84268865b824501c62eb7b958b680be4d3f6`，静态代码唯一准绳）；
2. **动态主干 HEAD**：基线同步、代码地图与纯文档封板提交会正常推进，不以动态 HEAD 替代产品代码合入 SHA，严禁自引用当前提交 SHA；
3. **本地索引构建 SHA**：CRG 图数据库构建时点（见 §四），与以上两者分离登记。

---

## 一、 当前工程的三层状态严格划分（按真实 Git 与 PR 状态核查）

| 层次划分 | 覆盖范围与分支路径 | 当前真实状态与事实边界 |
|---|---|---|
| **第一层：主线已合并 (Mainline Merged)** | 分支：`origin/rebuild`<br>历史治理基线：`24d67ec`（Tree `c878d30`，PR #12）<br>N1–N4 MVP 产品代码基线：`14dddee`（Tree `ff0a842`，PR #24） | • **M0 / M1 / M2 / M3-BASE** 基础架构稳固。<br>• **PR #1–#6 (Merged)**：CI 最小恢复、ADR 0005 语义修复、P0-2 ChatGPT 安全伴侣视界（`9aecd45`，后已由 PR #18 收敛取代）、7 字段交付标准、代码地图与 CRG 索引规范。<br>• **PR #7 / #8 / #9 (Merged)**：AISS-A1 可信证据链 R1–R4 与合入前门禁收尾（`1c65aed`）及 A1 基线文档闭环（`ce04628`、`9e460ae`）。<br>• **G0–G3 工程治理闭环（PR #10–#14 Merged）**：唯一 APFS 主仓收敛（G0）、生命周期与执行体守卫硬化（G1A `1a1fd35` / G1B `5144c66`）、CI 与 Seatbelt 永久红线闭环（G2A `24d67ec`）、G2B 文档与 CRG 同步（`6f96677`）、Node 26 LTS 升级收口（G3 `e49f7e5`）。<br>• **N0–N4 新手建站模式首期 MVP 全量入干（PR #15–#24 全部 Squash Merged）**：<br>  - PR #15 (`6d059d9`)：N0 5 项 Owner 架构裁决锁定与退出确认；<br>  - PR #16 (`2bd661e`) / PR #17 (`9f6a30c`)：N1A/N1B 三类运行环境体检、本地预算保护与新手引导；<br>  - PR #18 (`ee28853`)：物理移除 ChatGPT 伴侣视界与旧独立 Claude Key 入口，统一 AI 通道池；<br>  - PR #19 (`24d3e4f`) / PR #20 (`198424f`)：N2A/N2B 六步需求向导、开源模板画廊、方案冻结与入口模式切换；<br>  - PR #21 (`04815d1`) / PR #22 (`8b40c10`)：N3A/N3B 三级 Demo、本地零逃逸预览、点选批注、前后对比回滚与双轨验收；<br>  - PR #23 (`f954b02`) / PR #24 (`14dddee`)：N4A/N4B 受控发布核心流水线、ZIP 导出、DNS 真实探测、Cloudflare Pages 适配器与发布工作台界面。<br>• **主干 CI 实证**：`14dddee` push CI Run [`51410803934`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/51410803934) 双平台 **4/4 `success`**（总耗时 13m14s）。 |
| **第二层：独立 PR 待审 (Open PRs Pending Review)** | 无待审产品特性 PR | • `N1–N4` 全部特性 PR（#15–#24）均已 Squash 合入 `origin/rebuild`；当前无未合入产品代码特性 PR（仅推进纯文档封板同步）。 |
| **第三层：本地工作区状态 (Local Workspace)** | 唯一合法主仓：`/Volumes/AISS-Dev/ai-solo-studio`<br>隔离任务工作树：`.worktrees/<TASK_ID>`（结单即删） | • 主仓干净跟踪 `origin/rebuild`，不再存在已在 G0 归档删除的旧工作区目录。<br>• 历史一次性归档包仅存于 `/Volumes/AISS-Dev/archive/`（只读留底，严禁引用为主线源码）。<br>• 严禁在主仓外新建兄弟目录或副本；执行过程报告落盘至 `.review/<TASK_ID>/`（被 `.gitignore` 忽略）。 |

---

## 二、 已交付能力登记

### 2.1 P0-2 ChatGPT 安全交互（PR #3 历史记录 — 已由 PR #18 架构收敛取代）

- **历史合入身份**：PR #3，主干 MERGE_SHA `9aecd45d94f0574930f833d83633cf9ac76ae744`，PR HEAD `f2900a8583625dd96fa76e65bdc96e65ec77e774`（历史详细证据：`docs/reports/2026-11-24-chatgpt-interaction-final-delta.md`）。
- **现行替代状态（PR #18 Merged，`ee2885328755a785eb83d189d78e04036b108acc`）**：经 `AISS-AI-CHANNEL-UNIFY` 架构收敛，ChatGPT 独立伴侣窗口及相关模块（`src/main/chatgpt-companion.ts`、`src/renderer/ChatGPTView.tsx`、`src/renderer/planParser.ts`、`src/renderer/chatgptFeedback.ts`、`src/renderer/webBridge.ts`、`src/core/app/claude-key.ts` 及对应旧测试文件）与 4 个 `chatgpt:*` IPC、3 个旧独立 Claude Key IPC 已从主线物理移除，全面收敛至**统一 AI 通道池**（API 协议层 + 受控本机订阅 CLI 适配器）。

### 2.2 AISS-A1 可信证据链（PR #7–#9，保持有效）

- **合入身份**：PR #7，主干 MERGE_SHA `1c65aedd808b14207d8b6db6ef0d68ee3b065194`（批准 HEAD `1a454e4`；产品代码提交 `a739d02`），配套文档收尾 PR #8（`ce04628`）与 PR #9（`9e460ae`）。
- **已交付能力**：统一宿主证据模型（`src/core/evidence/*`）、唯一裁决入口（`adjudicate*`）、Vitest JSON + stdout 交叉核对可信通过语义、保存前完整试检查证据集合硬阻断门禁、范围确认与重启恢复一致性。
- **详细证据**：`docs/reviews/AISS-A1-MERGE-AND-FINAL-CLOSEOUT-001.md`。

### 2.3 工程治理阶段收口（G0 → G1A → G1B → G2A → G2B → G3，全部闭环）

| 阶段 / PR | 合并提交 SHA | 核心交付与真实验证 |
| :-- | :-- | :-- |
| **G0（主仓与治理收敛）** | —（工作区与 `AGENTS.md` 治理基线） | 收敛至唯一独立主仓 `/Volumes/AISS-Dev/ai-solo-studio`；历史旧目录归档至 `/Volumes/AISS-Dev/archive/` 只读留底；确立 `AGENTS.md` 全局治理权威与唯一目录铁律。 |
| **G1A（PR #10 Merged）** | `1a1fd350fb78a4acd209c7e5b9ee903973c662ef` | 主进程窗口状态机与防重入 `will-quit`（`src/main/lifecycle.ts`）、`RecordStore.closeAll()` 代际门控防租约泄漏、无头冒烟脚本硬化（`scripts/smoke.mjs` 白名单与零 Node 泄露）、新增 `tests/g1a-baseline-probes.test.ts`（11 项探针）。 |
| **G1B（PR #11 Merged）** | `5144c66d92c022c2545ee92eb53c024425ae1f1a` | 收敛执行体物理路径守卫（`src/core/executor/path-guard.ts`）、身份安全与 `O_EXCL` 原子防 TOCTOU 写入（`src/core/persistence/worktree-fs.ts`）、ACP 权限回复 drain 与生命周期硬化（`src/core/executor/adapters/acp.ts`）、新增 `tests/g1b-executor-probes.test.ts`（21 项探针）。 |
| **G2A（PR #12 Merged）** | `24d67ec28db20464fa5318c5e0aab1f3ee8d7f51`<br>（Tree `c878d30b428d6a7f651fb52e76c4d535649a07e7`） | 1. **CI 门禁硬化**：`.gitignore` 忽略 `.claude/`；`.github/workflows/ci.yml` 增加 `fail-fast: false` 及 `Electron headless smoke (macOS)` 门禁步骤。<br>2. **双平台测试竞态清零**：修复 `tests/stage6-save-ui.test.ts` 与 `tests/multi-project.test.ts`。<br>3. **Seatbelt 永久红线**：`src/core/executor/sandbox/seatbelt.ts` 委托 `containsDotGit` 拦截 APFS 大小写 `.GIT` 变体，`fullTrust` 仍强制附加跨工具敏感目录读写拒绝与 `.git` 写拒绝，`worktree_read_only` 禁止降级，非 `ENOENT`/`ENOTDIR` git 元数据 I/O 错 fail-closed。<br>4. **G1 登记 4 项防御闭环**：`worktree-fs.ts` 以 `O_NONBLOCK` 拦截无写端 FIFO 且 `unlink` 失败 fail-closed；`acp.ts` 正常结单与 `stop()` 后回收常驻子进程；`task-controller.ts` 新增 `withTaskOp` 对称互斥与 `applyPlan` 锁内派生；`src/main/index.ts` 拆分只读 `buildProjectStatus` 并完成打开项目代际复核防租约泄漏。<br>5. **回归与双平台 CI 实证**：新增 `tests/g2a-governance-hardening.test.ts`；PR #12 CI Run `50955977193` **4/4 `success`**、`rebuild` 主干 push CI Run `50958025413` **4/4 `success`**。 |
| **G2B（PR #13 Merged）** | `6f96677da43715f04358c8063a1b94ee24fa3260` | 同步 `CURRENT_BASELINE.md`、`CODE_MAP.md` 与代理入口文档，并在唯一主仓干净检出上重建本地 CRG 索引（纯文档，零源码改动）。 |
| **G3（PR #14 Merged）** | `e49f7e57d8bd9e5c88aeeea9bc07ed40e1d74e2b` | 宿主 **Node 26 LTS（`v26.15.1`）** 冷装 `npm ci` + Electron `45.0.0` 及 6/6 全量本地门禁全部通过；升级 `.nvmrc`、`package.json`（`engines.node: ">=26.0.0 <27"`）与 `.github/workflows/ci.yml` 至 Node 26 LTS；`@types/node` 锁定 **`24.19.4`**（对齐 Electron 45.0.0 内置 Node `v24.22.0`）；工程治理全套闭环。 |

### 2.4 Novice Website Mode N0 退出确认与架构裁决锁定（PR #15 Merged，`6d059d9`）

- **N0 退出确认**：N0 底座稳固门已由 G1–G3 全绿基线确认通过并获 Owner 批准闭环（历史产品代码基线 `24d67ec`，运行时基线 Node 26 LTS `e49f7e5`）。
- **5 项已批准架构裁决（`APPROVED_BY_OWNER_2026_12_22`）**：
  1. **首发平台**：方案 A — **macOS Apple Silicon 首发**，保留 Windows 后续路线。
  2. **MVP 边界**：方案 A — 首个业务闭环严格收敛至 **N1–N4**（纯展示型网站 + 真实留言表单），N5–N7 保留为后续阶段。
  3. **默认 AI 通道**：方案 A — 单一已验证主选接入锁定为 **DeepSeek（`deepseek-chat`，复用 `src/core/executor/api/catalog.ts` 已实测配置，国内直连低成本）**，其余 OpenAI / Anthropic / Gemini / 订阅 CLI 折叠至“高级设置”。
  4. **默认边缘托管**：方案 A — 首发默认边缘托管平台锁定为 **Cloudflare Pages**，兼具纯静态资源 ZIP 一键导出保底及中国大陆合规与备案指引。
  5. **UI 关系**：方案 A — 新手六步向导为主入口，右上角常驻可折叠“专业工作台”开关，共享同一 `src/core/app/task-controller.ts` 与 Git worktree 状态机。
- **规范文档**：`docs/requirements/DECISIONS_FOR_OWNER_REVIEW_v0.2.md`、`docs/requirements/PRD_NOVICE_WEBSITE_MODE_v0.2.md`、`docs/plans/2026-11-23-novice-website-mode-n0-n7.md`、`docs/requirements/MATRIX_REQUIREMENTS_TO_FEATURES_v0.2.md`、`docs/requirements/TECHNICAL_CHALLENGES_AND_SOLUTIONS_v0.2.md`、`docs/requirements/REVISION_CHANGELOG_R1_v0.2.md`。

### 2.5 新手建站模式首期 MVP 交付台账（N1–N4 展示型站点闭环，PR #16–#24 全部 Merged）

| 阶段 / PR | 合并 SHA | 核心能力与真实交付范围 | 架构与安全基线 |
| :-- | :-- | :-- | :-- |
| **N1A / N1B（PR #16 / #17 Merged）** | `2bd661e` / `9f6a30c` | 三类运行环境体检（`src/core/env/runtime-tiers.ts`：便携运行时 / 受控 CLI / DeepSeek 主选云端 API）、本地防穿透月度预算拦截（`src/core/app/budget-guard.ts`）与诚实账单边界声明、新手引导页与预算卡片（`NoviceSetupPage.tsx`、`BudgetGuardCard.tsx`、`externalServices.ts`）。 | 凭证仅存系统 `safeStorage` 钥匙串；本地预算如实声明仅做客户端拦截，不代表第三方账单。 |
| **AI 通道池统一（PR #18 Merged）** | `ee28853` | 物理移除 ChatGPT 独立伴侣与旧独立 Claude Key 模块，统一所有 API 服务商与本机订阅 CLI（含 `GeminiCliExecutor`、`ApiThinker`、`SubscriptionCliThinker`）至单一 AI 通道池。 | 零消费级网页驱动；订阅 CLI 逐项持久化 `riskAck === true` 门禁且剥离宿主 API Key 环境变量。 |
| **N2A / N2B（PR #19 / #20 Merged）** | `24d3e4f` / `198424f` | 6 步互动式需求向导（`requirements-schema.ts`、`requirements-store.ts`，`.studio/records/requirements/` CAS 持久化）、MIT/Apache-2.0 预审模板画廊（`template-catalog.ts`、`TemplateGallery.tsx`）、业务方案卡阻断项清零与冻结导出 `docs/requirements/spec.v1.0.{json,md}`（`BusinessPlanCard.tsx`）、右上角 `novice` / `pro` 入口模式持久化切换（`entry-mode.ts`、`NoviceWizardPage.tsx`）。 | 零平行状态机；模板严格限定 MIT/Apache-2.0 并保留原作者版权署名。 |
| **N3A / N3B（PR #21 / #22 Merged）** | `04815d1` / `8b40c10` | 受控站点脚手架与三级诚实标签（`site-scaffold.ts`、`demo-state.ts`、`demo-store.ts`：Demo 1 视觉稿 / Demo 2 交互稿 / Demo 3 发布候选稿）、`127.0.0.1:0` 零逃逸预览服务（`demo-preview-server.ts`）与受限 `iframe` 沙箱、透明覆盖层点选批注（100% 复用 `TaskController.create`）、绑定真实 Git SHA 的前后对比无损回滚与双轨阶段验收（`NoviceDemoPage.tsx`、`DemoDiffCard.tsx`、`DualTrackAcceptanceCard.tsx`）。 | `index.html` CSP 仅放行 `frame-src http://127.0.0.1:*`；硬编码密钥扫描与白话诊断零堆栈/零路径泄露。 |
| **N4A / N4B（PR #23 / #24 Merged）** | `f954b02` / `14dddee`（Tree `ff0a842`） | **N4A（PR #23）**：离线 Pre-flight 8 项核验、合规分流指引与四维回退模型（`publish-state.ts`）、纯 Node 确定性 PKZIP 导出（`static-zip.ts`）与 `writeWorktreeBinaryFile`、连接级 IP 钉死防 SSRF 的真实三态 DNS/HTTPS 探测（`dns-probe.ts`）、Cloudflare Pages 加密凭证与官方 Direct Upload/回滚（`cloudflare-pages.ts`）、`release-v*` Git Tag（`git.ts`）与同锁 `PublishStore`（`publish-store.ts`）。<br>**N4B（PR #24）**：`NovicePublishPage.tsx`、`PublishPreflightCard.tsx`、`DnsProbeCard.tsx`、`RevertTaxonomyCard.tsx`、主壳与 N3B 解锁直达路由（零新增 IPC、零协议字面量、零硬编码色值、零虚假百分比进度条）。 | 生产发布与本地保存严格正交；外网部署/探测/回滚统一强制过 `DisclosureStore.requireAccepted()` 与显式二次确认；ZIP 导出仅由主进程 `showSaveDialogSafely` 选路且物理阻断 `.studio/`/`.git/`/项目工作区。 |

**`14dddee` 产品代码基线门禁实证汇总（主干 push CI Run [`51410803934`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/51410803934)）**

- **主干 CI 4/4 `success`**（总耗时 13m14s，`2026-12-23T18:47:29Z` – `19:00:43Z`）：
  - `test (macos-latest)`：`success`（13m07s，含 `typecheck`、`npm test`、`build`、`Electron headless smoke`、`Electron end-to-end`）
  - `probes (macos-latest)`：`success`（2m14s）
  - `test (ubuntu-latest)`：`success`（1m51s）
  - `probes (ubuntu-latest)`：`success`（56s）
- **IPC 与守卫数字**：`window.studio` **98 键**（`src/preload/index.cts` 97 项 `invoke` + `onSaveProgress`）；`src/main/index.ts` `guarded` `projectId` 校验 **67 处**。
- **全量测试与探针基线**：`npm test` **63 passed | 12 skipped, 877 passed | 38 skipped**；`tests/security.test.ts` **69/69**；`tests/design-tokens.test.ts` **3/3**；反向探针 `probes`（18 文件）**45/45**；`npm run test:e2e` **59/59**。

**已接受风险（沿用既有登记 + G2A 豁免项）**

1. 检查报告目录为保守保留：同一任务副本内按检查次数增长、不设上限（随副本回收）。
2. 标准 Seatbelt 断网/端口限制沿用 R1 的 OPEN 登记；未扩大沙箱权限。
3. `full_trust` 模式下执行体与用户同权限（仅由 Seatbelt 永久红线守住跨工具敏感目录读写与 `.git` 写保护）；不构成对同权限攻击的完全隔离保证。
4. 历史轮次缺少 `acceptanceRev` 时只允许跳过该一项；版本/树/项目/副本/试合并提交仍强制核对。
5. CRG/Graphify 为本地索引，不参与 CI；Graphify 语义边未生成（见 §四）。
6. **G2A 豁免基线既有 P2**：`TaskController.addExtraDir` 在系统目录选择弹窗挂起期间，若并发将任务执行模式切换为 `full_trust`，锁内派生落盘时沿用更安全的 `standard` 权限模式，不自动放宽权限。

**未验证 / 未实现（如实登记）**

- **Windows 物理真机**：`NOT_VERIFIED`（门禁为 macOS 本地 + Ubuntu/macOS CI）。
- **Graphify 语义索引**：`NOT_VERIFIED`（仅 AST 抽取，0 条语义边；未配置 LLM）。
- **外部真网边界（N4）**：Cloudflare Pages 真实账号公网部署/回滚、真实域名外网表单收信均为 `NOT_VERIFIED`（核心与 UI 均使用离线官方协议 mock 与本地临时目录实测，未接触真实账号凭证或消耗外部付费额度）。
- **A2–A6 与 N5–N7 能力均未实现**：本文件不预注册、不承诺、不描述其存在；任何后续能力须在其实现并有真实源码/测试证据后另行登记。

---

## 三、 关键决策与架构优先级（Decision Precedence）

1. **最高优先级：Owner 最新明确授权与已批准的正式 ADR**
   - **ADR 0010**（多执行体与订阅策略）：通用 AI API Key 为官方推荐；本地订阅 CLI 默认关闭、逐服务商风险确认；严禁跨工具接触凭证、严禁回退无沙箱宿主执行测试。
   - **ADR 0005 & 0006**：文件存储为唯一持久化载体；`RecordStore`（`src/core/persistence/store.ts`）为唯一写入者（CAS + `events.jsonl` + 启动对账）；`.studio/` 不入 Git。
   - **ADR 0007 & 0008**：单测 / Electron 无头冒烟 / E2E 严格分层；新增依赖精确版本且发布满 14 天，禁止未受审原生模块。
2. **第二优先级：`AGENTS.md` 与项目级通用规范**（`docs/standards/AGENT_REPORTING_STANDARD.md`）：7 字段回执、证据落盘 `.review/<TASK_ID>/`、未验证写 `NOT_VERIFIED`。
3. **第三优先级：当前基线与代码地图**（本文件 / `docs/engineering/CODE_MAP.md`）：必须 100% 映射 `origin/rebuild` 真实存在的模块、函数签名与测试套件。
4. **历史演进参考**（`docs/plans/`、`docs/reports/`）：仅作背景；与上述 ADR/基线冲突的早期描述一律失效。

---

## 四、 本地代码索引与辅助机制有效性声明

### 4.1 Code Review Graph（`14dddee` 主仓重建与检索核验）

- **`build_sha`**：`14dddee6b97c3cdd94be9560fda8c9c17668dbc6`（= N1–N4 MVP 产品代码合入基线 SHA；本机 `code-review-graph 2.4.0` 在唯一主仓 `/Volumes/AISS-Dev/ai-solo-studio` `rebuild` 分支干净检出上全量重建，`status` 自报 `Built at commit: 14dddee6b97c`）。
- **索引规模**：**313 文件 / 4618 节点 / 73620 边**（`code-review-graph status` 统计；`build` 后处理报告 74318 边，`2026-12-24T11:13:16` 更新）。
- **`source_equivalence`**：`true`（本轮封板 PR 仅修改 3 份 Markdown 文档，合入后源码树与 `14dddee` 完全一致）。
- **`exact_head_match`**：`false`（纯文档封板提交推进动态主干 HEAD，但源码树等价）。
- **索引注册状态**：`SOURCE_EQUIVALENT`（可用于符号/引用辅助导航；涉及精确 HEAD 的评审、验收或发布判定时仍按 `docs/engineering/INDEX_PILOT_EVALUATION.md` 原则 1 降级为 Git / Ripgrep 原生源码核实）。
- **实际可用性核验（本次真实执行）**：
  - `code-review-graph search "PublishStore"` → 命中 22 个节点（含 `src/core/novice/publish-store.ts:200-987` `class PublishStore`、`src/core/app/task-controller.ts:327-373` `TaskController.publishStore`）；
  - `code-review-graph query importers_of src/core/novice/publish-store.ts` → 命中 2 个引用文件（`src/core/app/task-controller.ts:73`、`src/renderer/api.ts:284`）；
  - `code-review-graph search "NovicePublishPage"` → 命中 16 个节点（含 `src/renderer/NovicePublishPage.tsx:98-905` 与 `tests/n4b-publish-studio-ui.test.tsx:214-332`）；
  - `code-review-graph search "DemoPreviewServer"` → 命中 10 个节点（含 `src/core/novice/demo-preview-server.ts:102-458` 与 `tests/security.test.ts:1407-1483`）。
- **索引位置**：主仓内 `.code-review-graph/`（被 `.gitignore` 排除，重建后 `git status --short` 保持为空，严禁入库）。
- **失效降级策略**：`exact_head_match: false` 或源码树变动时开发代理立即降级为 Git / Ripgrep 原生源码检索，严禁以过期图谱替代源码核实。

### 4.2 Graphify

- **语义索引状态：`NOT_VERIFIED`。** 仅曾完成 AST 抽取、0 条语义边，未配置 LLM/外部服务。**不把 AST 抽取冒充语义索引**，亦不得跨项目调用其他仓库图谱 MCP。

---

## 五、 任务台账与能力路线（A2–A6 / N5–N7 未实现）

| 任务 | 状态 | 说明 |
| :-- | :-- | :-- |
| `AISS-P0-2-CHATGPT-SECURE-INTERACTION-001` | `SUPERSEDED`（PR #3 Merged，PR #18 移除取代） | 历史伴侣视界已由 PR #18 统一 AI 通道池取代，见 §2.1。 |
| `AISS-A1-TRUSTED-EVIDENCE-001` | `COMPLETE`（PR #7–#9 Merged） | 统一宿主证据链与保存硬阻断门禁，见 §2.2。 |
| `AISS-GOV-G0` / `G1A` / `G1B` | `COMPLETE`（PR #10 / #11 Merged） | 唯一主仓收敛 + 生命周期/路径守卫/原子写入/ACP 硬化，见 §2.3。 |
| `AISS-GOV-G2A` | `COMPLETE`（PR #12 Merged，SHA `24d67ec`） | CI 硬化 + 测试竞态清零 + Seatbelt 永久红线 + G1 登记项闭环，双平台 CI 4/4 全绿。 |
| `AISS-GOV-G2B` | `COMPLETE`（PR #13 Merged，SHA `6f96677`） | 基线文档、代码地图与项目指令入口同步 + 本地 CRG 索引重建（纯文档，零源码改动）。 |
| `AISS-GOV-G3` | `COMPLETE`（PR #14 Merged，SHA `e49f7e5`） | 升级至 **Node 26 LTS**（`@types/node` 锁定 `24.19.4` 对齐 Electron 45.0.0 内置 Node `v24.22.0`），工程治理全套闭环。 |
| `AISS-N0-CLOSEOUT`（新手建站模式 N0） | `COMPLETE`（PR #15 Merged，SHA `6d059d9`） | 6 份 v0.2 设计文档入干 `rebuild`，Owner 批准锁定 5 项架构裁决（`APPROVED_BY_OWNER_2026_12_22`）。 |
| `AISS-N1A` / `AISS-N1B`（极简接入与预算保护） | `COMPLETE`（PR #16 `2bd661e` / PR #17 `9f6a30c`） | 三类运行环境体检、本地预算保护与 DeepSeek 3 步接入向导。 |
| `AISS-AI-CHANNEL-UNIFY`（AI 通道池统一） | `COMPLETE`（PR #18 Merged，SHA `ee28853`） | 物理移除 ChatGPT 伴侣与旧独立 Claude Key，收敛至统一 AI 通道池。 |
| `AISS-N2A` / `AISS-N2B`（六步需求向导与模板画廊） | `COMPLETE`（PR #19 `24d3e4f` / PR #20 `198424f`） | 6 步需求向导、MIT/Apache-2.0 模板画廊、方案卡冻结导出与 `novice`/`pro` 入口模式切换。 |
| `AISS-N3A` / `AISS-N3B`（三级 Demo 与双轨验收） | `COMPLETE`（PR #21 `04815d1` / PR #22 `8b40c10`） | 受控站点脚手架、`127.0.0.1:0` 零逃逸预览、点选批注、前后对比无损回滚与双轨阶段验收。 |
| `AISS-N4A-PUBLISH-PIPELINE-CORE`（受控发布核心） | `COMPLETE`（PR #23 Merged，SHA `f954b02`） | 8 项预检、确定性 PKZIP 导出、防 SSRF 三态 DNS/HTTPS 探测、Cloudflare Pages 适配器、`release-v*` Tag 与 `PublishStore`（`window.studio` 98 键 / `guarded` `projectId` 校验 67 处）。 |
| `AISS-N4B-PUBLISH-STUDIO-UI`（受控发布工作台界面） | `COMPLETE`（PR #24 Merged，SHA `14dddee`，Tree `ff0a842`） | 零新增 IPC 交付 `NovicePublishPage` 与三张子卡片、N3B 解锁直达路由、单测与 E2E 全链路闭环；主干 push CI Run `51410803934` 双平台 4/4 `success`（`npm test` 63 passed \| 12 skipped, 877 passed \| 38 skipped；`security.test.ts` 69/69；`design-tokens.test.ts` 3/3；`probes` 45/45；`test:e2e` 59/59）。 |
| A2–A6 / N5–N7 | **未实现 / 未登记** | 不预注册、不承诺；不得在文档或界面中描述为已存在能力。 |
