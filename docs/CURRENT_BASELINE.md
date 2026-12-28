# AI Solo Studio — 当前工程基线 (CURRENT_BASELINE)

**更新时间：** 2026-12-28
**权威基线分支：** `rebuild` (`origin/rebuild`)
**历史底座治理代码基线 (Governance Product Baseline SHA)：** `24d67ec28db20464fa5318c5e0aab1f3ee8d7f51`（Tree SHA `c878d30b428d6a7f651fb52e76c4d535649a07e7`，PR #12 Merged）
**首期 N1–N4 MVP 合入基线 (N1–N4 MVP Product Baseline SHA)：** `14dddee6b97c3cdd94be9560fda8c9c17668dbc6`（Tree SHA `ff0a84268865b824501c62eb7b958b680be4d3f6`，PR #24 Merged；文档封板 PR #25 `efba12e5ca304832c8231d5019de140ce6bd9955`）
**现行重审加固产品代码合入基线 (Current Re-Audit Hardened Product Baseline SHA)：** `df7ad5dfe88fce0de8e90c2d342d8cbb8cf39ebe`（Tree SHA `a92b6b78fa48df4b2e15c4ff595fb6177632fa9d`，PR #29 Merged；主干 push CI Run [`52246409708`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/52246409708) 双平台 4/4 `success`）
**工程状态声明：** `AISS_GOV_G0_TO_G3_GOVERNANCE_COMPLETE` ｜ `NOVICE_WEBSITE_MODE_N1_TO_N4_COMPLETE` ｜ `AISS_REAUDIT_W1_TO_W3_HARDENED`
**IPC 表面基线：** `window.studio` 精确收敛为 **98 键**（`src/preload/index.cts` 97 项 `invoke` 方法 + `onSaveProgress`，键集合 SHA-256 `e0b0f7fa0ea7bd876e100911fb950d0ca1d045f7c2494d9a2612451ec4b5129e`；`src/main/index.ts` `projectId` 校验处理器 **67 处**，全部零路径/零 URL 参数）。
**运行时与类型基线：** 开发与 CI 运行时锁定 **Node 26 LTS**（`.nvmrc` = `26`，`engines.node` = `">=26.0.0 <27"`）；`@types/node` 锁定 **`24.19.4`**（精确对齐 Electron `45.0.0` 内置 Node `v24.22.0`，防止编译期误用 Electron 运行时不具备的 Node 26 专属 API）。
**基线解耦与治理原则：** 严格区分三类 SHA，禁止自引用循环（`AGENTS.md` §3）：
1. **产品代码合入 SHA**：历史治理底座准绳为 `24d67ec28db20464fa5318c5e0aab1f3ee8d7f51`（PR #12，Tree SHA `c878d30b428d6a7f651fb52e76c4d535649a07e7`）；首期 N1–N4 MVP 合入基线为 `14dddee6b97c3cdd94be9560fda8c9c17668dbc6`（PR #24，Tree SHA `ff0a84268865b824501c62eb7b958b680be4d3f6`）；现行**重审加固产品代码合入基线**锁定为 `df7ad5dfe88fce0de8e90c2d342d8cbb8cf39ebe`（PR #29，Tree SHA `a92b6b78fa48df4b2e15c4ff595fb6177632fa9d`，静态代码唯一准绳）；
2. **动态主干 HEAD**：基线同步、代码地图与纯文档封板提交会正常推进，不以动态 HEAD 替代产品代码合入 SHA，严禁自引用当前纯文档提交 SHA；
3. **本地索引构建 SHA**：CRG 图数据库构建时点（见 §四），与以上两者分离登记。

---

## 一、 当前工程的三层状态严格划分（按真实 Git 与 PR 状态核查）

