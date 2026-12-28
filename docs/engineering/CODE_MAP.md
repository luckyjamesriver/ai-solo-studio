# AI Solo Studio — 核心代码地图 (CODE_MAP)

**版本：** v3.1 (AISS-REAUDIT-W3B-CLOSEOUT，2026-12-28)
**基线分支：** `origin/rebuild`（现行重审加固产品代码合入基线 SHA `df7ad5dfe88fce0de8e90c2d342d8cbb8cf39ebe`，Tree SHA `a92b6b78fa48df4b2e15c4ff595fb6177632fa9d`，PR #29 Merged；首期 N1–N4 MVP 基线 `14dddee`，PR #24；历史治理基线 `24d67ec`，PR #12；动态主干 HEAD 随文档推进，见 `docs/CURRENT_BASELINE.md`）
**真实性原则：** 100% 经由 `df7ad5d` 真实源码文件、导出符号、IPC 契约与测试套件核对；Preload API 明确标注完整入参边界（98 键 / 67 处 `projectId` 守卫，零路径/零 URL 参数）；未开工的 N5–N7、A2–A6 与已移除遗产不画入当前主线架构。

---

## 一、 系统全景与模块分层架构

```
┌────────────────────────────────────────────────────────────────────────────┐
│ 1. 渲染层 (Renderer: React 19 + Vite, 沙箱隔离环境; 对 src/core/ 仅 import type) │
│    入口与契约: src/renderer/index.html -> main.tsx -> App.tsx, api.ts,     │
│                polling.ts (无重叠轮询调度)                                  │
│    新手建站模式 (N1–N4 + 共享原语):                                         │
│      NoviceSetupPage.tsx, BudgetGuardCard.tsx, externalServices.ts         │
│      NoviceWizardPage.tsx, novice/WizardStepPanels.tsx,                    │
│      TemplateGallery.tsx, BusinessPlanCard.tsx                             │
│      NoviceDemoPage.tsx, novice/DemoAnnotationSection.tsx,                 │
│      DemoDiffCard.tsx, DualTrackAcceptanceCard.tsx                         │
│      NovicePublishPage.tsx, PublishPreflightCard.tsx, DnsProbeCard.tsx,    │
│      RevertTaxonomyCard.tsx, novice/guarded-action.ts (共享序号并发锁)      │
│    专业工作台与设置视图:                                                    │
│      Workbench.tsx, ProjectBoard.tsx, SettingsPage.tsx,                    │
│      settings/ApiProvidersSection.tsx, settings/SubscriptionClisSection.tsx│
│      TaskPage.tsx, DiscussionPage.tsx, Acceptance.tsx, CheckProofPage.tsx, │
│      DiffPreview.tsx, SaveHistoryPage.tsx, SaveConflictPage.tsx,           │
│      ReworkPage.tsx, ExternalWaitingPage.tsx, EnvOnboarding.tsx            │
│    通信接口: window.studio.* (98 键白名单: 97 invoke + onSaveProgress)     │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │ IPC (invoke / on)
┌─────────────────────────────────────▼──────────────────────────────────────┐
│ 2. 预加载与主进程 (Preload & Main: Electron 安全外壳)                      │
│    preload 入口: src/preload/index.cts (98 键白名单与入参类型契约)         │
│    main 入口:    src/main/index.ts (BrowserWindow 沙箱、97 个 ipcMain.handle│
│                  其中 67 处带 projectId 校验、打开代际复核、统一通道组装)   │
│    生命周期守卫: src/main/lifecycle.ts (窗口状态机、防重入 will-quit、      │
│                  stopPreviewServers、showOpenDialogSafely/showSaveDialogSafely) │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │ 直接 Node 调用 (纯 Node，无 Electron 依赖)
┌─────────────────────────────────────▼──────────────────────────────────────┐
│ 3. 业务编排与应用服务层 (Application Layer: src/core/app/)                 │
│    task-controller.ts (全局编排中枢 + 需求/Demo/发布子域委托 + withTaskOp) │
│    ai-settings.ts, provider-profiles.ts, subscription-clis.ts,             │
│    secret-vault.ts, budget-guard.ts, disclosure.ts, discussion-service.ts, │
│    open-projects.ts, task-view.ts, task-state-view.ts, app-store.ts        │
│    [预留未接入] learning-engine.ts, loop-guard.ts (Owner 裁定保留供后续)   │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │
    ┌──────────────────────┬──────────┴──────────┬──────────────────────┐
    ▼                      ▼                     ▼                      ▼
┌────────────────┐  ┌──────────────────┐  ┌─────────────────┐  ┌─────────────────┐
│ 4. 统一 AI 池  │  │ 5. 新手建站子系统│  │ 6. 隔离与并发   │  │ 7. 证据与持久化 │
│ executor/api/* │  │ novice/ (16模块  │  │ git/git.ts      │  │ persistence/    │
│ executor/      │  │  + index.ts):    │  │ git/project-lock│  │   store.ts      │
│   adapters/    │  │  entry-mode      │  │ proc/           │  │   volume.ts     │
│   api-agent    │  │  template-catalog│  │   run.ts        │  │   worktree-fs.ts│
│   codex, acp   │  │  requirements-*  │  │   serial-gate.ts│  │ evidence/*      │
│   claude-code  │  │  contact-endpoint│  │ executor/       │  │ acceptance/*    │
│   gemini-cli   │  │  demo-*, scaffold│  │   path-guard.ts │  │ task/runner.ts  │
│ thinking/      │  │  site-html, app  │  │   sandbox/      │  │ task/state.ts   │
│   api-thinker  │  │  publish-*, zip  │  │     seatbelt.ts │  │                 │
│   subscription │  │  dns-probe       │  │ checks/scripts  │  │                 │
│   -cli-thinker │  │  cloudflare-pages│  │ env/            │  │                 │
│                │  │                  │  │   health.ts     │  │                 │
│                │  │                  │  │   runtime-tiers │  │                 │
└────────────────┘  └──────────────────┘  └─────────────────┘  └─────────────────┘
```

