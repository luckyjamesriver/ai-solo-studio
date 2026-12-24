# AI Solo Studio — 新手建站模式分阶段实施计划 (N0–N7) 与验收规范 v0.2

**文档版本**：v0.2 (Revised & Locked; N0–N4 MVP Closeout Archived)  
**当前状态**：`N1_TO_N4_MVP_MERGED_N5_TO_N7_DEFERRED`（Owner 架构裁决 `APPROVED_BY_OWNER_2026_12_22`；N0–N4 首期 MVP 已全量合入 `origin/rebuild` @ `14dddee6b97c3cdd94be9560fda8c9c17668dbc6`；N5–N7 保持未启动规划态）  
**关联任务**：`AISS-NOVICE-WEBSITE-MODE-DESIGN-R1` / `AISS-N0-CLOSEOUT` / `AISS-N4-MVP-CLOSEOUT`  
**实施策略**：首期垂直切片（展示型站点闭环 N1–N4）已按 PR #15–#24 分阶段验收并 Squash 合入主干；N5–N7 保持未启动的长期规划态，待后续立项后再行展开。

---

## 一、 整体实施路线概览 (N0–N7)

```
[N0: 底座稳固门] 现行可信工作台完成闭环（PR #15 Merged）                   [DONE]
       │
       ▼
[N1: 极简接入] 自包含环境体检 + 本地预算保护 + DeepSeek 主选 + 统一通道池   [DONE: PR #16–#18]
       │
       ▼
[N2: 意图对齐] 六步需求向导 + 开源模板画廊 + 业务方案卡冻结 + 入口切换      [DONE: PR #19–#20]
       │
       ▼
[N3: 核心切片] 展示型站点：三级Demo + 点选批注 + 前后对比回滚 + 双轨验收    [DONE: PR #21–#22]
       │
       ▼
[N4: 受控发布] 8项预检 + ZIP导出 + 真实DNS探测 + Cloudflare Pages + 回退    [DONE: PR #23–#24]
       │
       ├──────────────────────────────────────────────────────┐
       │ (首期 MVP 闭环 N1–N4 已合入 14dddee；N5–N7 暂缓未启动) │
       ▼                                                      ▼
[N5: 管理后台] (DEFERRED / 未启动)                 [N6: 长期维护] (DEFERRED / 未启动)
                                                              │
                                                              ▼
                                                   [N7: 交易场景] (DEFERRED / 未启动)
```

---

## 一·五、 N0–N4 首期 MVP 交付归档表（2026-12-24 封板）

