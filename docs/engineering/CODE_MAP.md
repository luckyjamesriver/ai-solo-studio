# AI Solo Studio — 核心代码地图 (CODE_MAP)

**版本：** v2.0 (AISS-GOV-G2A Merged Closeout，2026-12-22)  
**基线分支：** `origin/rebuild`（产品合入 SHA `24d67ec28db20464fa5318c5e0aab1f3ee8d7f51`，Tree SHA `c878d30b428d6a7f651fb52e76c4d535649a07e7`，PR #12；动态主干 HEAD 随文档推进，见 `docs/CURRENT_BASELINE.md`）  
**真实性原则：** 100% 经由 `24d67ec` 真实源码导出与调用实现核对；Preload API 明确展示完整入参（包括 `projectId`）；严格区分 `runCheck()` 与 `runProjectChecks()`；未合入主线的规划或历史归档原型不画入当前主线架构。  

---

## 一、 系统全景与模块分层架构

```
┌────────────────────────────────────────────────────────────────────────┐
│ 1. 渲染层 (Renderer: React 19 + Vite, 沙箱隔离环境)                    │
│    入口: src/renderer/index.html -> main.tsx -> App.tsx                │
│    视图: Workbench.tsx, ProjectBoard.tsx, SettingsPage.tsx,            │
│          TaskPage.tsx, Acceptance.tsx, DiffPreview.tsx,                │
│          ChatGPTView.tsx (伴侣控制、多项目选择器、方案导入门禁)          │
│    辅助: planParser.ts (方案全要素解析与防重锁),                        │
│          chatgptFeedback.ts (反馈包生成与脱敏核验),                    │
│          webBridge.ts (提取辅助；无跨窗口 DOM 读取，失败诚实降级)      │
│    通信接口: window.studio.* (经 contextBridge 暴露的白名单 API)       │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ IPC (invoke / on)
┌───────────────────────────────────▼────────────────────────────────────┐
│ 2. 预加载与主进程 (Preload & Main: Electron 安全外壳)                   │
│    preload 入口: src/preload/index.cts (白名单路由与参数类型校验)      │
│                  - tasks:*, acceptance:*, chatgpt:* (伴侣视界 IPC)     │
│    main 入口:    src/main/index.ts (窗口初始化、IPC 分发、打开代际复核) │
│    生命周期守护: src/main/lifecycle.ts (窗口状态机、防重入 will-quit)   │
│    安全伴侣视界: src/main/chatgpt-companion.ts                        │
│                  - 独立 BrowserWindow (persist:ai_solo_chatgpt)        │
│                  - 双权限全拒绝 (Request / Check Handlers)              │
│                  - 弹窗、302 重定向、跨域 iframe 子框架全拦截          │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ 直接 Node 调用 (纯 Node，无 Electron 依赖)
┌───────────────────────────────────▼────────────────────────────────────┐
│ 3. 业务编排层 (Application Layer: src/core/app/)                       │
│    task-controller.ts: 全局编排中枢 (TaskController, withTaskOp 互斥)  │
│    ai-settings.ts, discussion-service.ts, open-projects.ts,            │
│    provider-profiles.ts, subscription-clis.ts, task-view.ts            │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
         ┌──────────────────────────┼──────────────────────────┐
         ▼                          ▼                          ▼
┌──────────────────┐       ┌──────────────────┐       ┌──────────────────┐
│ 4. 任务与执行体  │       │ 5. 隔离与安全    │       │ 6. 证据与持久化  │
│ task/runner.ts   │       │ git/git.ts       │       │ persistence/     │
│ task/state.ts    │       │ executor/        │       │   store.ts       │
│ executor/adapters│       │   path-guard.ts  │       │   volume.ts      │
│   acp.ts, ...    │       │   sandbox/       │       │   worktree-fs.ts │
│ proc/run.ts      │       │     seatbelt.ts  │       │ evidence/*       │
│                  │       │ checks/scripts.ts│       │ acceptance/*     │
└──────────────────┘       └──────────────────┘       └──────────────────┘
```

---

## 二、 核心子系统与实际源码路径速查