> **架构演进说明（PR #18 `AISS-AI-CHANNEL-UNIFY`，`ee28853`）：** 早期 P0-2 引入的独立 ChatGPT 伴侣视界与旧独立 Claude Key 入口（已物理删除 `src/main/chatgpt-companion.ts`、`src/renderer/ChatGPTView.tsx`、`src/renderer/planParser.ts`、`src/renderer/chatgptFeedback.ts`、`src/renderer/webBridge.ts`、`src/core/app/claude-key.ts` 及 2 个旧测试文件）已全面下线，由上述**统一 AI 通道池**（API 协议层 + 受控本机订阅 CLI 适配器）取代。

---

## 二、 核心子系统与实际源码路径速查

### 2.1 Electron 安全外壳与 IPC 契约

| 子系统模块 | 真实源码文件路径 | 核心接口 / 类 / 真实函数 | 关键职责与调用约束 |
|---|---|---|---|
| **主进程外壳与 IPC 分发** | `src/main/index.ts` | `createWindow`, `registerOpenedRepo`, `buildProjectStatus`, `controllerFor`, `handleSaveCloudflareConfig`, `handleFetchModels`, `handleSaveProvider`, `ipcMain.handle` | 强制 `BrowserWindow` 安全参数（`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webviewTag: false`，`src/main/index.ts:380-386`）；注册全部 **97** 个 `ipcMain.handle`（含 **67** 处带 `projectId` 校验：`1` 个 `projects:close` + `8` 个 `project:*` + `17` 个 `novice:*` + `16` 个 `tasks:*` + `10` 个 `discussion:*` + `15` 个 `acceptance:*`）；`registerOpenedRepo` 复核 `reqEpoch`/`ownerWin` 防租约泄漏；组装统一 AI 通道池与外发说明门禁。 |
| **主进程生命周期与系统对话框守卫** | `src/main/lifecycle.ts` | `createMainWindowState`, `createWillQuitHandler`, `showOpenDialogSafely`, `showSaveDialogSafely` | 管理窗口句柄与待初始化代际门控；防重入 `will-quit` 依次等待 `stopPreviewServers()` 与 `RecordStore.closeAll()`；封装系统打开目录对话框与静态 ZIP 导出保存对话框（系统对话框守卫收敛于本模块，无独立 `dialogs.ts`）。 |
| **预加载安全白名单** | `src/preload/index.cts` | `contextBridge.exposeInMainWorld('studio', ...)` | 精确暴露 **98 键**（97 项 `ipcRenderer.invoke` 方法 + 1 项 `onSaveProgress` 推送监听，键集合 SHA-256 `e0b0f7fa0ea7bd876e100911fb950d0ca1d045f7c2494d9a2612451ec4b5129e`）；全部方法与输入类型零 `path`/`dir`/`folder`/`file`/`cwd`/`url` 参数，零 `apiKey`/`cipherB64`/`decrypt` 泄露。 |
| **渲染层类型桥接与轮询** | `src/renderer/api.ts`<br>`src/renderer/polling.ts` | `studio()`（纯 `import type` 视图类型导出）、`startPolling` | `api.ts` 仅通过 `import type` 引用核心层类型（零运行时导入）；`polling.ts` 提供 `startPolling` 串行不重叠轮询，避免慢刷新叠加覆盖。 |

### 2.2 统一 AI 通道池、预算保护与三类环境体检

| 子系统模块 | 真实源码文件路径 | 核心接口 / 类 / 真实函数 | 关键职责与调用约束 |
|---|---|---|---|
| **三类运行环境体检** | `src/core/env/runtime-tiers.ts`<br>`src/core/env/health.ts`<br>`src/core/env/host-env.ts` | `buildNoviceEnvSummary`, `verifySha256File`, `checkExternalCliPlatformSupport`, `runHealthCheck` | 区分 Type A（自带/宿主基础运行时 + 磁盘与预览端口探测）、Type B（受控外部 CLI 平台兼容与 SHA-256 校验）与 Type C（DeepSeek 主选云端 API 通道），不修改宿主 `process.env`、不读取用户 shell rc 文件。 |
| **本地防穿透预算保护** | `src/core/app/budget-guard.ts` | `BudgetGuard`, `BUDGET_HONESTY_DISCLOSURE`, `monthKeyOf`, `validateBudgetGuardPatch` | 实现 `BudgetGuardHook`（`checkBeforeRequest` / `recordUsage`），经 `SerialGate.run` 串行读写并保留 `inFlightRequests` 与写盘失败 `unpersisted` fail-closed 内存缓冲；强制附带诚实边界声明（仅拦截客户端发起，不代表第三方官方账单）。 |
| **统一 AI 通道配置与密钥库** | `src/core/app/ai-settings.ts`<br>`src/core/app/provider-profiles.ts`<br>`src/core/app/subscription-clis.ts`<br>`src/core/app/secret-vault.ts`<br>`src/core/app/disclosure.ts` | `AiSettingsStore`, `buildVerifiedAiChannels`, `buildVerifiedExecutorOptions`, `ProviderProfileStore`, `SubscriptionCliStore`, `SecretVault`, `DisclosureStore` | 统一管理全局/项目/任务级首席规划、独立复核与执行体通道；`ProviderProfileStore` 经 `SerialGate.run` 串行写删；API 密钥经主进程 `safeStorage` 加密存储（不可用时拒存，零明文回传）；所有外部传输统一过 `DisclosureStore.requireAccepted()`。 |
| **多协议 API 目录与客户端** | `src/core/executor/api/catalog.ts`<br>`src/core/executor/api/client.ts`<br>`src/core/executor/adapters/api-agent.ts`<br>`src/core/thinking/api-thinker.ts` | `API_PROVIDER_CATALOG`, `findProviderPreset`, `normalizeApiEndpoint`, `callProviderModel`, `testProviderConnection`, `redactApiSecrets`, `ApiAgentExecutor`, `ApiThinker` | 支持 `openai_compat` / `anthropic` / `gemini` 三大协议（内置 DeepSeek 等 12 组预设，远程强制 HTTPS）；`ApiAgentExecutor` 与 `client.ts` 在 Wave 2 补齐用量计量与工具真实调用核验，共享 `BudgetGuardHook`。 |
| **本机订阅 CLI 适配器（执行 + 思考）** | `src/core/executor/cli/subscriptions.ts`<br>`src/core/executor/adapters/acp.ts`<br>`src/core/executor/adapters/claude-code.ts`<br>`src/core/executor/adapters/codex.ts`<br>`src/core/executor/adapters/gemini-cli.ts`<br>`src/core/thinking/subscription-cli-thinker.ts` | `SUBSCRIPTION_CLI_CATALOG`, `requireRiskAcknowledged`, `AcpExecutor`, `ClaudeCodeExecutor`, `CodexExecutor`, `GeminiCliExecutor`, `geminiExecArgs`, `SubscriptionCliThinker`, `subscriptionCliIsolationEvidence`, `subscriptionCliThinkArgs` | 默认关闭，启动前强制 `requireRiskAcknowledged` 持久化门禁并剥离宿主 API Key 环境变量；严禁传入跳过权限参数；`AcpExecutor` 覆盖 Antigravity / Cursor 并带管道 drain 与退出子进程回收；`GeminiCliExecutor`（`sub:gemini_cli`）与 `SubscriptionCliThinker` 复用同一订阅目录与隔离证据口径。 |