| 层次划分 | 覆盖范围与分支路径 | 当前真实状态与事实边界 |
|---|---|---|
| **第一层：主线已合并 (Mainline Merged)** | 分支：`origin/rebuild`<br>历史治理基线：`24d67ec`（Tree `c878d30`，PR #12）<br>首期 N1–N4 MVP 基线：`14dddee`（Tree `ff0a842`，PR #24）<br>现行重审加固产品基线：`df7ad5d`（Tree `a92b6b7`，PR #29） | • **M0 / M1 / M2 / M3-BASE** 基础架构稳固。<br>• **PR #1–#6 (Merged)**：CI 最小恢复、ADR 0005 语义修复、P0-2 ChatGPT 安全伴侣视界（`9aecd45`，后已由 PR #18 收敛取代）、7 字段交付标准、代码地图与 CRG 索引规范。<br>• **PR #7 / #8 / #9 (Merged)**：AISS-A1 可信证据链 R1–R4 与合入前门禁收尾（`1c65aed`）及 A1 基线文档闭环（`ce04628`、`9e460ae`）。<br>• **G0–G3 工程治理闭环（PR #10–#14 Merged）**：唯一 APFS 主仓收敛（G0）、生命周期与执行体守卫硬化（G1A `1a1fd35` / G1B `5144c66`）、CI 与 Seatbelt 永久红线闭环（G2A `24d67ec`）、G2B 文档与 CRG 同步（`6f96677`）、Node 26 LTS 升级收口（G3 `e49f7e5`）。<br>• **N0–N4 新手建站模式首期 MVP 全量入干（PR #15–#25 全部 Squash Merged）**：N0 裁决锁定（#15 `6d059d9`）、N1A/N1B 环境体检与预算（#16 `2bd661e` / #17 `9f6a30c`）、AI 通道池统一（#18 `ee28853`）、N2A/N2B 需求向导与模板画廊（#19 `24d3e4f` / #20 `198424f`）、N3A/N3B 三级 Demo 与双轨验收（#21 `04815d1` / #22 `8b40c10`）、N4A/N4B 受控发布流水线与界面（#23 `f954b02` / #24 `14dddee`）、首期 MVP 基线与 `CODE_MAP v3.0` 封板（#25 `efba12e`）。<br>• **2026-12-26 审计整改与 2026-12-27 三波次独立重审收官（PR #26–#29 全部 Squash Merged）**：<br>  - PR #26 (`c702c82`，Tree `6bb654a`)：首批审计整改与大模块拆分（该单未走独立真 Codex 复核，随后由 `CONTROL` 发起独立全仓只读重审并拆解为 W1–W3）；<br>  - PR #27 (`6e2f8bc`，Tree `7c64d64`)：Wave 1 清零 7 项数据/发布 P0 与 8 项同源并发/持久化底座问题（Codex R2 `VERDICT: PASS`）；<br>  - PR #28 (`a24728e`，Tree `cf90469`)：Wave 2 闭环 HTML 游标扫描、`pageSlots` 三路合并、工作流/批注/任务投影与 macOS Seatbelt 进程组回收 P1（Codex R3 `VERDICT: PASS` `P0=0/P1=0/P2=0`）；<br>  - PR #29 (`df7ad5d`，Tree `a92b6b7`)：Wave 3A 统一 `SerialGate` / `escapeHtml` / `runGuardedAsyncAction`、死代码清理、发布页白话瘦身与向导未保存草稿全路径离开守卫（Codex `VERDICT: PASS` `P0=0/P1=0/P2=3`）。<br>• **主干 CI 实证**：`df7ad5d` push CI Run [`52246409708`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/52246409708) 双平台 **4/4 `success`**。 |
| **第二层：独立 PR 待审 (Open PRs Pending Review)** | 无待审产品特性 PR | • `N1–N4` 及重审 W1–W3A 全部产品代码 PR（#15–#29）均已 Squash 合入 `origin/rebuild`；当前仅推进 Wave 3B 纯文档封板同步（`docs/CURRENT_BASELINE.md` 与 `docs/engineering/CODE_MAP.md`）。 |
| **第三层：本地工作区状态 (Local Workspace)** | 唯一合法主仓：`/Volumes/AISS-Dev/ai-solo-studio`<br>隔离任务工作树：`.worktrees/<TASK_ID>`（结单即删） | • 主仓干净跟踪 `origin/rebuild`（本地桌面构建产物 `dist-electron/`、`dist-renderer/` 已刷新至 `df7ad5d` 并通过 `smoke` 6/6，可供首轮真人实测）。<br>• 历史一次性归档包仅存于 `/Volumes/AISS-Dev/archive/`（只读留底，严禁引用为主线源码）。<br>• 严禁在主仓外新建兄弟目录或副本；执行过程报告落盘至 `.review/<TASK_ID>/`（被 `.gitignore` 忽略）。 |

---

## 二、 已交付能力登记