| 子系统模块 | 真实源码文件路径 | 核心接口 / 类 / 真实函数 | 关键职责与调用约束 |
|---|---|---|---|
| **主进程外壳与项目打开** | `src/main/index.ts` | `createWindow`, `registerOpenedRepo`, `buildProjectStatus`, `validateAndOpenProject`, `ipcMain.handle` | 维护 `BrowserWindow` 安全参数（`contextIsolation: true`, `sandbox: true`, `webviewTag: false`，见 `src/main/index.ts:276-281`）；统一注册 IPC 监听并分发至对应 `projectId` 的 `TaskController`；拆分只读 `buildProjectStatus` 并在 `registerOpenedRepo` 中全程复核 `reqEpoch`/`ownerWin`，迟到或窗口关闭请求立即返回 `cancelled` 并释放自建 `RecordStore` 租约。 |
| **主进程生命周期守卫** | `src/main/lifecycle.ts` | `createMainWindowState`, `createWillQuitHandler`, `showOpenDialogSafely` | 管理窗口句柄与待初始化请求代际（`beginPendingInitRequest` / `isCurrentPendingInitRequest` / `commitPendingInit`）；防重入 `will-quit` 异步等待 `RecordStore.closeAll()` 并带超时兜底；封装安全系统目录选择框。 |
| **预加载层** | `src/preload/index.cts` | `contextBridge.exposeInMainWorld` | 严格暴露 `window.studio` 白名单方法（均显式接收 `projectId` 参数，严禁接收任意路径类参数），严禁泄漏 Node 原生 `fs` 或敏感全局对象。 |
| **ChatGPT 安全伴侣视界** | `src/main/chatgpt-companion.ts` | `ChatGPTCompanionManager`<br>`isAllowedChatGPTUrl`<br>`chatgptCompanion` | 独立 BrowserWindow、专属持久分区 `persist:ai_solo_chatgpt`、`sandbox: true`、`contextIsolation: true`、零 preload 注入；双重权限全拒绝；弹窗/302 重定向/跨域 iframe 全拦截；主渲染层仅通过 `chatgpt:*` IPC（`src/main/index.ts:884-887`）控制伴侣窗口，无读取其 DOM 的通道。 |
| **方案解析与导入门禁** | `src/renderer/planParser.ts` | `parsePlanFromText`<br>`extractCodeBlocks`<br>`serializePlanForTask` | 结构化解析方案文本；全要素无静默丢失；明确区分用户核准要求与原始方案参考；空目标拦截；多项目环境强制显式指定目标项目并提供防重锁。 |
| **反馈包脱敏与审查** | `src/renderer/chatgptFeedback.ts` | `sanitizeFeedbackText`<br>`buildChatGPTFeedbackPacket` | 组装格式化 ChatGPT 审查反馈包（宿主真实检查事实与 AI 自述分离）；敏感凭证与绝对路径脱敏；变动实时重置人工核验状态，未勾选确认禁止复制。 |
| **提取辅助与诚实降级** | `src/renderer/webBridge.ts` | `extractContentFromWebview`<br>`extractMarkdownCodeBlocks` | 主窗口 `webviewTag: false` 且无跨窗口 DOM 读取通道，恒返回诚实降级错误，真实交付路径为人工复制/粘贴；绝不静默读取剪贴板。 |
| **伴侣交互视图** | `src/renderer/ChatGPTView.tsx` | `ChatGPTView` | 伴侣视界状态监控、显式项目选择器、内联方案预览与确认门禁、提交防重锁。 |
| **应用编排中枢** | `src/core/app/task-controller.ts` | `TaskController` (`withTaskOp`, `applyPlan`, `create`, `savePlan`, `addExtraDir`, `removeExtraDir`, `setTaskExecutor`, `modifyDiscussionRequirements`, `start`, `saveTask`, `discardTask`) | 主进程 IPC 与核心业务的桥梁；通过 `withTaskOp` 对 `setTaskExecutor` / `applyPlan` / `decideDiscussionApproval` / `skipDiscussion` / `modifyDiscussionRequirements` 实施对称互斥，并在锁内重新读取最新任务派生计划，防止并发双击或弹窗挂起期间覆写状态。 |
| **状态机核心** | `src/core/task/state.ts` | `next`, `canFire`, `TaskState`, `TaskEvent` | 纯函数严格状态机。状态转换必须通过 `next(state, event)` 触发，非法迁移抛出 `InvalidTransition`。 |
| **任务调度引擎** | `src/core/task/runner.ts` | `TaskRunner` (`create`, `setPlan`, `approve`, `start`, `save`, `discard`, `confirmScopeChange`) | 调度执行体生命周期，驱动四步安全保存与隔离清理；保存写入前先完成完整试检查证据集合裁决，写入后强制核对 `mergeCommit === trialCommit`。 |
| **执行体物理路径守卫** | `src/core/executor/path-guard.ts` | `containsDotGit`, `isInsideRoot`, `isSensitiveReadPath`, `resolveFromBase`, `resolveFromBaseSync`, `resolveRealOrNearestParent`, `resolveRealOrNearestSync` | 统一物理路径解析与边界检查，逐段解析符号链接，兼容 macOS APFS 大小写不敏感与 NFC 规范化，阻断 `.GIT` 等变体绕过与跨工具敏感目录读取。 |
| **独立 Seatbelt 检查沙箱** | `src/core/executor/sandbox/seatbelt.ts`<br>`src/core/executor/sandbox/index.ts` | `buildSeatbeltProfile`, `SeatbeltSandboxRunner`, `isDotGitPath`, `createStandaloneSandboxRunner` | macOS `/usr/bin/sandbox-exec` 独立受限检查运行器（ADR 0010 §2）：`isDotGitPath` 委托 `containsDotGit`；`worktree_read_only` 强制只读；`fullTrust` 仍强制追加跨工具敏感目录读写拒绝与 `.git` 写拒绝；读取 `.git` 指针/`commondir` 遇非 `ENOENT`/`ENOTDIR` 错误 fail-closed；无可用沙箱时诚实降级为 `unavailable`，严禁宿主直跑。 |
| **ACP 订阅 CLI 执行适配器** | `src/core/executor/adapters/acp.ts` | `AcpExecutor`, `evaluateAcpPermission`, `dispatchAcpPermissionRequest`, `buildPermissionReply`, `acpExecArgs`, `sanitizeSubEnv` | 本机订阅 CLI（Antigravity / Cursor）ACP 协议执行适配器：启动前剥离宿主 API Key 环境变量；严格权限判定与 fail-closed 写管道 drain；`session/prompt` 结单后自动关闭输入流并宽限期回收常驻子进程，`stop()` 在已结单态下同样回收残留子进程。 |
| **安全进程运行** | `src/core/proc/run.ts` | `run`, `runProcess`, `isSuccess` | 底层调用 `node:child_process.spawn`，强制参数数组传参且 `{ shell: false }`，提供优雅停止（SIGINT -> SIGTERM -> SIGKILL）升级。 |
| **Git 隔离工作区** | `src/core/git/git.ts` | `createWorktree`, `createTrialWorktree`, `removeTrialWorktree`, `removeWorktree`, `diffSummary`, `mergeTask` | `src/` 下唯一合法 `git` 调用入口；禁用项目 hooks/fsmonitor/gpgsign 并检测外部 merge/filter/diff 驱动；任务在独立 worktree 中施工。 |
| **受控持久化存储** | `src/core/persistence/store.ts` | `RecordStore` (`open`, `close`, `closeAll`, `commit`, `list`) | 依据 ADR 0005，全系统唯一状态写入者。`proper-lockfile` 租约 + `write-file-atomic` + CAS 乐观锁 + `.studio/events.jsonl` + 启动对账 + `closeAll()` 代际门控。 |
| **原子防 TOCTOU 工作树写入** | `src/core/persistence/worktree-fs.ts` | `writeWorktreeTextFile`, `WorktreeSecurityError` | 经 `path-guard.ts` 固定 `allowedRoots`；以 `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` 探测目标，立即拒绝无写端 FIFO/非常规文件；`O_EXCL` 临时文件与 `fs.link` 原子落盘；`link` 后 `unlink(tmpPath)` 失败 fail-closed（不覆盖 `safeTarget`、不静默放行 `nlink > 1`）。 |
| **卷兼容性探针** | `src/core/persistence/volume.ts` | `localApfsProbe`, `requireLocalVolume` | 依据 ADR 0005 第 12 条校验数据目录是否为本地 APFS 磁盘，防止网络卷导致锁失效。 |
| **自动化检查（可信证据采集）** | `src/core/checks/scripts.ts` | `detectScripts`, `runCheck`, `runProjectChecks`, `collectApprovedScopeBaseline`, `currentScopeFingerprint` | 静态解析并经受限沙箱执行目标项目检查脚本。`build` 以真实进程退出码为证据；`test` 仅取得结构化测试证据才算 `passed`；`buildEvidence` 逐项调用 `runCheck`，试合并阶段调用聚合的 `runProjectChecks`。 |
| **统一宿主证据模型与裁决** | `src/core/evidence/model.ts`<br>`src/core/evidence/inventory.ts`<br>`src/core/evidence/vitest.ts`<br>`src/core/evidence/validate.ts`<br>`src/core/evidence/adjudicate.ts` | `HostCheckEvidence`, `assessScopeChange`, `readVitestReport`, `evidenceIdentityProblem`, `adjudicateEvidence`, `adjudicateTrialEvidenceSet`, `adjudicateSaveRecord` | 唯一可信裁决入口：绑定项目/任务/轮次/验收版本/被测 tree/试合并提交/evidenceId；失败优先、归属优先、报告完整性优先；验收卡、证据页、保存门禁、历史轮次与反馈包共享同一裁决口径。 |
| **双轨验收卡与证据** | `src/core/acceptance/card.ts`<br>`src/core/acceptance/view.ts`<br>`src/core/acceptance/proof.ts`<br>`src/core/acceptance/verdict.ts` | `buildCard`, `toUserView`, `buildTaskProof`, `checkInvalidations` | 聚合真实进程事实、Git 真实修改、宿主证据与人工确认项，判定 `readyToSave` 门禁；诚实区分 `verified` / `failed` / `not_checked` / `unverified` / `invalidated` / `user_confirmed`。 |
| **环境体检** | `src/core/env/health.ts`<br>`src/core/env/host-env.ts` | `runHealthCheck` | 检测系统运行环境、磁盘空间、Node/Git 依赖与安全隔离状态。 |