### 2.3 新手建站模式核心子系统（`src/core/novice/`，16 模块 + `index.ts`）

> **模块导出结构说明**：`src/core/novice/index.ts` 统一 re-export 13 个主域模块；其余 3 个内部支撑模块（`contact-endpoint.ts`、`site-app.ts`、`site-html.ts`）由同域核心模块直接引用。

| 子系统模块 | 真实源码文件路径 | 核心接口 / 类 / 真实函数 | 关键职责与调用约束 |
|---|---|---|---|
| **入口模式持久化** | `src/core/novice/entry-mode.ts` | `EntryModeStore`, `isEntryMode`, `DEFAULT_ENTRY_MODE`, `ENTRY_MODE_RECORD_ID` | 在 `userData` 中通过 `AppStore` 持久化 `novice` / `pro` 入口模式（默认 `novice`），零平行工作流。 |
| **合规开源模板目录** | `src/core/novice/template-catalog.ts` | `NOVICE_TEMPLATE_CATALOG`, `ALLOWED_TEMPLATE_LICENSES`, `listNoviceTemplates`, `findNoviceTemplate`, `validateTemplateCatalog`, `assertValidTemplateCatalog` | 预审并冻结 MIT / Apache-2.0 展示站模板元数据、响应式预览结构与原作者版权署名信息。 |
| **留言表单网关校验（内部支撑）** | `src/core/novice/contact-endpoint.ts` | `PLACEHOLDER_DELIVERY_RE`, `extractValidContactFormEndpoint` | 供需求向导校验与发布预检共用的单一 HTTPS 留言网关解析器，前置拦截占位文本与非 HTTPS 端点。 |
| **六步需求契约与方案卡** | `src/core/novice/requirements-schema.ts` | `RequirementDraftSchema`, `RequirementDraftPatchSchema`, `createDefaultRequirementDraft`, `validateRequirementDraftPatch`, `applyRequirementDraftPatch`, `buildBusinessPlanCard`, `renderFrozenSpec`, `sha256Hex` | 定义 Step 1–6 严格 Zod 契约、待确认阻断项与假设清单校验、业务方案卡汇总及冻结规范 JSON/MD 渲染与 SHA-256 指纹计算。 |
| **需求向导持久化与冻结** | `src/core/novice/requirements-store.ts` | `RequirementsStore`, `REQUIREMENTS_COLLECTION`, `RequirementFreezeBlockedError`, `RequirementFrozenError`, `RequirementPathEscapeError` | 经 `SerialGate.runTracked`（`hasActiveOperations`）与 `RecordStore` CAS 写入 `.studio/records/requirements/`；阻断项清零后经 `writeWorktreeTextFile` 原子导出冻结规范。 |
| **确定性 HTML 扫描与转义（内部支撑）** | `src/core/novice/site-html.ts` | `SiteElement`, `scanSiteHtml`, `HtmlEdit`, `editHtml`, `escapeHtml` | 确定性字符游标 HTML 扫描器（支持独立嵌入用户生成站点的自检脚本 `test-site.mjs` 无宿主依赖运行）、区间安全编辑与统一五字符 `escapeHtml`（由 `site-scaffold.ts` 与 `static-zip.ts` 共享）。 |
| **托管脚本合并（内部支撑）** | `src/core/novice/site-app.ts` | `mergeSiteApp` | 在保留用户自定义 `app.js` 逻辑的前提下安全合并受管交互逻辑与生产态收敛规则。 |
| **三级 Demo 状态、批注与机检** | `src/core/novice/demo-state.ts` | `DemoStageSchema`, `DEMO_STAGE_HONESTY_MAP`, `getDemoStageHonesty`, `validateVisualAnnotationInput`, `formatVisualAnnotationTaskRequest`, `createDemoDiffSnapshot`, `inspectHtmlAccessibility`, `scanContentForSecrets`, `runStaticSiteInspection`, `evaluateMachineTrackAcceptance`, `translateFailureToPlainLanguage`, `sanitizeDiagnosticText`, `buildDualTrackAcceptance` | 定义 Demo 1/2/3 诚实边界、点选批注坐标/页面路径规范化与标准任务文案生成、静态站 A11y/密钥扫描、白话故障翻译（零堆栈/零绝对路径泄露）与双轨验收合成。 |
| **受控站点脚手架** | `src/core/novice/site-scaffold.ts` | `FROZEN_SPEC_V1_REL_PATH`, `MANAGED_SCAFFOLD_REL_PATHS`, `loadVerifiedFrozenSpec`, `hasVerifiedFrozenSpec`, `verifyAuthenticScaffoldScripts`, `scaffoldNoviceSite`, `renderLicenseFile` | 核验冻结规范完整性与工作区洁净度，执行 `pageSlots` 三路合并、生成托管展示站脚手架、第三方模板 `LICENSE` 声明与防篡改自检脚本。 |
| **零逃逸本地预览服务** | `src/core/novice/demo-preview-server.ts` | `DemoPreviewServer`, `DemoPreviewRegistry`, `globalDemoPreviewRegistry`, `stopAllDemoPreviewServers` | 仅监听 `127.0.0.1:0`、仅允许 `GET`/`HEAD`；实时拦截 `..`、`%2e%2e`、隐藏目录（`.git`/`.studio`）、非白名单工程文件与符号链接逃逸；随主进程 `will-quit` 统一回收端口。 |
| **Demo 状态库与双轨调度** | `src/core/novice/demo-store.ts` | `DemoStore`, `NOVICE_DEMO_COLLECTION`, `DemoRevertForbiddenError` | 经 `SerialGate`（读/预览走 `run`，写/验收/回滚走 `runTracked`）+ `withProjectWriteLock` + `RecordStore` 管理脚手架初始化、批注任务三态核验与悬空恢复、修订 `specSyncRequired` 同步提示、Git SHA 无损回滚与双轨验收。 |
| **发布预检、合规分流与四维回退** | `src/core/novice/publish-state.ts` | `RELEASE_TAG_RE`, `COMPLIANCE_ROUTING_GUIDE`, `REVERT_TAXONOMY`, `POST_LAUNCH_EMAIL_VERIFICATION_NOTE`, `runPublishPreflight`, `computeNextReleaseTag`, `validatePublishCloudflareConfigInput`, `validatePublishDomainInput`, `validatePublishDnsProbeInput`, `validatePublishDeployInput`, `validatePublishRollbackInput` | 离线 8 项 Pre-flight 门禁、深度冻结合规与备案分流指引、四维回退模型与发布输入严格校验。 |
| **确定性纯 Node ZIP 打包** | `src/core/novice/static-zip.ts` | `StaticBundleSecurityError`, `sanitizeHtmlForProductionBundle`, `renderDeterministic404Html`, `assembleProductionSiteBundle`, `computeCrc32`, `buildDeterministicZip`, `inspectDeterministicZip` | 零新增第三方依赖实现确定性 PKZIP 归档与 404 页生成；防粘连生产态 HTML/JS 清洗并物理阻断 `.git`/`.studio`/符号链接进入发布包。 |
| **防 SSRF 真实 DNS/HTTPS 探测** | `src/core/novice/dns-probe.ts` | `validateCustomDomain`, `buildDnsRecordGuide`, `isBlockedPrivateOrSpecialIp`, `probeDomainDns` | 生成清晰解析指引表；解析并拦截私网/回环/保留 IP，通过连接级 IP 钉死发起真实三态 DNS（`not_detected` / `partial_or_propagating` / `active`）与 HTTPS 探测，杜绝 DNS Rebinding 与虚假进度条。 |
| **Cloudflare Pages 受控适配器** | `src/core/novice/cloudflare-pages.ts` | `CLOUDFLARE_API_BASE`, `redactCloudflareToken`, `CloudflarePagesClient`, `CloudflarePagesConfigStore` | 硬编码唯一官方基址 `https://api.cloudflare.com/client/v4`；`CloudflarePagesConfigStore` 经 `SerialGate.run` + `SecretVault` 加密落盘并全链路脱敏；实现官方 Direct Upload 流程与历史部署回滚。 |
| **受控发布编排与存储** | `src/core/novice/publish-store.ts`<br>`src/core/novice/index.ts` | `PublishStore`, `NOVICE_PUBLISH_COLLECTION`, `PublishForbiddenError`（`index.ts` 统一 re-export 13 个主域模块） | 经 `SerialGate`（读/预检/存域名走 `run`，DNS 探测/ZIP 导出/云端部署/回滚走 `runTracked`）+ `RecordStore` 同锁协同；串联 8 项预检、主进程系统保存框 ZIP 导出、`DisclosureStore` 门禁下的 DNS 探测与 Cloudflare 部署/回滚及 `release-v*` Git Tag 登记。 |