### 2.1 P0-2 ChatGPT 安全交互（PR #3 历史记录 — 已由 PR #18 架构收敛取代）

- **历史合入身份**：PR #3，主干 MERGE_SHA `9aecd45d94f0574930f833d83633cf9ac76ae744`，PR HEAD `f2900a8583625dd96fa76e65bdc96e65ec77e774`（历史详细证据：`docs/reports/2026-11-24-chatgpt-interaction-final-delta.md`）。
- **现行替代状态（PR #18 Merged，`ee2885328755a785eb83d189d78e04036b108acc`）**：经 `AISS-AI-CHANNEL-UNIFY` 架构收敛，ChatGPT 独立伴侣窗口及相关模块（已物理移除：`src/main/chatgpt-companion.ts`、`src/renderer/ChatGPTView.tsx`、`src/renderer/planParser.ts`、`src/renderer/chatgptFeedback.ts`、`src/renderer/webBridge.ts`、`src/core/app/claude-key.ts` 及对应旧测试文件）与 4 个 `chatgpt:*` IPC、3 个旧独立 Claude Key IPC 已从主线物理移除，全面收敛至**统一 AI 通道池**（API 协议层 + 受控本机订阅 CLI 适配器）。

### 2.2 AISS-A1 可信证据链（PR #7–#9，保持有效）

- **合入身份**：PR #7，主干 MERGE_SHA `1c65aedd808b14207d8b6db6ef0d68ee3b065194`（批准 HEAD `1a454e4`；产品代码提交 `a739d02`），配套文档收尾 PR #8（`ce04628`）与 PR #9（`9e460ae`）。
- **已交付能力**：统一宿主证据模型（`src/core/evidence/model.ts`、`src/core/evidence/adjudicate.ts` 等）、唯一裁决入口（`adjudicate*`）、Vitest JSON + stdout 交叉核对可信通过语义、保存前完整试检查证据集合硬阻断门禁、范围确认与重启恢复一致性。
- **详细证据**：`docs/reviews/AISS-A1-MERGE-AND-FINAL-CLOSEOUT-001.md`。

### 2.3 工程治理阶段收口（G0 → G1A → G1B → G2A → G2B → G3，全部闭环）

