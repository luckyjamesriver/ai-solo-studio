# AI Solo Studio — 需求到功能映射矩阵 v0.2

**文档版本**：v0.2 (Revised & Locked)  
**当前状态**：`N0_LOCKED_READY_FOR_N1`（`APPROVED_BY_OWNER_2026_12_22`）  
**关联任务**：`AISS-NOVICE-WEBSITE-MODE-DESIGN-R1` / `AISS-N0-CLOSEOUT`  
**适用分支**：`rebuild`（唯一主仓 `/Volumes/AISS-Dev/ai-solo-studio`）  
**核心修订**：
1. 逐条读取并严密对齐《网站需求分析模板（完整版）》真实的第 0–15 章标题与核心字段；
2. 纠正向导划分：明确 1–6 步为“需求收集与方案确认”向导，Demo 迭代作为方案确认后的独立实施阶段，彻底消除编号混用；
3. 纠正底层架构引用路径（对齐 `src/core/app/task-controller.ts`、`src/core/task/runner.ts`、`src/core/git/git.ts` 等实际源码）；
4. 明确持久化与版本控制边界：遵循 ADR 0005，明确 `.studio/` 被 Git 忽略，需求草案通过持久化服务管理，冻结版本显式导出至受控文档目录。

---

## 一、 维护者 11 项原始业务需求映射矩阵