### 2.4 新手建站与设置渲染层模块（`src/renderer/`）

| 渲染组件 / 模块 | 真实源码文件路径 | 核心导出符号 | 关键职责与安全约束 |
|---|---|---|---|
| **主壳导航与离开守卫桥** | `src/renderer/App.tsx` | `App`, `AppScreen` | 持有 `leaveGuardRef`（`WizardLeaveGuard`）串联侧栏全部导航、顶部 `novice`/`pro` 模式切换与项目切换，离开向导卸载时自动释放；管理按项目隔离的刷新序号防乱序。 |
| **共享异步并发守卫** | `src/renderer/novice/guarded-action.ts` | `runGuardedAsyncAction` | 以 `WeakMap<BusyRef, number>` 独立追踪锁归属序号，防同项目连点、防跨项目迟到请求误解锁当前锁、防卸载后状态回写；由 `NoviceWizardPage.tsx`（`runGuardedWizardSave` / `runGuardedWizardFreeze`）、`NoviceDemoPage.tsx`（`runGuardedDemoAction`）、`NovicePublishPage.tsx`（`runGuardedPublishAction`）统一委托复用。 |
| **外部服务白名单** | `src/renderer/externalServices.ts` | `APPROVED_EXTERNAL_SERVICES`, `DEEPSEEK_PLATFORM_URL`, `DEEPSEEK_API_ENDPOINT`, `validateApprovedExternalUrl` | 集中管控官方外链白名单与 HTTPS 协议校验，零裸协议字面量散落。 |
| **N1 接入引导与预算卡片** | `src/renderer/NoviceSetupPage.tsx`<br>`src/renderer/BudgetGuardCard.tsx` | `NoviceSetupPage`, `resolveReadyDeepSeekProfile`, `runNoviceDeepSeekConnect`, `BudgetGuardCard`, `validateBudgetDraft`, `submitBudgetGuardForm` | 展示三类运行环境体检、DeepSeek 3 步接入流程（仅主进程测试保存，不回传明文 Key）与本地预算限额表单及诚实提示。 |
| **N2 需求向导、分步面板、模板画廊与方案卡** | `src/renderer/NoviceWizardPage.tsx`<br>`src/renderer/novice/WizardStepPanels.tsx`<br>`src/renderer/TemplateGallery.tsx`<br>`src/renderer/BusinessPlanCard.tsx` | `NoviceWizardPage`, `WIZARD_STEPS`, `WizardLeaveGuard`, `isWizardStepDirty`, `parseMultilineList`, `formatMultilineList`, `runGuardedWizardSave`, `runGuardedWizardFreeze`, `WizardStep1Panel`..`WizardStep5Panel`, `TemplateGallery`, `filterTemplatesByCategory`, `BusinessPlanCard`, `runSafeFreezeAction` | 拆分 5 步表单面板至 `WizardStepPanels.tsx`；`NoviceWizardPage` 基于同源保存补丁实时判定未保存脏态（含 `beforeunload` 注册与清理、双项目切换及全路径离开守卫，保存失败绝不跳转不丢输入）；驱动模板画廊与方案冻结。 |
| **N3 Demo 工作台、批注区、对比卡与双轨验收** | `src/renderer/NoviceDemoPage.tsx`<br>`src/renderer/novice/DemoAnnotationSection.tsx`<br>`src/renderer/DemoDiffCard.tsx`<br>`src/renderer/DualTrackAcceptanceCard.tsx` | `NoviceDemoPage`, `LOOPBACK_PREVIEW_URL_RE`, `isSafeLoopbackPreviewUrl`, `PIN_SELECTOR_PRESETS`, `computeRelativeBoundingBox`, `runGuardedDemoAction`, `resolveNextAdvanceStage`, `DemoConflictCard`, `DemoAnnotationSection`, `DemoDiffCard`, `runSafeRevertAction`, `formatShortSha`, `DualTrackAcceptanceCard`, `collectPublishBlockers` | 渲染受限沙箱 `iframe`（校验 `http://127.0.0.1:<port>/`）、`DemoAnnotationSection` 透明覆盖层点选批注与三态任务直达、`DemoConflictCard` 冲突处理、前后对比无损回滚与双轨验收解锁直达发布路由。 |
| **N4 受控发布工作台与三张子卡片** | `src/renderer/NovicePublishPage.tsx`<br>`src/renderer/PublishPreflightCard.tsx`<br>`src/renderer/DnsProbeCard.tsx`<br>`src/renderer/RevertTaxonomyCard.tsx` | `NovicePublishPage`, `runGuardedPublishAction`, `PublishPreflightCard`, `DnsProbeCard`, `RevertTaxonomyCard` | Wave 3A 白话瘦身（专业术语下降 >85%，80 项 `data-testid` 零变动），保留发布前 8 项体检、外发确认与二次确认、Cloudflare Pages 与 ZIP 导出双通道、三态真实 DNS/HTTPS 探测与四维回退边界。 |
| **设置页通道拆分组件** | `src/renderer/SettingsPage.tsx`<br>`src/renderer/settings/ApiProvidersSection.tsx`<br>`src/renderer/settings/SubscriptionClisSection.tsx` | `SettingsPage`, `Disclosure`, `ApiProvidersSection`, `SubscriptionClisSection` | 将 API 供应商配置与本机订阅 CLI 开关（含 `riskAck` 风险确认）拆分为独立子面板，降低主设置页复杂度。 |