| 阶段 / PR | 合并提交 SHA | 核心交付与真实验证 |
| :-- | :-- | :-- |
| **G0（主仓与治理收敛）** | —（工作区与 `AGENTS.md` 治理基线） | 收敛至唯一独立主仓 `/Volumes/AISS-Dev/ai-solo-studio`；历史旧目录归档至 `/Volumes/AISS-Dev/archive/` 只读留底；确立 `AGENTS.md` 全局治理权威与唯一目录铁律。 |
| **G1A（PR #10 Merged）** | `1a1fd350fb78a4acd209c7e5b9ee903973c662ef` | 主进程窗口状态机与防重入 `will-quit`（`src/main/lifecycle.ts`）、`RecordStore.closeAll()` 代际门控防租约泄漏、无头冒烟脚本硬化（`scripts/smoke.mjs` 白名单与零 Node 泄露）、新增 `tests/g1a-baseline-probes.test.ts`（11 项探针）。 |
| **G1B（PR #11 Merged）** | `5144c66d92c022c2545ee92eb53c024425ae1f1a` | 收敛执行体物理路径守卫（`src/core/executor/path-guard.ts`）、身份安全与 `O_EXCL` 原子防 TOCTOU 写入（`src/core/persistence/worktree-fs.ts`）、ACP 权限回复 drain 与生命周期硬化（`src/core/executor/adapters/acp.ts`）、新增 `tests/g1b-executor-probes.test.ts`（21 项探针）。 |
| **G2A（PR #12 Merged）** | `24d67ec28db20464fa5318c5e0aab1f3ee8d7f51`<br>（Tree `c878d30b428d6a7f651fb52e76c4d535649a07e7`） | 1. **CI 门禁硬化**：`.gitignore` 忽略 `.claude/`；`.github/workflows/ci.yml` 增加 `fail-fast: false` 及 `Electron headless smoke (macOS)` 门禁步骤。<br>2. **双平台测试竞态清零**：修复 `tests/stage6-save-ui.test.ts` 与 `tests/multi-project.test.ts`。<br>3. **Seatbelt 永久红线**：`src/core/executor/sandbox/seatbelt.ts` 委托 `containsDotGit` 拦截 APFS 大小写 `.GIT` 变体，`fullTrust` 仍强制附加跨工具敏感目录读写拒绝与 `.git` 写拒绝，`worktree_read_only` 禁止降级，非 `ENOENT`/`ENOTDIR` git 元数据 I/O 错 fail-closed。<br>4. **G1 登记 4 项防御闭环**：`worktree-fs.ts` 以 `O_NONBLOCK` 拦截无写端 FIFO 且 `unlink` 失败 fail-closed；`acp.ts` 正常结单与 `stop()` 后回收常驻子进程；`task-controller.ts` 新增 `withTaskOp` 对称互斥与 `applyPlan` 锁内派生；`src/main/index.ts` 拆分只读 `buildProjectStatus` 并完成打开项目代际复核防租约泄漏。<br>5. **回归与双平台 CI 实证**：新增 `tests/g2a-governance-hardening.test.ts`；PR #12 CI Run `50955977193` **4/4 `success`**、`rebuild` 主干 push CI Run `50958025413` **4/4 `success`**。 |
| **G2B（PR #13 Merged）** | `6f96677da43715f04358c8063a1b94ee24fa3260` | 同步 `docs/CURRENT_BASELINE.md`、`docs/engineering/CODE_MAP.md` 与代理入口文档，并在唯一主仓干净检出上重建本地 CRG 索引（纯文档，零源码改动）。 |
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
| **N1A / N1B（PR #16 / #17 Merged）** | `2bd661e` / `9f6a30c` | 三类运行环境体检（`src/core/env/runtime-tiers.ts`：便携运行时 / 受控 CLI / DeepSeek 主选云端 API）、本地防穿透月度预算拦截（`src/core/app/budget-guard.ts`）与诚实账单边界声明、新手引导页与预算卡片（`src/renderer/NoviceSetupPage.tsx`、`src/renderer/BudgetGuardCard.tsx`、`src/renderer/externalServices.ts`）。 | 凭证仅存系统 `safeStorage` 钥匙串；本地预算如实声明仅做客户端拦截，不代表第三方账单。 |
| **AI 通道池统一（PR #18 Merged）** | `ee28853` | 物理移除 ChatGPT 独立伴侣与旧独立 Claude Key 模块，统一所有 API 服务商与本机订阅 CLI（含 `GeminiCliExecutor`、`ApiThinker`、`SubscriptionCliThinker`）至单一 AI 通道池。 | 零消费级网页驱动；订阅 CLI 逐项持久化 `riskAck === true` 门禁且剥离宿主 API Key 环境变量。 |
| **N2A / N2B（PR #19 / #20 Merged）** | `24d3e4f` / `198424f` | 6 步互动式需求向导（`src/core/novice/requirements-schema.ts`、`src/core/novice/requirements-store.ts`，`.studio/records/requirements/` CAS 持久化）、MIT/Apache-2.0 预审模板画廊（`src/core/novice/template-catalog.ts`、`src/renderer/TemplateGallery.tsx`）、业务方案卡阻断项清零与冻结导出 `spec.v1.0.json`/`.md`（`src/renderer/BusinessPlanCard.tsx`）、右上角 `novice` / `pro` 入口模式持久化切换（`src/core/novice/entry-mode.ts`、`src/renderer/NoviceWizardPage.tsx`）。 | 零平行状态机；模板严格限定 MIT/Apache-2.0 并保留原作者版权署名。 |
| **N3A / N3B（PR #21 / #22 Merged）** | `04815d1` / `8b40c10` | 受控站点脚手架与三级诚实标签（`src/core/novice/site-scaffold.ts`、`src/core/novice/demo-state.ts`、`src/core/novice/demo-store.ts`：Demo 1 视觉稿 / Demo 2 交互稿 / Demo 3 发布候选稿）、`127.0.0.1:0` 零逃逸预览服务（`src/core/novice/demo-preview-server.ts`）与受限 `iframe` 沙箱、透明覆盖层点选批注（100% 复用 `TaskController.create`）、绑定真实 Git SHA 的前后对比无损回滚与双轨阶段验收（`src/renderer/NoviceDemoPage.tsx`、`src/renderer/DemoDiffCard.tsx`、`src/renderer/DualTrackAcceptanceCard.tsx`）。 | `src/renderer/index.html` CSP 仅放行 `frame-src http://127.0.0.1:*`；硬编码密钥扫描与白话诊断零堆栈/零路径泄露。 |
| **N4A / N4B（PR #23 / #24 Merged）** | `f954b02` / `14dddee`（Tree `ff0a842`） | **N4A（PR #23）**：离线 Pre-flight 8 项核验、合规分流指引与四维回退模型（`src/core/novice/publish-state.ts`）、纯 Node 确定性 PKZIP 导出（`src/core/novice/static-zip.ts`）与 `writeWorktreeBinaryFile`、连接级 IP 钉死防 SSRF 的真实三态 DNS/HTTPS 探测（`src/core/novice/dns-probe.ts`）、Cloudflare Pages 加密凭证与官方 Direct Upload/回滚（`src/core/novice/cloudflare-pages.ts`）、`release-v*` Git Tag（`src/core/git/git.ts`）与同锁 `PublishStore`（`src/core/novice/publish-store.ts`）。<br>**N4B（PR #24）**：`src/renderer/NovicePublishPage.tsx`、`src/renderer/PublishPreflightCard.tsx`、`src/renderer/DnsProbeCard.tsx`、`src/renderer/RevertTaxonomyCard.tsx`、主壳与 N3B 解锁直达路由（零新增 IPC、零协议字面量、零硬编码色值、零虚假百分比进度条）。 | 生产发布与本地保存严格正交；外网部署/探测/回滚统一强制过 `DisclosureStore.requireAccepted()` 与显式二次确认；ZIP 导出仅由主进程 `showSaveDialogSafely` 选路且物理阻断 `.studio/`/`.git/`/项目工作区。 |