> **ChatGPT 交付路径与信任边界（源码核实）：** 主窗口以 `webviewTag: false` 创建（`src/main/index.ts:280`）；`#chatgpt-webview` 仅是普通 `<div>`，非真实 `<webview>`，`extractContentFromWebview()` 恒返回诚实降级错误。ChatGPT 运行于独立沙箱 `BrowserWindow`（`src/main/chatgpt-companion.ts`：零 preload、独立分区 `persist:ai_solo_chatgpt`）；主渲染层无跨窗口 DOM 读取通道（IPC 仅 `chatgpt:*`：`src/main/index.ts:884-887`）。真实交付路径为人工复制/粘贴，绝不静默读取剪贴板。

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

### 1. 任务创建与计划拟定阶段 (Draft & Plan Phase)
*注意：此阶段仅在主仓库持久化记录，**绝不创建任何 Git worktree**。Preload API 严格传入 `projectId`。*
```
Renderer (用户输入需求点击创建)
  └──► Preload: window.studio.createTask(projectId, request)
        └──► Main: ipcMain.handle('tasks:create', (_e, projectId, request))
              └──► controllerFor(projectId).create(request)
                    └──► TaskRunner.create(request)
                          └──► RecordStore.commit() (落盘 draft 记录与事件日志)

Renderer (用户编辑确认计划表单)
  └──► Preload: window.studio.savePlan(projectId, id, plan)
        └──► Main: ipcMain.handle('tasks:savePlan', (_e, projectId, id, plan))
              └──► controllerFor(projectId).savePlan(id, plan) -> withTaskOp -> applyPlan
                    └──► TaskRunner.setPlan(id, plan)
                          └──► RecordStore.commit() (状态流转为 planned)
```