### 2.5 核心编排、并发隔离、持久化与可信证据底座

| 子系统模块 | 真实源码文件路径 | 核心接口 / 类 / 真实函数 | 关键职责与调用约束 |
|---|---|---|---|
| **应用编排中枢** | `src/core/app/task-controller.ts` | `TaskController`（核心任务：`withTaskOp`, `applyPlan`, `create`, `savePlan`, `addExtraDir`, `removeExtraDir`, `setTaskExecutor`, `modifyDiscussionRequirements`, `start`, `saveTask`, `discardTask`；新手子域：`getRequirementDraft`, `saveRequirementDraft`, `freezeRequirementSpec`, `demoGetState`..`demoRevertSnapshot`, `publishGetState`..`publishRollback`） | 主进程 IPC 与核心业务唯一编排中枢；新手建站与专业工作台共享同一控制器与 Git worktree 状态机；通过 `withTaskOp` 实施任务操作对称互斥与锁内派生。 |
| **串行队列与跨模块写锁原语** | `src/core/proc/serial-gate.ts`<br>`src/core/git/project-lock.ts` | `SerialGate` (`run`, `runTracked`, `hasActive`)、`withProjectWriteLock`, `isProjectWriteLocked` | `SerialGate` 统一 6 个 Store/Guard 的实例级异步串行排队与异常自愈（`runTracked` 计入 `hasActiveOperations` 阻断中途关闭项目）；`project-lock.ts` 串行化同一项目仓库的并发 Git/工作区写入。 |
| **状态机与任务调度** | `src/core/task/state.ts`<br>`src/core/task/runner.ts` | `next`, `canFire`, `TaskState`, `TaskEvent`, `TaskRunner` (`create`, `setPlan`, `approve`, `start`, `save`, `discard`, `confirmScopeChange`, `decorateTask`) | 纯函数严格状态机（非法迁移抛 `InvalidTransition`）；`TaskRunner.decorateTask` 统一全链路中断运行异常锁投影，`stopOnce` 限时收尾，写盘故障即时唤醒；驱动隔离 worktree 施工、四步安全保存与试检查完整证据集合裁决。 |
| **物理路径守卫与 Seatbelt 沙箱** | `src/core/executor/path-guard.ts`<br>`src/core/executor/sandbox/seatbelt.ts`<br>`src/core/executor/sandbox/index.ts` | `containsDotGit`, `isInsideRoot`, `isSensitiveReadPath`, `resolveFromBase`, `resolveRealOrNearestParent`, `buildSeatbeltProfile`, `SeatbeltSandboxRunner`, `isDotGitPath`, `createStandaloneSandboxRunner` | 逐段解析符号链接并兼容 macOS APFS 大小写不敏感（拦截 `.GIT` 变体）；`fullTrust` 仍强制拒绝跨工具敏感目录读写与 `.git` 写入；`SeatbeltSandboxRunner` 采用 `-pgid` 进程组杀灭并配合 `onChildDrained` `forcedDrain` 对逃逸后代诚实阻断；无可用沙箱诚实降级 `unavailable`，严禁宿主直跑。 |
| **安全进程运行与受控 Git 层** | `src/core/proc/run.ts`<br>`src/core/git/git.ts` | `run`, `runProcess`, `onChildDrained`, `isSuccess`, `createWorktree`, `createTrialWorktree`, `removeTrialWorktree`, `removeWorktree`, `diffSummary`, `mergeTask`, `createReleaseTag`, `listReleaseTags`, `resolveReleaseTagCommit` | 统一 `spawn(cmd, args, { shell: false })`，`onChildDrained` 提供超时强收口与逃逸标记；`git.ts` 为 `src/` 唯一合法 `git` 调用入口，强制禁用项目 hooks/fsmonitor/gpgsign 并检测外部驱动。 |
| **受控持久化与原子防 TOCTOU 写入** | `src/core/persistence/store.ts`<br>`src/core/persistence/volume.ts`<br>`src/core/persistence/worktree-fs.ts` | `RecordStore` (`open`, `close`, `closeAll`, `commit`, `list`), `localApfsProbe`, `requireLocalVolume`, `writeWorktreeTextFile`, `writeWorktreeBinaryFile`, `WorktreeSecurityError` | 依据 ADR 0005，全系统唯一状态写入者（本地 APFS 校验 + `proper-lockfile` + `write-file-atomic` + CAS + `events.jsonl`）；`worktree-fs.ts` 支持文本/二进制安全落盘（`O_NONBLOCK` 拒绝 FIFO、`O_EXCL` 临时文件 + `fs.link`、`unlink` fail-closed）。 |
| **自动化检查、统一证据模型与双轨验收** | `src/core/checks/scripts.ts`<br>`src/core/evidence/adjudicate.ts`<br>`src/core/evidence/model.ts`<br>`src/core/acceptance/card.ts`<br>`src/core/acceptance/view.ts` | `detectScripts`, `runCheck`, `runProjectChecks`, `HostCheckEvidence`, `assessScopeChange`, `readVitestReport`, `adjudicateEvidence`, `adjudicateTrialEvidenceSet`, `adjudicateSaveRecord`, `buildCard`, `toUserView`, `buildTaskProof`, `checkInvalidations` | 唯一可信裁决入口：Vitest JSON + stdout 交叉核对、失败优先、归属优先、报告完整性优先；保存写入前强制试合并检查并核对 `mergeCommit === trialCommit`。 |
| **实验预留模块（未接入主闭环）** | `src/core/app/learning-engine.ts`<br>`src/core/app/loop-guard.ts` | `LEARNING_ENGINE_DELIVERY_STATUS` (`'experimental_unintegrated'`), `LearningEngine`, `learningEngine`, `LoopGuard`, `loopGuard` | 经 2026-12-27 Owner 裁定保留供后续专业模式 / A2 接入；当前未接入主任务执行或 UI 闭环，不得作为已交付能力对外宣称。 |