### 2.6 2026-12-26 审计整改与 2026-12-27 三波次独立重审收官台账（PR #25–#29 全部 Merged）

| 阶段 / PR | 合并 SHA / Tree SHA | 核心交付范围与真实验证 |
| :-- | :-- | :-- |
| **N4 MVP 文档封板（PR #25 Merged）** | `efba12e5ca304832c8231d5019de140ce6bd9955`<br>（Tree `a4acfcf2712536344c978f93c91683fe51887153`） | `AISS-N4-MVP-CLOSEOUT` 首期 N1–N4 MVP 基线文档、`CODE_MAP v3.0` 与 `14dddee` CRG 索引封板（纯文档，零源码改动）。 |
| **首批审计整改与大模块拆分（PR #26 Merged）** | `c702c82d71168c2b4af608b236f88e3f7b6f4926`<br>（Tree `6bb654adb8786e8eefc46e89caf6d6a9ca9f7614`） | `AISS-AUDIT-REMEDIATION-20261226` 首批审计整改与超大模块拆分：新增 `src/core/git/project-lock.ts`、`src/renderer/settings/ApiProvidersSection.tsx`、`src/renderer/settings/SubscriptionClisSection.tsx`、`src/renderer/novice/WizardStepPanels.tsx`、`src/renderer/novice/DemoAnnotationSection.tsx` 与 5 个专项回归套件（`tests/audit-remediation-batch1.test.ts` 至 `batch4`、`tests/audit-remediation-r1.test.ts`）；主干 CI Run [`51964617271`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/51964617271) **4/4 `success`**。<br>**审计溯源注记**：该单合入前未走独立真 Codex 复核，随后由 `CONTROL` 发起 2026-12-27 独立 Codex 全仓只读重审，并将全部发现系统拆解为以下 W1–W3 三波次闭环整改。 |
| **Wave 1：数据与发布 P0 清零（PR #27 Merged）** | `6e2f8bca9c4bc8e345041b53e75fa6e25391bb9f`<br>（Tree `7c64d64f2dc0c1b89f497bc652a3b10ef4954452`） | `AISS-REAUDIT-W1-DATA-AND-PUBLISH-P0`：清零全部 7 项数据与发布 P0（`P0-01`..`P0-07`）及 8 项同源并发/持久化底座缺陷（冻结 CAS 防重入、项目写锁串行边界、发布预检与 ZIP 打包一致性、DNS/Cloudflare 凭证与回滚安全边界）；新增 `tests/reaudit-w1-p0-regressions.test.ts`（67 用例）。Codex R2 `VERDICT: PASS`，主干 CI Run [`52137240037`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/52137240037) **4/4 `success`**。 |
| **Wave 2：工作流、HTML 解析、任务投影与沙箱生命周期 P1 闭环（PR #28 Merged）** | `a24728efa9b7c53af9bdb615e63607870d509079`<br>（Tree `cf90469adc9979ba28fdc49b2bb2a4c23545d8fe`） | `AISS-REAUDIT-W2-WORKFLOW-AND-LIFECYCLE-P1`：新增 `src/core/novice/site-html.ts`（确定性字符游标 HTML 扫描器 + `editHtml`）、`src/core/novice/site-app.ts`（自定义 `app.js` 合并）、`src/core/novice/contact-endpoint.ts`（向导与预检共用 HTTPS 表单网关前置校验）与 `src/renderer/polling.ts`（无重叠轮询调度）；闭环 `pageSlots` 三路合并与 `test-site.mjs` 自检精度、新手批注写锁/冲突卡/三态任务跳转、API 用量计量与工具真实调用核验、`TaskRunner.decorateTask` 全链路中断运行异常锁投影与 `stopOnce` 限时收尾、以及 macOS `SeatbeltSandboxRunner` `-pgid` 进程组杀灭 + `onChildDrained` `forcedDrain` 逃逸后代诚实阻断；新增 `tests/reaudit-w2-p1-regressions.test.ts`（49 用例）。Codex R3 `VERDICT: PASS`（`P0=0/P1=0/P2=0`），PR CI Run [`52224912747`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/52224912747) **4/4 `success`**，主干 CI Run [`52226366831`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/52226366831) **4/4 `success`**。 |
| **Wave 3A：原语去重收敛、发布页白话瘦身与向导未保存防丢（PR #29 Merged）** | `df7ad5dfe88fce0de8e90c2d342d8cbb8cf39ebe`<br>（Tree `a92b6b78fa48df4b2e15c4ff595fb6177632fa9d`） | `AISS-REAUDIT-W3-SIMPLIFICATION-AND-UX-DIET`：新增 `src/core/proc/serial-gate.ts`（`SerialGate` 统一 6 处串行队列：`RequirementsStore`、`DemoStore`、`PublishStore`、`CloudflarePagesConfigStore`、`ProviderProfileStore`、`BudgetGuard`）、以 `src/core/novice/site-html.ts` 统一 `escapeHtml`、新增 `src/renderer/novice/guarded-action.ts`（`WeakMap` 序号锁统一 4 处渲染层异步并发守卫）；清理 14 个核心/主进程文件死代码与闲置参数，同时严格遵循 2026-12-27 Owner 裁定保留 `src/core/app/learning-engine.ts`（`LEARNING_ENGINE_DELIVERY_STATUS = 'experimental_unintegrated'`）与 `src/core/app/loop-guard.ts` 供后续专业模式 / A2 接入；`NovicePublishPage` 及三张子卡片工程黑话削减 >85%（80 项 `data-testid` 零变动）；`NoviceWizardPage` + `App.tsx` 补齐未保存草稿全路径离开防丢守卫（含 `beforeunload` 与双项目下拉框）；新增 `tests/reaudit-w3-simplification-ux.test.tsx`（7 用例）与 `e2e/shell.e2e.ts` 向导防丢 E2E 用例。Codex 独立终审 `VERDICT: PASS`（`P0=0/P1=0/P2=3`），PR CI Run [`52244680009`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/52244680009) **4/4 `success`**，主干 CI Run [`52246409708`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/52246409708) **4/4 `success`**。 |