### 2. 任务开工与隔离施工阶段 (Start & Execution Phase)
*注意：只有在此阶段批准开工后，TaskRunner 才真正调用 Git 创建独立 worktree 并拉起执行进程。*
```
Renderer (用户勾选知情确认并点击开工)
  └──► Preload: window.studio.startTask(projectId, id, ack)
        └──► Main: ipcMain.handle('tasks:start', (_e, projectId, id, ack))
              └──► controllerFor(projectId).start(id, ack)
                    ├──► TaskRunner.approve(id) (状态迁至 approved)
                    └──► TaskRunner.start(id) (异步执行内部 runTask)
                          ├──► G.detectExternalDrivers(repo) (防线：确保主项目无外部不可控驱动)
                          ├──► G.createWorktree(repo, taskId) (★检出独立 worktree 目录与分支)
                          ├──► fire(t, 'start') (状态跃迁: approved -> running)
                          ├──► activeExecutor.start({ cwd: worktree.path, prompt, ... })
                          └──► proc/run.ts: runProcess() (安全参数数组，shell: false 子进程运行)
```

### 3. 施工结束与验收准备阶段 (Reviewing & Proof Phase)
```
TaskRunner (执行体子进程退出码 0: kind === 'exited' && code === 0)
  ├──► fire(t, 'exec_exit_ok') (状态跃迁: running -> exec_succeeded)
  └──► TaskRunner.review(t)
        ├──► TaskRunner.buildEvidence(t)
        │     ├──► G.diffSummary(worktree)
        │     ├──► G.computeTree(repo, worktree.path)
        │     ├──► 逐项调用 runCheck(worktree.path, 'build' | 'test', ...)
        │     ├──► G.computeTree 再次核验（检查副作用置 t.checksVoid）
        │     ├──► G.saveRoundRef 保存本轮 Git 引用快照
        │     └──► buildCard(...)
        ├──► fire(t, 'review') (状态跃迁: exec_succeeded -> reviewing)
        └──► RecordStore.commit()
```