---

## 二·五、AISS-A1 可信证据链路

```
TaskRunner.buildEvidence(task)
  ├─ 计算被测内容 tree（仅剔除「未跟踪」的 .studio/ node_modules 缓存；已跟踪文件的修改/删除完整保留）
  │   └─ 改动清单使用同一内容 tree 与基线做 git diff-tree（不写工作树索引）
  ├─ 构造 EvidenceIdentityContext { projectRoot, taskId, round, acceptanceRev, testedTree, baselineRev=worktree.baseSha, approvedScope=checkAuth.scope }
  ├─ runCheck(worktree, 'build'|'test', sandboxRunner, { authorizedDigest, identity })
  │    ├─ build：真实进程退出码 → passed / failed
  │    └─ test ：Vitest 且脚本可安全追加参数 → 注入 JSON 报告器
  │         ├─ readVitestReport：随机路径 / 运行窗口 / 计数一致性 / stdout 交叉核对
  │         ├─ assessTestScope：相对基线提交比较测试文件/测试块/断言/skip/only/配置/运行器/锁文件
  │         └─ 结论顺序：失败 > 报告完整性 > 零测试 > 全部跳过 > 非 0 退出 > 范围削弱 > passed
  ├─ tree 前后比对：运行期间内容变化 → 证据作废（source_changed_during_check）
  ├─ toStoredCheckProofs：StoredCheckProof 携带 HostCheckEvidence
  └─ buildCard：条目状态按证据语义生成；测试范围削弱记录 scopeChange（需用户显式重新确认）

recheck(task)            → acceptanceRev+1、清空全部确认、重新采集证据（旧证据/旧未检查确认失效）
save(task) 试合并         → runProjectChecks(同一证据语义) + 检查前后 tree 比对
                          → 原验收证据与试检查结果不一致 → acceptance_inconsistent 阻断
                          → 写入主项目之前：adjudicateTrialEvidenceSet → 失败/身份失效硬阻断
                          → git merge --ff-only 后：mergeCommit === trialCommit 强制核对 + 任务内容漂移核对
启动核对 reconcileTasks   → revalidateStoredEvidence：身份/脚本/配置/运行器漂移 → evidenceInvalid
```