**`df7ad5d` 现行重审加固产品代码基线门禁实证汇总（主干 push CI Run [`52246409708`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/52246409708)）**

- **主干双平台 CI 4/4 `success`**：Ubuntu + macOS 的 `test` 与 `probes` 全部绿灯（`test (macos-latest)` 含 `typecheck`、`npm test`、`build`、`Electron headless smoke`、`Electron end-to-end`）。
- **IPC 与守卫数字**：`window.studio` **98 键**（`src/preload/index.cts` 97 项 `invoke` + `onSaveProgress`，键集合 SHA-256 `e0b0f7fa0ea7bd876e100911fb950d0ca1d045f7c2494d9a2612451ec4b5129e`）；`src/main/index.ts` `projectId` 校验 **67 处**。
- **全量测试与探针基线**：`npm test` **`71 passed | 12 skipped`（83 文件），`1036 passed | 38 skipped`（1074 用例）**；`tests/security.test.ts` **69/69**；`tests/design-tokens.test.ts` **3/3**；独立反向探针 `probes`（18 文件）**45/45**；`npm run smoke` **6/6**；`npm run test:e2e` **60/60**。

**已接受风险与待后续打磨项（沿用既有登记 + Wave 3A 补充）**

1. 检查报告目录为保守保留：同一任务副本内按检查次数增长、不设上限（随副本回收）。
2. 标准 Seatbelt 断网/端口限制沿用 R1 的 OPEN 登记；未扩大沙箱权限。
3. `full_trust` 模式下执行体与用户同权限（仅由 Seatbelt 永久红线守住跨工具敏感目录读写与 `.git` 写保护）；不构成对同权限攻击的完全隔离保证。
4. 历史轮次缺少 `acceptanceRev` 时只允许跳过该一项；版本/树/项目/副本/试合并提交仍强制核对。
5. CRG/Graphify 为本地索引，不参与 CI；Graphify 语义边未生成（见 §四）。
6. **G2A 豁免基线既有 P2**：`TaskController.addExtraDir` 在系统目录选择弹窗挂起期间，若并发将任务执行模式切换为 `full_trust`，锁内派生落盘时沿用更安全的 `standard` 权限模式，不自动放宽权限。
7. **Wave 3A Codex 终审放行的 3 项非阻断 P2 交互打磨项**（留待首轮真人实测打磨顺带清理）：
   - `src/renderer/App.tsx:610` 与 `src/renderer/App.tsx:641`：当前已处于 `novice_wizard` 且 `entryMode === 'novice'` 时，重复点击已激活的侧栏「需求向导」或顶部「新手模式」仍会弹出未保存离开守卫；
   - `src/renderer/NoviceWizardPage.tsx:345-346` 与 `src/renderer/NoviceWizardPage.tsx:459-469`：离开守卫内点击「保存并离开」若因后端字段校验失败报错返回，`pendingLeave` 保持非空导致下方输入框置灰，须先点击「继续编辑」（已 `autoFocus` 且可用，无死锁）方可修改错误字段；
   - `src/renderer/NovicePublishPage.tsx:850`：取消 ZIP 导出提示文案中存在 1 处多余空格（`也未新增 发布版本号。`）。