| # | 原始需求主题 | 目标体验（新手视角） | 产品功能模块 | 用户责任边界（亲自操作） | AI / 系统责任边界 | 真实底层复用路径（不造第二套轮子） |
|---|---|---|---|---|---|---|
| **1** | **安装与环境** | 下载后开箱即用，自动检查环境，缺什么由系统取得授权后自动安装，新手不碰终端。 | `EnvHealthChecker` + `InstallerWizard` | 1. 批准安装器运行与系统提权弹窗。<br>2. 确认安装路径与磁盘空间。 | 1. 区分 App 自带便携运行环境、额外 AI CLI 与纯云端 API。<br>2. 经授权后内部自动下载与 SHA-256 完整性校验。<br>3. 错误转译为白话与自动恢复。 | 复用 `src/core/env/` 环境体检机制与 `src/core/proc/` 进程调度。 |
| **2** | **AI 接入向导** | 主流 AI 简明开通，默认推荐单一主选；提供真实官方入口；本地防穿透预算提醒；保护存储 Key。 | `AIProviderGuide` + `SecretVault` | 1. 在官方平台注册账号并开通结算。<br>2. 自行设置额度上限并充值。<br>3. 复制填入 Key 并设置本地预算阈值。 | 1. 推荐单一主选，备选折叠。<br>2. 图文指引 3 步申请。<br>3. 真实连通性测试。<br>4. 凭证存入系统受保护存储。<br>5. 本地拦截超额请求（不假冒控制第三方账单）。 | 复用 `src/renderer/SettingsPage.tsx` 与系统 Keychain。 |
| **3** | **需求讨论向导** | 不填 16 页表格，通过 6 步交互向导表达诉求；内部完整沉淀 0–15 章结构化数据与版本。 | `NoviceRequirementsWizard` | 1. 表达建站初衷与核心流程。<br>2. 勾选必须功能（P0）与页面清单。<br>3. 确认第一版边界与排除项。 | 1. 引导式提问，避免技术黑话。<br>2. 编译为 0–15 章结构化规范。<br>3. 经 `PersistenceService` 记录版本快照。 | 复用 `src/core/app/task-controller.ts` 的 `clarifying` 状态机与 `src/core/persistence/`。 |
| **4** | **视觉风格选择** | 提供多种真实可预览的优质网站样例，像看杂志一样挑选，手机/电脑随时切换查看。 | `TemplateGallery` + `VisualPicker` | 1. 浏览精选模板预览。<br>2. 标记“喜欢”或“不喜欢的元素”。<br>3. 确认模板引用的许可授权。 | 1. 筛选合规开源模板（MIT/Apache 2.0）。<br>2. 响应式沙箱预览。<br>3. 提取设计令牌并注入项目。 | 复用现有的沙箱隔离机制与内嵌 Web 视图。 |
| **5** | **方案确认卡** | 施工前看到一份全是白话的方案清单（页面、功能、排除项、风险、预算），确认才开工。 | `BusinessPlanCard` | 1. 仔细阅读业务方案卡。<br>2. 确认预算与高风险授权。<br>3. 点击“确认方案并开工”。 | 1. 业务化转译施工范围。<br>2. 冻结需求版本至受控目录。<br>3. 状态流转至 `approved`。 | 复用 `src/core/app/task-controller.ts` 与 `src/core/policy/` 风险分级。 |
| **6** | **隐藏技术复杂性** | 默认看不到 Git、代码、数据库、NPM 等技术细节；专心关注业务结果，但保留专家入口。 | `SimplifiedNoviceView` (专家区折叠) | 1. 专注于界面、功能、文案的确认。<br>2. 如需深入可主动点击“展开技术细节”。 | 1. 自动选择最佳技术栈。<br>2. 编译与终端输出置于抽屉/后台。<br>3. 机器错误白话转译。 | 复用 `src/core/` 架构与 Electron 渲染进程状态分发。 |
| **7** | **Demo 驱动修改** | 方案确认后进入 Demo 实施；三级 Demo 诚实标明；在页面上点选批注，支持前后真实对比与反悔。 | `InteractiveDemoRunner` + `VisualAnnotationTool` | 1. 体验真实 Demo 并走查流程。<br>2. 在页面元素上点选并留下修改意见。<br>3. 确认前后对比差异或回滚。 | 1. 启动本地开发服务器。<br>2. 捕获 DOM 上下文转化为标准任务。<br>3. 独立 worktree 施工与 Git SHA 追踪。 | 复用 `src/core/git/git.ts` 独立 worktree 机制与 `src/core/task/runner.ts`。 |
| **8** | **双轨阶段验收** | 用户只看页面外观与业务路径；后台自动跑编译、单测、安全、无障碍，不通过绝不宣称可发布。 | `DualTrackAcceptance` | 1. 用户验收：确认视觉样式与业务路径。<br>2. 决定“通过”、“重做”或“暂存”。 | 1. 机器验收：自动跑构建、测试、安全审计。<br>2. 任何机器检查不通过坚决锁定发布按钮并白话解释。 | 复用 `src/core/acceptance/card.ts` 与 `src/core/checks/scripts.ts`。 |
| **9** | **长期维护与更新** | 网站上线后，还能用白话改文案、加页面、修故障，提供独立 worktree 变更与生产一键回退。 | `SiteMaintenanceConsole` + `RollbackManager` | 1. 自然语言提出维护需求。<br>2. 授权生产环境的更新。<br>3. 紧急情况下点击“一键回滚”。 | 1. 独立 worktree 完成修改并验证。<br>2. 保留发布 Tag 与部署镜像快照。<br>3. 分离说明代码、部署与数据库回退。 | 复用 `src/core/git/git.ts` 保存点与回退机制。 |
| **10** | **管理后台与手册** | 若网站有后台，不仅能用，还会基于真实界面自动生成图文操作手册，并对敏感信息进行脱敏。 | `AdminConsole` + `ManualGenerator` | 1. 体验后台登录与内容发布。<br>2. 按照手册走通一次真实业务。 | 1. 提供极简内容管理后台。<br>2. E2E 脚本驱动截取真实界面并加注红框指引，自动脱敏敏感凭证。 | 复用 Playwright 真实 UI 测试管线与 Markdown 文档生成。 |
| **11** | **域名部署与合规** | 提供域名与 DNS 真实状态探测，指导部署至成熟边缘托管，提供中国大陆合规与备案真实指引。 | `DeploymentAssistant` + `ComplianceGuide` | 1. 自行购买并拥有域名所有权。<br>2. 亲自进行实名认证与备案。<br>3. 授权绑定托管平台并支付账单。 | 1. 默认对接成熟边缘平台。<br>2. 真实探测 DNS 与 SSL 状态（不伪造百分比）。<br>3. 提供法定合规清单与指引。 | 复用 `src/core/policy/` 外部操作披露与网络探测模块。 |