---

## 三、 跨层调用与关键业务真实时序流（严格对齐源码与完整参数）

### 1. 任务创建、隔离施工、验收与保存核心流（专业工作台与新手批注共享）
```
[草稿与计划] Renderer -> window.studio.createTask(projectId, request)
  -> Main('tasks:create') -> controllerFor(projectId).create(request) -> TaskRunner.create -> RecordStore.commit (不建 worktree)
  -> window.studio.savePlan(projectId, id, plan) -> withTaskOp -> applyPlan -> TaskRunner.setPlan -> RecordStore.commit

[批准与施工] Renderer -> window.studio.startTask(projectId, id, ack)
  -> Main('tasks:start') -> controllerFor(projectId).start(id, ack)
  -> TaskRunner.approve -> TaskRunner.start -> G.detectExternalDrivers -> G.createWorktree -> activeExecutor.start -> proc/run.ts (shell: false)

[证据与保存] 执行体退出码 0 -> TaskRunner.review -> buildEvidence (runCheck + computeTree + saveRoundRef + buildCard)
  -> Renderer -> window.studio.saveTask(projectId, id, version) -> Main('acceptance:save')
  -> TaskRunner.save: Step 1 校验 -> Step 2 createTrialWorktree -> Step 3 runProjectChecks -> Step 3.5 adjudicateTrialEvidenceSet -> Step 4 merge --ff-only + cleanup + CAS saved
```

### 2. 新手建站模式首期垂直闭环（N1 → N2 → N3 → N4）
```
[N1 接入与预算]
  NoviceSetupPage -> window.studio.getNoviceEnvSummary() / getBudgetGuard() / saveBudgetGuard(patch) / saveAndTestProvider(input)
  -> Main -> buildNoviceEnvSummary() / BudgetGuard (SerialGate) / ProviderProfileStore (SecretVault safeStorage 加密)

[N2 需求向导、离开防丢与冻结]
  App (leaveGuardRef) <-> NoviceWizardPage (isWizardStepDirty / beforeunload / runGuardedWizardSave)
  -> window.studio.saveRequirementDraft(projectId, patch) -> RequirementsStore (SerialGate.runTracked + RecordStore CAS)
  -> BusinessPlanCard -> window.studio.freezeRequirementSpec(projectId)
  -> RequirementsStore -> writeWorktreeTextFile (导出 docs/requirements/spec.v1.0.json 与 .md)

[N3 Demo 预览、点选批注与双轨验收]
  NoviceDemoPage (runGuardedDemoAction) -> window.studio.demoBootstrap(projectId, input) -> scaffoldNoviceSite() (site-html + site-app)
  -> window.studio.demoStartPreview(projectId) -> DemoPreviewServer (127.0.0.1:0 零逃逸只读服务)
  -> 点选批注 -> DemoAnnotationSection -> window.studio.demoSubmitAnnotation(projectId, input) -> DemoStore (withProjectWriteLock) -> TaskController.create()
  -> 验收与回滚 -> window.studio.demoRunAcceptance(projectId, input) / demoRevertSnapshot(projectId, id)

[N4 受控发布、ZIP 导出、DNS 探测与多维回退]
  NovicePublishPage (runGuardedPublishAction) -> window.studio.publishRunPreflight(projectId) -> PublishStore (离线 8 项体检)
  -> 静态 ZIP 导出 -> window.studio.publishExportStaticZip(projectId) -> showSaveDialogSafely -> assembleProductionSiteBundle -> buildDeterministicZip -> writeWorktreeBinaryFile
  -> DNS 探测与 Cloudflare 部署/回滚 -> DisclosureStore.requireAccepted() + 显式二次确认
     -> window.studio.publishProbeDns(projectId, input) -> probeDomainDns (连接级 IP 钉死防 SSRF)
     -> window.studio.publishDeployCloudflare(projectId, input) -> CloudflarePagesClient + G.createReleaseTag('release-v*') + PublishStore CAS
     -> window.studio.publishRollback(projectId, input) -> CloudflarePagesClient / PublishStore 四维回退记录
```

---

## 四、 核心测试套件与安全防线映射（`df7ad5d` 实测对齐）

> 全量单测规模（`npm test`）：**`71 passed | 12 skipped`（83 文件），`1036 passed | 38 skipped`（1074 用例）**；独立反向探针（`vitest.probes.config.ts`）：**18 文件 / 45 用例**；Electron 端到端（`e2e/shell.e2e.ts`）：**60 用例**。