### 4. 双轨验收确认与保存合并阶段 (Acceptance & Save Phase)
```
Renderer (用户确认各项验收标准后点击保存)
  └──► Preload: window.studio.saveTask(projectId, id, version)
        └──► Main: ipcMain.handle('acceptance:save', (_e, projectId, id, version))
              └──► controllerFor(projectId).saveTask(id, version)
                    └──► TaskRunner.save(id, opts)
                          ├──► Step 1：状态、外部驱动、主工作区干净、acceptedTree 核验
                          ├──► Step 2：G.createTrialWorktree 临时副本试合并
                          ├──► Step 3：runProjectChecks 试合并后自动检查
                          ├──► Step 3.5：adjudicateTrialEvidenceSet 完整证据集合裁决
                          └──► Step 4：git merge --ff-only 推进主线 + cleanupTrial + removeWorktree + CAS saved
```

---

## 四、 核心测试套件与安全防线映射

| 关注领域 | 核心测试套件 / 门禁入口 | 覆盖的真实安全红线与断言 |
|---|---|---|
| **架构与安全基线（只增不减）** | `tests/security.test.ts`（62 用例）<br>`tests/design-tokens.test.ts` | • Electron `contextIsolation: true`、`sandbox: true`、`webviewTag: false`<br>• ADR 0006 约束：除 `persistence/` 外，`src/` 无直接文件写入；`src/core/git/git.ts` 为唯一 git 入口<br>• 严禁向执行体传入跳过权限参数；`seatbelt.ts` 保留 `isDotGitPath` 守卫 |
| **G1A 治理基线与生命周期探针** | `tests/g1a-baseline-probes.test.ts`（11 用例） | • `src/main/lifecycle.ts` 窗口状态机、代际门控与防重入 `will-quit`<br>• `RecordStore.closeAll()` 并发关闭防泄漏与租约释放 |
| **G1B 执行体与原子写入探针** | `tests/g1b-executor-probes.test.ts`（21 用例） | • `path-guard.ts` 物理路径解析、符号链接逃逸与 APFS 大小写 `.GIT` 阻断<br>• `worktree-fs.ts` `O_EXCL` 原子写入与 `allowedRoots` 固定<br>• `acp.ts` 权限回复 drain、环境变量剥离与超时/停止退出优先级 |
| **G2A 门禁与红线回归套件** | `tests/g2a-governance-hardening.test.ts`（8 用例） | • `seatbelt.ts` `fullTrust` 永久红线、`worktree_read_only` 强制只读、APFS `.GIT` 拦截与真实 macOS 内核 `EPERM` 实跑<br>• `worktree-fs.ts` FIFO 非阻塞拒绝（`< 200ms`）与 `unlink` fail-closed<br>• `acp.ts` 结单后常驻子进程回收与结单后 `stop()` 回收<br>• `task-controller.ts` `withTaskOp` 对称互斥与 `applyPlan` 锁内派生<br>• `src/main/index.ts` 打开项目代际复核、同仓并发不误关共享库与窗口关闭释放租约 |
| **双平台竞态与多项目稳定性** | `tests/stage6-save-ui.test.ts`<br>`tests/multi-project.test.ts` | • 验收态等待 `!v.busy` 消除 `.finally()` 释放竞态<br>• `stop()` 后收敛至非活跃终态与 APFS 清理重试 |
| **ChatGPT 安全视界与方案/反馈** | `tests/chatgpt-secure-interaction.test.ts` | • 域名白名单、独立分区与双权限全拦截<br>• 弹窗/302/跨域 iframe 拦截、方案全要素保留、脱敏与人工核验重置 |
| **数据并发与崩溃恢复** | `tests/adr-0005-scenarios.test.ts`<br>`tests/persistence.test.ts` | • CAS 乐观并发冲突、进程崩溃后 `events.jsonl` 对账重建、过期 `runId` 丢弃 |
| **状态机、验收与保存门禁** | `tests/state.test.ts`<br>`tests/acceptance.test.ts`<br>`tests/save-safety.test.ts` | • 非法状态跃迁抛出 `InvalidTransition`；检查失败或未确认时锁定保存 |
| **A1 可信证据链（单测 + 独立探针）** | `tests/a1-evidence-chain.test.ts`<br>`tests/a1-trusted-evidence.test.ts`<br>`tests/r1-trusted-evidence.test.ts` … `r4-trusted-evidence.test.ts`<br>`tests/r3-probes/*.probe.ts`（20）<br>`tests/r4-probes/*.probe.ts`（20）<br>`tests/closeout-probes/*.probe.ts`（5） | • Vitest JSON + stdout 交叉核对、失败优先、身份绑定、范围确认与 45 项独立反向探针（`vitest.probes.config.ts`，CI `probes` job 双平台运行） |
| **Electron 无头冒烟门禁** | `scripts/smoke.mjs`（`npm run smoke`） | • 6/6 `window.studio` 白名单与零 Node 泄露校验（`code=0, signal=null`）<br>• 已接入 `.github/workflows/ci.yml` `Electron headless smoke (macOS)` 步骤 |
| **Electron 端到端安全与流程** | `e2e/shell.e2e.ts`（`npm run test:e2e`） | • 真实 Chromium 权限查询（`denied`）、302 重定向与跨域 iframe 拦截、UI 主流程闭环<br>• 已接入 `.github/workflows/ci.yml` `Electron end-to-end (macOS)` 步骤（`fail-fast: false`） |

---

## 五、 历史原型与未合入规划边界说明

- **唯一主仓洁净边界**：当前唯一主仓 `/Volumes/AISS-Dev/ai-solo-studio`（`origin/rebuild @ 24d67ec`）**不包含**任何未合入主线的在研原型代码；早期实验性原型文件已随 G0 归档至 `/Volumes/AISS-Dev/archive/` 只读留底，严禁作为当前主线架构引用。
- **未开工规划**：`docs/novice-website-mode`（新手建站模式 N0–N7）仍处于独立文档分支，待 Owner 裁定前置架构决策后方可开工；A2–A6 均未实现、不预注册。