---

## 二、 《网站需求分析模板（完整版）》0–15 章精准映射矩阵

将原始模板真实的 16 个章节，映射为新手可见的**六步需求向导（Step 1–6）**，同时在底层完整沉淀结构化数据字段与验收标准：

| 原始模板真实章节名称 | 对应六步向导步骤 | 用户交互界面（UI呈现） | 采集的核心数据项（大白话） | 内部存储字段规范 (JSON Schema) | 对应的验收标准与规则 |
|---|---|---|---|---|---|
| **0. 项目基本信息** | **Step 1：<br>项目初衷与定位** | 输入网站名称、使用者姓名、希望上线的时间范围。 | 网站名字叫什么、谁负责、期望何时用上。 | `meta.projectName`<br>`meta.author`<br>`meta.targetLaunchDate`<br>`meta.specVersion` | 必须非空；版本号自增并记录创建时间。 |
| **1. 项目定位** | **Step 1：<br>项目初衷与定位** | 一句话公式：“这是一个面向【用户】的【类型】，解决【痛点】”。勾选主要目的（展示/获客/卖产品等）。填对标网站。 | 网站给谁用、解决什么事、对比现有做法好在哪、对标案例。 | `positioning.statement`<br>`positioning.targetAudience`<br>`positioning.differentiator`<br>`positioning.primaryObjectives[]`<br>`positioning.benchmarks[]` | 整个需求的锚点，后续所有功能裁剪均以此为基准。 |
| **2. 目标与成功标准** | **Step 1：<br>项目初衷与定位** | 期望达成的数字或具体现象（如上线1个月收到5条留言）。 | 怎么算做好了？写出具体现象或数字。 | `metrics.businessGoal`<br>`metrics.successCriteria[]` | 验收卡中必须可验证，杜绝模糊用语。 |
| **3. 用户角色与使用场景** | **Step 2：<br>角色与核心流程** | 角色卡片：访客、注册用户（如有）、管理员（如有）；主要设备（手机/电脑）。 | 谁会来用这个站？用手机还是电脑？关照什么？ | `roles[].roleName`<br>`roles[].context`<br>`roles[].primaryDevice`<br>`roles[].coreConcerns[]` | 必须覆盖访客；管理角色按需开启；设备适配以此为据。 |
| **4. 核心流程** | **Step 2：<br>角色与核心流程** | 最重要的端到端路径分步走查（进哪页 -> 看什么 -> 点什么 -> 填什么 -> 得什么）。 | 访客进入后最关键的一连串动作是什么。 | `userFlows[].flowId`<br>`userFlows[].steps[].{page, action, result}` | 形成 E2E 自动化测试脚本的主用例。 |
| **5. 功能清单（MVP）** | **Step 3：<br>页面清单与功能边界** | 功能卡片分组：P0（必须有，第一版做）、P1（最好有，后续做）、P2（以后再说）。标注最不可缺少的功能。 | 第一版必须有哪些功能？拿不准的先放低一级。最核心的一个功能是什么？ | `features.p0[]`<br>`features.p1[]`<br>`features.p2[]`<br>`features.mustHaveCoreFeature` | 第一版仅将 P0 纳入施工；代码若越界构建检查报警。 |
| **6. 页面结构** | **Step 3：<br>页面清单与功能边界** | 页面列表勾选与自建；导航栏布局；单页区块划分（顶/中/底放什么、用户能做什么、跳转到哪）。 | 要做哪几个页面？页面上从上到下大致放什么？ | `siteMap.pages[].{name, path, layoutBlocks[], actions[]}`<br>`siteMap.globalNav` | 静态路由配置与页面布局验收的依据。 |
| **12. 明确不做什么** | **Step 3：<br>页面清单与功能边界** | 排除项勾选（不做复杂权限/不做评论点赞/不做多语言/不做支付/不做原生App）。 | 清清楚楚列出第一版坚决不做的事情。 | `scopeBoundary.explicitExclusions[]` | 写入方案确认卡，防止 AI 擅自过度设计。 |
| **8. 视觉与体验** | **Step 4：<br>视觉风格与素材准备** | 模板画廊挑风格；主色调偏好/禁忌；设备适配（手机优先/电脑优先/两者）；已有素材上传与缺项。 | 喜欢什么感觉？用什么颜色？Logo 和图片准备好了吗？ | `visualDesign.themeStyle`<br>`visualDesign.colorPalette`<br>`visualDesign.responsivePriority`<br>`visualDesign.assetsProvided[]`<br>`visualDesign.assetsNeeded[]` | 提取设计令牌；驱动响应式视窗测试基准。 |
| **7. 内容、数据与权限** | **Step 5：<br>数据、约束与上线偏好** | 内容提供方；数据保存需求；个人信息收集声明；权限矩阵（谁能看/谁能改）；AI 交互范围（若涉及）。 | 数据放哪里？谁能改？收不收个人信息？要不要接外部服务？ | `dataGovernance.storageType`<br>`dataGovernance.privacyDataCollected[]`<br>`dataGovernance.permissionsMatrix[]`<br>`dataGovernance.aiServiceLimits` | 驱动安全与隐私检查；敏感信息未加密即阻断发布。 |
| **9. 异常与特殊情况** | **Step 5：<br>数据、约束与上线偏好** | 异常情况处理选择：空数据展示、校验报错提示、加载中状态、提交失败重试、404 页面、防重复提交。 | 没数据时显示什么？网断了怎么提示？表单怎么防重复点？ | `errorHandling.emptyState`<br>`errorHandling.validationFeedback`<br>`errorHandling.notFoundStrategy`<br>`errorHandling.rateLimitAndSpamProtection` | 对应 checks 中的表单健壮性测试与边界测试。 |
| **10. 非功能要求与硬性约束** | **Step 5：<br>数据、约束与上线偏好** | 约束勾选：跨端不乱版、打开速度尽量小于3秒、关键信息零失误、敏感信息加密、定期备份、备案与微信分享。 | 在速度、安全、排版、合规上有哪些硬性要求？ | `constraints.performanceThreshold`<br>`constraints.securityEncryption`<br>`constraints.complianceRequirements[]` | 对应自动化性能检测与安全扫描策略。 |
| **11. 技术栈与部署偏好** | **Step 5：<br>数据、约束与上线偏好** | 托管平台意向（Cloudflare Pages 默认 / 纯静态 ZIP 导出 / 自备服务器）；域名状态（已有 / 待买）；后续自改意愿。 | 网站打算放哪托管？有没有自己的域名？以后打算怎么改？ | `deploymentPrefs.hostingProvider`<br>`deploymentPrefs.domainStatus`<br>`deploymentPrefs.selfEditPreference` | 决定构建产物类型与发布脚本编排路径。 |
| **14. 时间、预算与后续维护** | **Step 5：<br>数据、约束与上线偏好** | 期望上线日期；一次性预算与月度费用预算（域名/服务器/AI）；上线后谁负责维护与备份。 | 打算花多少钱？什么时候用？上线后谁来管？ | `budgetSchedule.targetDate`<br>`budgetSchedule.budgetLimits`<br>`budgetSchedule.maintenanceOwner` | 驱动本地消费限额配置与部署成本核算。 |
| **13. 验收标准** | **Step 6：<br>方案汇总卡与版本冻结** | “当...执行...看到...”标准句式列表；通用交付检查清单（无裂图/无死链/P0全通/文字无错）。 | 怎么证明做出来的网站完全合规可用？ | `acceptanceCriteria.scenarios[].{condition, action, expectedResult}`<br>`acceptanceCriteria.genericChecklist[]` | 直接编译注入为 `AcceptanceCard` 的用户确认项。 |
| **15. 待确认问题与假设记录** | **Step 6：<br>方案汇总卡与版本冻结** | 集中展示未决问题与 AI 假设清单，必须逐项确认或保留为明确假设，不得隐式转为需求。 | 还有哪些事情没想好？AI 帮你想的假设你同意吗？ | `openIssues[].{id, issueOrAssumption, status, conclusion}` | 必须无未决阻断项，方可激活开工按钮。 |