8. **开发依赖 `vite 6.4.5` dev-server 审计告警**：`npm audit` 报告既有 `vite 6.4.5` dev-server 告警（GHSA-p4f5-76q4-ffq7）；生产桌面包仅使用 `vite build` 静态构建产物、不运行 Vite dev server，受 `ADR 0008` 14 天冷却与专项依赖升级评审约束，暂不在文档封板阶段跨版本变更锁文件。

**未验证 / 预留 / 未实现边界（如实登记）**

- **实验预留模块（未接入主闭环）**：`src/core/app/learning-engine.ts`（显式标记 `LEARNING_ENGINE_DELIVERY_STATUS = 'experimental_unintegrated'`）与 `src/core/app/loop-guard.ts` 经 2026-12-27 Owner 裁定保留供后续专业模式 / A2 接入，当前未接入主任务循环，不得对外描述为已生效的自动学习或闭环自愈能力。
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

### 4.1 Code Review Graph（`df7ad5d` 主仓全量重建与检索核验）

- **`build_sha`**：`df7ad5dfe88fce0de8e90c2d342d8cbb8cf39ebe`（= 现行重审加固产品代码合入基线 SHA；本机 `/Users/jamesho/.local/bin/code-review-graph` 在唯一主仓 `/Volumes/AISS-Dev/ai-solo-studio` `rebuild` 分支干净检出上全量重建，`status` 自报 `Built at commit: df7ad5dfe88f`）。
- **索引规模**：**332 文件 / 5108 节点 / 80892 边**（`code-review-graph status` 统计；`build` 后处理报告 81648 边，语言 `html, javascript, json, tsx, typescript, yaml`，`2026-12-28T15:44:28` 更新）。
- **`source_equivalence`**：`true`（本轮 Wave 3B 封板 PR 仅修改 2 份 Markdown 文档，合入后源码树与 `df7ad5d` 完全一致）。
- **`exact_head_match`**：`false`（纯文档封板提交推进动态主干 HEAD，但源码树等价）。
- **索引注册状态**：`SOURCE_EQUIVALENT`（可用于符号/引用辅助导航；涉及精确 HEAD 的评审、验收或发布判定时仍按 `docs/engineering/INDEX_PILOT_EVALUATION.md` 原则 1 降级为 Git / Ripgrep 原生源码核实）。
- **实际可用性核验（2026-12-28 真实执行 4 条核心符号查询）**：
  - `code-review-graph search "SerialGate"` → 命中 4 个节点（`src/core/proc/serial-gate.ts:1-20` `class SerialGate` 及 `run`、`runTracked`、`hasActive`）；
  - `code-review-graph search "withProjectWriteLock"` → 命中 1 个节点（`src/core/git/project-lock.ts:29-70` `withProjectWriteLock`）；
  - `code-review-graph search "scanSiteHtml"` → 命中 1 个节点（`src/core/novice/site-html.ts:16-138` `scanSiteHtml`）；
  - `code-review-graph search "runGuardedAsyncAction"` → 命中 1 个节点（`src/renderer/novice/guarded-action.ts:6-43` `runGuardedAsyncAction`）。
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
| `AISS-N4A-PUBLISH-PIPELINE-CORE`（受控发布核心） | `COMPLETE`（PR #23 Merged，SHA `f954b02`） | 8 项预检、确定性 PKZIP 导出、防 SSRF 三态 DNS/HTTPS 探测、Cloudflare Pages 适配器、`release-v*` Tag 与 `PublishStore`。 |
| `AISS-N4B-PUBLISH-STUDIO-UI`（受控发布工作台界面） | `COMPLETE`（PR #24 Merged，SHA `14dddee`，Tree `ff0a842`） | 零新增 IPC 交付 `NovicePublishPage` 与三张子卡片、N3B 解锁直达路由、单测与 E2E 全链路闭环。 |
| `AISS-N4-MVP-CLOSEOUT`（首期 MVP 文档封板） | `COMPLETE`（PR #25 Merged，SHA `efba12e`，Tree `a4acfcf`） | 锁定首期 N1–N4 MVP 基线（`14dddee`）、`CODE_MAP v3.0` 与本地 CRG 索引。 |
| `AISS-AUDIT-REMEDIATION-20261226`（首批审计整改） | `COMPLETE`（PR #26 Merged，SHA `c702c82`，Tree `6bb654a`） | 首批审计整改与大模块拆分（未走独立真 Codex 复核，由后续 W1–W3 独立重审补齐）。 |
| `AISS-REAUDIT-W1-DATA-AND-PUBLISH-P0`（Wave 1） | `COMPLETE`（PR #27 Merged，SHA `6e2f8bc`，Tree `7c64d64`） | 清零 7 项数据/发布 P0 与 8 项同源底座并发缺陷，Codex R2 PASS，主干 CI `52137240037` 4/4 `success`。 |
| `AISS-REAUDIT-W2-WORKFLOW-AND-LIFECYCLE-P1`（Wave 2） | `COMPLETE`（PR #28 Merged，SHA `a24728e`，Tree `cf90469`） | 闭环 HTML 游标扫描、`pageSlots` 合并、任务中断投影与 macOS Seatbelt 进程组回收 P1，Codex R3 `P0=0/P1=0/P2=0`，主干 CI `52226366831` 4/4 `success`。 |
| `AISS-REAUDIT-W3-SIMPLIFICATION-AND-UX-DIET`（Wave 3A） | `COMPLETE`（PR #29 Merged，SHA `df7ad5d`，Tree `a92b6b7`） | 统一 `SerialGate` / `escapeHtml` / `runGuardedAsyncAction`、死代码清理、发布页白话瘦身与向导未保存守卫，Codex `P0=0/P1=0/P2=3`，主干 CI `52246409708` 4/4 `success`（`npm test` 71 passed \| 12 skipped / 1036 passed \| 38 skipped；`security` 69/69；`design-tokens` 3/3；`probes` 45/45；`smoke` 6/6；`test:e2e` 60/60）。 |
| A2–A6 / N5–N7 | **未实现 / 未登记** | 不预注册、不承诺；不得在文档或界面中描述为已存在能力。 |