- **锁定产品代码基线 SHA**：`14dddee6b97c3cdd94be9560fda8c9c17668dbc6`（Tree SHA `ff0a84268865b824501c62eb7b958b680be4d3f6`，PR #24 Merged）
- **主干 push CI 实证**：Run [`51410803934`](https://github.com/luckyjamesriver/ai-solo-studio/actions/runs/51410803934) 双平台 **4/4 `success`**（`test (macos-latest)` 13m07s、`probes (macos-latest)` 2m14s、`test (ubuntu-latest)` 1m51s、`probes (ubuntu-latest)` 56s；总耗时 13m14s）
- **核心门禁数字**：`window.studio` **98 键**（`preload` 97 `invoke` + `onSaveProgress`）；`guarded` `projectId` 校验 **67 处**；`npm test` **63 passed | 12 skipped, 877 passed | 38 skipped**；`tests/security.test.ts` **69/69**；`tests/design-tokens.test.ts` **3/3**；`probes`（18 文件）**45/45**；`npm run test:e2e` **59/59**。

| 阶段 / 任务 ID | PR 编号 | 合入 SHA（`origin/rebuild`） | 核心交付摘要 |
| :-- | :-- | :-- | :-- |
| `AISS-N0-CLOSEOUT` | PR #15 | `6d059d9896f3dd41af8d89e0a2f40137e5525ca5` | 6 份 v0.2 设计文档无损入干，锁定 5 项 Owner 架构裁决与 N0 退出确认 |
| `AISS-N1A` | PR #16 | `2bd661e62fc67eb4a94fab23cb3b6b7be7b3094c` | 三类运行环境体检（`runtime-tiers.ts`）、本地防穿透预算保护（`budget-guard.ts`）与 IPC 桥接 |
| `AISS-N1B` | PR #17 | `9f6a30c35f11d20533f0d1a5fc8287e4911619d6` | 新手引导页（`NoviceSetupPage.tsx`）、DeepSeek 3 步连接、外链白名单与预算卡片（`BudgetGuardCard.tsx`） |
| `AISS-AI-CHANNEL-UNIFY` | PR #18 | `ee2885328755a785eb83d189d78e04036b108acc` | 物理移除 ChatGPT 独立伴侣视界与旧独立 Claude Key，统一 API + 订阅 CLI 通道池（含 `GeminiCliExecutor`、`ApiThinker`、`SubscriptionCliThinker`） |
| `AISS-N2A-REQ-WIZARD-CORE` | PR #19 | `24d3e4f53934c03bf1af07223e11b5ed410b82cf` | 6 步需求向导契约与 CAS 存储、MIT/Apache-2.0 模板目录、规范冻结导出与入口模式持久化 |
| `AISS-N2B-REQ-WIZARD-UI` | PR #20 | `198424f1b3fbd2e1e3511688e29ac017abd39dd2` | 6 步需求向导界面（`NoviceWizardPage.tsx`）、开源模板画廊（`TemplateGallery.tsx`）、业务方案卡与入口模式切换 |
| `AISS-N3A-DEMO-PIPELINE-CORE` | PR #21 | `04815d1ed2d76e471e934ac49fb1d4c48eebec21` | 三级 Demo 状态机、受控站点脚手架、`127.0.0.1:0` 零逃逸预览服务与双轨验收核心 |
| `AISS-N3B-DEMO-STUDIO-UI` | PR #22 | `8b40c10a8245b7e12ac72570543da78d77857777` | `NoviceDemoPage.tsx`、透明覆盖层点选批注、绑定 Git SHA 的前后对比回滚（`DemoDiffCard.tsx`）与双轨验收卡 |
| `AISS-N4A-PUBLISH-PIPELINE-CORE` | PR #23 | `f954b029542a62060439d60834daf6ada52c6d3a` | 8 项 Pre-flight 预检、确定性 PKZIP 导出、连接级 IP 钉死防 SSRF 三态 DNS/HTTPS 探测、Cloudflare Pages 适配器、`release-v*` Tag 与 `PublishStore` |
| `AISS-N4B-PUBLISH-STUDIO-UI` | PR #24 | `14dddee6b97c3cdd94be9560fda8c9c17668dbc6` | `NovicePublishPage.tsx`、`PublishPreflightCard.tsx`、`DnsProbeCard.tsx`、`RevertTaxonomyCard.tsx` 与 N3B 解锁直达路由（零新增 IPC） |

### 5 项 Owner 架构裁决落地映射（`APPROVED_BY_OWNER_2026_12_22`）

| 裁决项 | 批准方案（方案 A） | `14dddee` 真实落地模块与门禁映射 |
| :-- | :-- | :-- |
| **1. 首发平台** | macOS Apple Silicon 首发，保留 Windows 后续路线 | macOS 本地 + `macos-latest` CI 实跑全量单测、`smoke`、`e2e`（59/59）与 Seatbelt 内核回归；Windows 物理真机登记 `NOT_VERIFIED` |
| **2. MVP 边界** | 首期收敛至 N1–N4（展示型站点 + 真实留言表单边界），N5–N7 暂缓 | PR #16–#24 完整交付 N1–N4 核心与 UI（8 个 N1–N4 专项测试文件 80 用例 + E2E）；N5–N7 零代码实现、明确保持 `DEFERRED` |
| **3. 默认 AI 通道** | DeepSeek（`deepseek-chat`）主选，其余服务商与订阅 CLI 折叠至高级设置 | 复用 `src/core/executor/api/catalog.ts` DeepSeek 预设，由 `NoviceSetupPage.tsx` + `BudgetGuard` 引导 3 步连接；PR #18 统一其余 API 与订阅 CLI 至通道池 |
| **4. 默认边缘托管** | Cloudflare Pages 默认托管 + 纯静态 ZIP 导出保底 + 中国大陆合规指引 | `cloudflare-pages.ts`（硬编码官方基址与 `SecretVault` 加密）+ `static-zip.ts` + `showSaveDialogSafely` + `publish-state.ts`（`COMPLIANCE_ROUTING_GUIDE` / `REVERT_TAXONOMY`） |
| **5. UI 入口关系** | 新手向导主入口 + 右上角可折叠“专业工作台”开关，共享核心状态机 | `entry-mode.ts` + `App.tsx` 持久化切换 `novice` / `pro`，点选批注与发布共享同一 `TaskController`、`RecordStore` 与 Git worktree 状态机 |

### 外部真网与真机未验证边界（`NOT_VERIFIED` 诚实声明）

以下涉及真实外部账号、公网域名/邮件链路或物理目标机的端到端场景均**未在本轮实测**，严格保持 `NOT_VERIFIED`（核心与 UI 均经离线官方协议 mock 与本地临时目录验证，未接触真实账号凭证或消耗外部付费额度）：
1. **Cloudflare Pages 真实账号公网部署与公网回滚**：`NOT_VERIFIED`；
2. **真实域名公网 DNS/HTTPS 生效与外网手机访问、第三方表单网关真实邮件收信**：`NOT_VERIFIED`；
3. **全新 macOS 实机冷装 5 分钟计时与 Windows 物理真机**：`NOT_VERIFIED`。

---

## 二、 阶段详细规划与交付准则

### 阶段 N0：底座稳固门（Foundational Prerequisite Gate） — `COMPLETE` (PR #15)
- **目标**：确保现行 AI Solo Studio 的底层核心能力（`TaskController`、`TaskRunner`、`GitClient`、`AcceptanceCard`、`checks`、`RecordStore`）在真实项目中验证闭环，不带病启动新手上层建设。
- **输入要求**：
  - `src/core/` 单元测试与集成测试全部通过；
  - Git worktree 隔离施工在多轮任务中证明无文件泄漏与冲突；
  - `AcceptanceCard` 真实信号机制（退出码、测试结果、改动集）稳定可靠。
- **交付物**：
  - 底座健康度体检报告与核心基线性能测试数据。
- **退出准则（Exit Criteria）**：
  - 维护者在当前工程主线上亲自跑通一次完整的“任务提出 -> 隔离施工 -> 验收卡核验 -> 保存主干”闭环。
- **N0 退出确认（2026-12-22 已通过并闭环）**：
  - **底座稳固门通过实证**：已由工程治理 G1–G3 全绿基线确认通过并获 Owner 批准闭环——历史治理代码基线 `24d67ec28db20464fa5318c5e0aab1f3ee8d7f51`（Tree SHA `c878d30b428d6a7f651fb52e76c4d535649a07e7`）、运行时基线 Node 26 LTS `e49f7e57d8bd9e5c88aeeea9bc07ed40e1d74e2b`、单测 813 passed / smoke 6/6 / E2E 56/56 / probes 45/45 / 双平台 CI 4/4。
  - **架构裁决锁定**：5 项架构裁决全部批准方案 A（`APPROVED_BY_OWNER_2026_12_22`），PR #15（`6d059d9`）合入闭环。

---

### 阶段 N1：开箱安装与三类 AI 环境接入向导 — `COMPLETE` (PR #16–#18)
- **目标**：解决“新手卡在第一步环境搭建”的问题，提供开箱即用、新手无需打开终端的安装与接入体系。
- **详细交付功能**：
  1. **三类运行环境清晰划分与处理**：
     - **App 自带/基础运行环境**：检测 Node.js / Git / npm 来源、磁盘空间与预览端口可用性，不修改用户宿主 PATH；
     - **额外安装的 AI CLI 适配器**：经统一 AI 通道池管理，支持平台兼容性拦截与 SHA-256 校验，本机订阅 CLI 强制逐项风险确认门禁；
     - **纯云端 API 服务**：默认单一已验证主选接入锁定为 **DeepSeek（`deepseek-chat`，复用主干 `src/core/executor/api/catalog.ts` 已实测配置，国内直连低成本）**，提供 3 步接入指引，凭证存入系统受保护钥匙串（`safeStorage`）；其余 OpenAI / Anthropic / Gemini / 订阅 CLI 折叠至“高级设置”。
  2. **本地防穿透预算保护**：
     - 允许用户设置本地月度调用限额拦截；
     - **诚实提示**：明确告知用户此限额为本地客户端拦截保护，第三方服务最终计费以其官方后台账单为准。
  3. **环境自动化体检**：
     - 诊断磁盘空间、端口占用、安全限制与运行环境就绪状态。
- **交付状态**：PR #16（`2bd661e`）、PR #17（`9f6a30c`）与 PR #18（`ee28853`）已全量合入 `origin/rebuild`（离线单测与 E2E 通过；全新实机冷启计时标 `NOT_VERIFIED`）。

---

### 阶段 N2：六步需求向导、开源模板库与业务方案卡 — `COMPLETE` (PR #19–#20)
- **目标**：让新手无需技术文档也能清晰表达诉求，并从合规优质开源模板中选出心仪风格，完成方案确认与版本冻结。
- **详细交付功能**：
  1. **六步交互式需求向导（Step 1–6）**：
     - Step 1：初衷与定位；Step 2：角色与核心流程；Step 3：页面与功能边界；Step 4：视觉风格与素材；Step 5：约束与上线偏好；Step 6：方案汇总与冻结。
     - 内部经 `RecordStore` 持久化于 `.studio/records/requirements/`。
  2. **合规开源模板画廊（`TemplateGallery`）**：
     - 精选经过许可审核（MIT / Apache-2.0）的开源模板；
     - 标注原作者版权署名；提供桌面端与移动端响应式预览。
  3. **业务方案卡与版本冻结**：
     - 呈现大白话业务清单，包含页面、功能、排除项、风险与通用验收清单；
     - 清空待确认问题与假设清单中的阻断项；
     - 用户点击冻结后，经 `writeWorktreeTextFile` 在 `docs/requirements/` 原子导出 `spec.v1.0.json` 与 `spec.v1.0.md`。
- **交付状态**：PR #19（`24d3e4f`）与 PR #20（`198424f`）已全量合入 `origin/rebuild`（含 `novice` / `pro` 入口模式持久化切换）。

---

### 阶段 N3：核心垂直切片——展示型网站开发、三级 Demo 与视觉批注 — `COMPLETE` (PR #21–#22)
- **目标**：完成第一个端到端的核心体验——页面生成、实时 Demo 查看、在页面上点击提意见、AI 自动修改与前后对比。
- **详细交付功能**：
  1. **三级 Demo 诚实状态定义**：
     - **Demo 1：框架与视觉稿**：静态布局与移动端排版，不承诺真实数据连通；
     - **Demo 2：交互流程稿**：Mock 模拟数据驱动，表单可提交，数据暂存于本地临时内存沙箱；
     - **Demo 3：全功能候选稿**：数据去向明确，自动化测试全绿，待双轨验收。
  2. **视觉点选批注工具**：
     - 在受限 `iframe` 沙箱（`127.0.0.1:0` 零逃逸服务）透明覆盖层上点击定位区域并输入修改意见；
     - 生成标准 `Task` 由 `TaskController` / `TaskRunner` 在独立 worktree 中施工。
  3. **前后真实对比卡（`DemoDiffCard`）**：
     - 严格绑定 Git Commit SHA 与前后快照，支持一键无损回滚。
  4. **双轨阶段验收（`DualTrackAcceptanceCard`）**：
     - 用户确认页面外观与业务路径满意 + 机器后台自动执行构建、单测、A11y 与硬编码密钥扫描；
     - 双轨全绿后解锁发布按钮。
- **交付状态**：PR #21（`04815d1`）与 PR #22（`8b40c10`）已全量合入 `origin/rebuild`。

---

### 阶段 N4：受控发布、域名真实探测与多维回退 — `COMPLETE` (PR #23–#24，外部真网 `NOT_VERIFIED`)
- **目标**：协助新手将做好的展示型网站安全发布到互联网，绑定独立域名，并具备应急回滚能力。
- **详细交付功能**：
  1. **现代边缘托管部署与静态保底**：
     - 首发默认边缘托管平台锁定为 **Cloudflare Pages**（`CloudflarePagesClient` 官方 Direct Upload 与加密凭证管理）；
     - 提供纯静态资源确定性 PKZIP 一键导出保底方案（经主进程 `showSaveDialogSafely` 选路）；提供中国大陆合规与备案真实分流指引。
  2. **域名与 DNS 真实状态探测**：
     - 给出清晰的解析记录指引表（主机记录、记录类型、记录值）；
     - 后台以连接级 IP 钉死（防 SSRF）发起真实 DNS/HTTPS 查询，如实展示三态真实状态，**严禁显示虚假的百分比进度条**。
  3. **多维回退机制（`RevertTaxonomyCard`）**：
     - 明确区分代码版本回退（`release-v*` Git Tag）、托管部署回滚（CDN 上一版本部署）、数据备份恢复与外部业务行为（如已发邮件）的处置差异。
- **交付状态**：PR #23（`f954b02`）与 PR #24（`14dddee`）已全量合入 `origin/rebuild`；离线单测、安全门禁与 E2E 全绿，外部真网公网部署/回滚与真实域名外网表单收信保持 `NOT_VERIFIED`。

---

### 阶段 N5：运营管理后台与真实脱敏图文手册 — `DEFERRED / 未启动规划态`
- **目标**：满足需要自行更新文章或查看访客留言的用户，提供免维护后台与脱敏操作手册。
- **规划功能（未开工）**：
  1. **轻量无代码后台**：基于 Git/Markdown 或轻量存储的后台，支持内容增删改与留言查看。
  2. **自动化脱敏图文手册生成器**：
     - E2E 脚本驱动无头浏览器走通核心业务路径并截取高清界面；
     - **强安全规范**：自动识别并遮蔽测试账号、密码、真实 API 凭据与客户个人信息，生成脱敏的《管理员使用指南.pdf/html》。
- **可验证结果（规划验收场景）**：
  - 新手凭借脱敏图文手册在 3 分钟内登录后台成功发布一篇新文章，并在前台页面实时刷新看到。

---

### 阶段 N6：长期维护控制台与健康监控 — `DEFERRED / 未启动规划态`
- **目标**：网站上线后的长期保障，避免“上线即死”或后续改动损坏生产。
- **规划功能（未开工）**：
  1. **日常维护看板**：展示网站在线率、SSL 证书到期日、未读留言数。
  2. **独立 Worktree 变更沙箱**：线上生产分支锁定，所有维护改动在独立 worktree 中完成，生成临时预览确认后再覆盖生产。
  3. **定期灾备演练**：提供一键导出全量数据与静态归档包。
- **可验证结果（规划验收场景）**：
  - 站点运行后发起一次内容更新，系统走完“独立修改 -> 临时预览 -> 批准 -> 生产热更新”流程，不影响线上流量。

---

### 阶段 N7：真实交易型网站专项 — `DEFERRED / 未启动规划态`
- **目标**：处理涉及资金流的复杂交易型网站（购物车、订单流转、在线支付接入与退款）。
- **规划功能（未开工）**：
  1. **合规支付沙箱集成**：接入 Stripe / 微信支付 / 支付宝官方沙箱，严禁自行存储银行卡敏感数据。
  2. **交易全链路状态机**：待付款 -> 已支付 -> 履约中 -> 已退款。
  3. **高危操作强隔离**：修改价格与真实退款需多重二次确认。
- **可验证结果（规划验收场景）**：
  - 在官方沙箱环境下完成一次真实的模拟信用卡购买，后台生成合法订单并扣减库存，退款流程能正确撤销状态。

---

## 三、 第一条业务验收链路执行规程 (摄影展示站闭环 — 外部真网环节 `NOT_VERIFIED`)

**业务真实性界限**：本场景定位为独立摄影师展示官网，包含摄影画廊、简介、服务价格展示，以及**基于第三方无服务网关（如 Formspree/Cloudflare Worker 邮件转发）的真实留言预约表单**。**必须以摄影师真实邮箱收到预约咨询邮件为验收终点，未经验证前不宣称系统级在线日历预约成功**（当前软件链路已在本地 mock/E2E 闭环，Step 1 冷装实机、Step 6 真实外网收信与 Step 8 公网真实部署为 `NOT_VERIFIED`）。

| 步骤 | 操作者 | 具体操作行为 | 预期判定准则（Pass Criteria） |
|---|---|---|---|
| **Step 1** | 非技术新手 | 双击打开 macOS DMG 安装包，首次启动。 | 快速启动，自带运行环境自闭环，自动体检全绿，展示欢迎卡片。 |
| **Step 2** | 非技术新手 | 点击“连接 AI”，按照向导填入 API Key，设置本地消费限额，点击“测试”。 | 真实连通测试通过，提示“连接成功，响应正常”，进入主向导。 |
| **Step 3** | 非技术新手 | 点击“开始建网站”，完成 6 步向导（作品展示/暗黑极简风格/配置留言接收邮箱）。 | 渲染出双端模板样式，生成包含 4 个页面的业务方案卡，清空待确认阻断项。 |
| **Step 4** | 非技术新手 | 审阅方案卡，点击“确认制作”。 | 后台受控文档落盘规范，底层在独立 Git 分支构建，界面展示实时进度。 |
| **Step 5** | 非技术新手 | 体验 Demo 1（视觉稿），在首页主图批注“改成‘光影瞬间摄影馆’”，确认修改。 | AI 自动修改完成并在页面体现；前后真实对比卡展示渲染差异，Git SHA 明确可追溯。 |
| **Step 6** | 非技术新手 | 体验 Demo 2（交互稿）与 Demo 3（候选稿），在联系页面填写真实测试留言。 | 页面提示提交成功，摄影师真实邮箱在 1 分钟内收到包含留言内容的邮件。 |
| **Step 7** | 系统自动化 | 运行机器验收门禁（构建、单测、代码安全扫描、无障碍检测）。 | 全部检查通过，双轨验收卡点亮“可以发布”。 |
| **Step 8** | 非技术新手 | 点击“发布上线”，选定边缘托管平台，阅读确认提示并二次批准。 | 成功部署至公网，真实探测 DNS 与 SSL 通过，手机端实际打开完全正常。 |

---

## 四、 五项关键架构裁决状态（APPROVED_BY_OWNER_2026_12_22 / N1–N4 已落地）

以下 5 项架构裁决已于 2026-12-22 经 Owner 与 CONTROL 正式批准锁定（全部采纳方案 A），并已在 N1–N4 首期 MVP（PR #16–#24，`14dddee`）中落地：
1. **平台首发优先级**：`APPROVED_BY_OWNER_2026_12_22` — **macOS Apple Silicon 首发**，保留 Windows 后续路线；
2. **首版业务边界**：`APPROVED_BY_OWNER_2026_12_22` — 首个业务闭环严格收敛至 **N1–N4**（纯展示型网站 + 真实留言表单），N5–N7 保留为后续未启动阶段；
3. **默认 AI 通道**：`APPROVED_BY_OWNER_2026_12_22` — 单一已验证主选接入锁定为 **DeepSeek（`deepseek-chat`，复用主干 `src/core/executor/api/catalog.ts` 已实测配置，国内直连低成本）**，其余 OpenAI / Anthropic / Gemini / 订阅 CLI 折叠至“高级设置”；
4. **默认部署托管**：`APPROVED_BY_OWNER_2026_12_22` — 首发默认边缘托管平台锁定为 **Cloudflare Pages**，兼具纯静态资源 ZIP 一键导出保底及中国大陆合规与备案指引；
5. **UI 入口关系**：`APPROVED_BY_OWNER_2026_12_22` — 新手六步向导为主入口，右上角常驻可折叠“专业工作台”开关，共享同一 `src/core/app/task-controller.ts` 与 Git worktree 状态机。