---

## 三、 六步向导与后续实施阶段的严格时序边界

```
【第一阶段：需求收集与方案确认（六步向导）】
Step 1: 初衷与定位 (0, 1, 2 章)
   │
   ▼
Step 2: 角色与流程 (3, 4 章)
   │
   ▼
Step 3: 页面与边界 (5, 6, 12 章)
   │
   ▼
Step 4: 风格与素材 (8 章及 7 章部分)
   │
   ▼
Step 5: 约束与上线 (7, 9, 10, 11, 14 章)
   │
   ▼
Step 6: 汇总与冻结 (13, 15 章) ──► 业务方案卡确认 ──► 冻结 spec.v1.0.json (存入 docs/requirements/)
                                                         │
                                                         ▼
                                       【状态变更】TaskState -> approved
                                                         │
                                                         ▼
【第二阶段：工程实施、三级 Demo 迭代与双轨验收（实施阶段）】
   ├─► Demo 1: 视觉布局稿 (Visual Layout)
   ├─► Demo 2: 交互流程稿 (Interactive Mock)
   ├─► Demo 3: 全功能候选稿 (Feature Ready)
   │      │
   │      ▼
   │   视觉点选批注与前后真实对比 (Visual Annotation & Diff)
   │      │
   │      ▼
   └─► 双轨验收通过 (机器自动化全绿 + 用户业务确认) ──► 【状态变更】TaskState -> saved
                                                               │
                                                               ▼
【第三阶段：受控生产发布（部署阶段）】
Pre-flight 检查 ──► 域名与 DNS 真实探测 ──► 用户二次授权确认 ──► 生产上线 (Tag: release-v1.0)
```