| 关注领域 | 核心测试套件 / 门禁入口 | 真实通过用例数与覆盖红线 |
|---|---|---|
| **架构与安全基线（只增不减）** | `tests/security.test.ts`<br>`tests/design-tokens.test.ts` | • `tests/security.test.ts`：**69 用例** — 覆盖 Electron 沙箱参数、`preload` 97 项 `invoke`（`window.studio` 98 键）精确白名单、`main` **67 处** `projectId` 守卫、零路径/URL 参数、ADR 0006 唯一写入/唯一 git 入口、`seatbelt.ts` 红线、`DemoPreviewServer` 零逃逸、ZIP/DNS/Cloudflare 发布红线等<br>• `tests/design-tokens.test.ts`：**3 用例** — 令牌与无硬编码色值门禁 |
| **G1 / G2 治理与稳定性探针** | `tests/g1a-baseline-probes.test.ts`<br>`tests/g1b-executor-probes.test.ts`<br>`tests/g2a-governance-hardening.test.ts`<br>`tests/stage6-save-ui.test.ts`<br>`tests/multi-project.test.ts` | • `tests/g1a-baseline-probes.test.ts`（11 用例）：窗口状态机、代际门控与防重入 `will-quit`<br>• `tests/g1b-executor-probes.test.ts`（21 用例）：`path-guard.ts`、`worktree-fs.ts` 原子防 TOCTOU、`acp.ts` 权限 drain<br>• `tests/g2a-governance-hardening.test.ts`（8 用例，含 `macIt` / `posixIt` 条件项）：`fullTrust` 永久红线、FIFO 非阻塞拒绝、`withTaskOp` 互斥与打开项目代际复核 |
| **统一 AI 通道池与外链白名单** | `tests/ai-channel-unify.test.ts`<br>`tests/external-services.test.ts` | • `tests/ai-channel-unify.test.ts`（8 用例）：ChatGPT 伴侣移除确认、`GeminiCliExecutor`、`ApiThinker`、`SubscriptionCliThinker` 与通道池收敛<br>• `tests/external-services.test.ts`（5 用例）：批准外链白名单与 HTTPS 校验 |
| **N1–N4 新手建站模式专项套件（8 文件 / 80 用例）** | `tests/n1a-env-budget.test.ts`（14）<br>`tests/n1b-novice-setup-ui.test.ts`（7）<br>`tests/n2a-req-wizard-core.test.ts`（10）<br>`tests/n2b-req-wizard-ui.test.tsx`（9）<br>`tests/n3a-demo-pipeline-core.test.ts`（11）<br>`tests/n3b-demo-studio-ui.test.tsx`（12）<br>`tests/n4a-publish-pipeline-core.test.ts`（6）<br>`tests/n4b-publish-studio-ui.test.tsx`（11） | • 覆盖三类环境体检、预算拦截、DeepSeek 3 步连接、6 步需求向导与模板画廊、方案冻结、入口切换、三级 Demo 脚手架与零逃逸预览、点选批注、前后对比回滚、双轨验收、8 项 Pre-flight、确定性 PKZIP、防 SSRF DNS/HTTPS 探测、Cloudflare Pages 离线协议 mock 与受控发布 UI 全链路 |
| **审计整改与三波次独立重审专项回归套件（8 文件 / 159 用例）** | `tests/audit-remediation-batch1.test.ts`（7）<br>`tests/audit-remediation-batch2.test.ts`（6）<br>`tests/audit-remediation-batch3.test.ts`（8）<br>`tests/audit-remediation-batch4.test.ts`（8）<br>`tests/audit-remediation-r1.test.ts`（7）<br>`tests/reaudit-w1-p0-regressions.test.ts`（67）<br>`tests/reaudit-w2-p1-regressions.test.ts`（49）<br>`tests/reaudit-w3-simplification-ux.test.tsx`（7） | • 首批审计整改（5 文件 / 36 用例）：写锁串行化、模块拆分、HTML 死链拦截与批注校验回归<br>• Wave 1（67 用例）：全部 7 项数据/发布 P0 与 8 项底座并发持久化缺陷回归<br>• Wave 2（49 用例）：`site-html.ts` 游标扫描、`pageSlots` 合并、`contact-endpoint.ts`、批注三态、`TaskRunner.decorateTask` 中断投影与 `SeatbeltSandboxRunner` `-pgid`/`forcedDrain` 回归<br>• Wave 3A（7 用例）：`SerialGate`、`escapeHtml`、`runGuardedAsyncAction`、`isWizardStepDirty` 与发布页 80 项 `data-testid` / 白话红线回归 |
| **数据并发、状态机与核心保存门禁** | `tests/adr-0005-scenarios.test.ts`<br>`tests/persistence.test.ts`<br>`tests/state.test.ts`<br>`tests/acceptance.test.ts`<br>`tests/save-safety.test.ts` | • CAS 乐观锁、崩溃对账重建、状态机非法迁移拦截、检查失败与未确认锁定保存 |
| **A1 可信证据链（单测 + 独立反向探针）** | `tests/a1-evidence-chain.test.ts`<br>`tests/a1-trusted-evidence.test.ts`<br>`tests/r1-trusted-evidence.test.ts`<br>`tests/r4-trusted-evidence.test.ts`<br>`vitest.probes.config.ts` | • 独立反向探针（`tests/r3-probes/` 5 文件 20 用例、`tests/r4-probes/` 10 文件 20 用例、`tests/closeout-probes/` 3 文件 5 用例）：合计 **18 文件 / 45 用例**，由 CI `probes` job 在 Ubuntu 与 macOS 双平台运行 |
| **Electron 无头冒烟门禁** | `scripts/smoke.mjs`（`npm run smoke`） | • **6 项断言** — 真实启动构建产物并经 CDP 校验 `document.title`、零 Node 泄露、`window.studio` 精确 **98 键**白名单、环境体检渲染与优雅退出（`code=0, signal=null`） |
| **Electron 端到端安全与流程** | `e2e/shell.e2e.ts`（`npm run test:e2e`） | • **60 用例** — 覆盖主壳安全边界、多项目/任务/验收主流程、N1–N4 新手建站闭环及 Wave 3 向导未保存离开守卫（接入 `test (macos-latest)` CI） |

---

## 五、 边界与未开工规划说明

- **唯一主仓洁净边界**：主仓 `/Volumes/AISS-Dev/ai-solo-studio`（`origin/rebuild @ df7ad5d`）为现行重审加固产品代码基线；早期实验性原型归档于 `/Volumes/AISS-Dev/archive/` 只读留底，严禁作为当前主线源码引用。
- **实验预留模块**：`src/core/app/learning-engine.ts`（`LEARNING_ENGINE_DELIVERY_STATUS = 'experimental_unintegrated'`）与 `src/core/app/loop-guard.ts` 保留供后续专业模式 / A2 接入，当前未接入主闭环。
- **未验证外部边界**：Cloudflare Pages 真实账号公网部署/回滚、真实域名外网表单收信、Windows 物理真机与 Graphify 语义索引均标为 `NOT_VERIFIED`。
- **未开工规划**：新手建站模式 **N5–N7**（轻量后台、长期维护、交易支付）与 **A2–A6** 自主反馈分期均未开工、未实现、不预注册。