---

## 四、 持久化与正交状态变更规则（遵循 ADR 0005 & ADR 0006）

1. **`.studio/` 的 Git 忽略边界**：
   - 依据 `.gitignore`，`.studio/` 严禁直接提交进 Git 仓库。
   - 需求草案、向导未完成状态、点选标注历史由 `src/core/persistence/`（`RecordStore`）写入 `.studio/records/requirements/` 与 `.studio/events.jsonl`，具备 CAS 乐观并发与崩溃启动对账保障。
2. **需求版本冻结的落盘机制**：
   - 当用户在 Step 6 点击“确认方案并开工”时，系统将已确认的完整需求导出为标准受控文件（如 `docs/requirements/spec.v1.0.json` 与 `docs/requirements/spec.v1.0.md`），该文件属于受控文档目录，正式纳入 Git 版本管理。
3. **四种操作完全正交，绝不连带触发**：
   - **需求修改/版本冻结**：仅更新需求记录与受控文档，**绝不自动合并或覆盖代码主干**；
   - **任务批准 (Approve)**：状态机迁至 `approved`，分配任务并拉起独立 Git worktree；
   - **代码保存 (Save)**：双轨验收全绿后由用户点击保存，通过 Git 将 worktree 分支合并进本地代码分支；
   - **生产发布 (Deploy)**：独立的安全发布行为，需用户二次确认，**绝不因为本地保存就静默发布到互联网**。
