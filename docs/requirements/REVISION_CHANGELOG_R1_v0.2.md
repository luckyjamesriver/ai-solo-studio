# AI Solo Studio — 新手建站模式设计修订对照表 (R1 / v0.2)

**文档版本**：v0.2 (Revised & Locked)  
**当前状态**：`N0_LOCKED_READY_FOR_N1`（`APPROVED_BY_OWNER_2026_12_22`）  
**关联任务**：`AISS-NOVICE-WEBSITE-MODE-DESIGN-R1` / `AISS-N0-CLOSEOUT`  
**对比基准**：Commit `9060b98` (v0.1) -> Commit Current (v0.2)  
**依据**：维护者 11 项原始需求、ChatGPT 评审意见、《网站需求分析模板（完整版）》0–15 章、ADR 0005/0006 与项目实际源码。

---

## 逐项修订对比与处置清单

| # | ChatGPT 评审 / 维护者提出的问题 | 问题依据与根因分析 | v0.2 实际修改结果 | 涉及文件 | 仍待维护者裁决之处 |
|---|---|---|---|---|---|
| **1** | **需求映射章节错位与字段粗糙** | v0.1 文档中对《网站需求分析模板（完整版）》引用凭记忆缩写，章节标题不准（如缺少“明确不做什么”、“项目定位公式”），字段未规范化。 | 重新逐行读取《网站需求分析模板（完整版）》真实的 0–15 章标题与内容，在映射矩阵中 1:1 建立采集字段、JSON Schema 字段与验收标准的映射。 | `MATRIX_REQUIREMENTS_TO_FEATURES_v0.2.md`<br>`PRD_NOVICE_WEBSITE_MODE_v0.2.md` | 无（已 100% 精确对齐真实模板）。 |
| **2** | **向导与 Demo 阶段时序混乱** | v0.1 将向导与 Demo 混写，出现“Step F 为 Demo 迭代”的混乱编号，模糊了需求确认与工程实施的界限。 | 彻底统一时序：明确 Step 1–6 为“需求收集与方案确认”向导；方案卡确认并冻结版本后，才进入 N3“三级 Demo 渐进开发与视觉批注”实施阶段。 | `MATRIX_REQUIREMENTS_TO_FEATURES_v0.2.md`<br>`PRD_NOVICE_WEBSITE_MODE_v0.2.md`<br>`2026-11-23-novice-website-mode-n0-n7.md` | 无（概念边界已完全理顺）。 |
| **3** | **源码路径与架构引用不准确** | v0.1 误写了 `src/core/task/task-controller.ts` 与 `src/core/git/worktree.ts` 等不存在的路径。 | 核实实际源码目录，全面纠正为真实路径：`src/core/app/task-controller.ts`、`src/core/task/runner.ts`、`src/core/git/git.ts`、`src/core/acceptance/card.ts`、`src/core/checks/scripts.ts`。 | 全套文档 | 无（已与工程源码真实结构一致）。 |
| **4** | **持久化与 Git 忽略边界错误假设** | v0.1 假设 `.studio/` 文件会自动进入 Git；未遵循 ADR 0005 与 ADR 0006。 | 依据 `.gitignore` 明确 `.studio/` 绝不入 Git；草案通过 `src/core/persistence/`（`RecordStore`）管理；冻结版本显式导出至 `docs/requirements/` 纳入 Git；明确需求冻结、任务批准、代码保存与生产发布四者正交。 | `PRD_NOVICE_WEBSITE_MODE_v0.2.md`<br>`MATRIX_REQUIREMENTS_TO_FEATURES_v0.2.md` | 无（严格遵循 ADR 0005 规范）。 |
| **5** | **N1 安装体系不完整** | v0.1 对环境缺失如何免终端处理缺乏具体规范，未区分运行环境类型。 | 细化三类环境：App 自带便携运行环境（精简 Node/Git 免配）、额外 AI CLI（内部沙箱下载 + 强制 SHA-256 校验 + 失败回滚 + 不支持平台阻断）、纯云端 API（钥匙串存储），全流程新手不碰终端。 | `PRD_NOVICE_WEBSITE_MODE_v0.2.md`<br>`2026-11-23-novice-website-mode-n0-n7.md`<br>`TECHNICAL_CHALLENGES_AND_SOLUTIONS_v0.2.md` | 已于 2026-12-22 裁定批准 macOS Apple Silicon 首发（见裁决项 1）。 |
| **6** | **Demo 真实性与虚假预约承诺** | v0.1 在摄影站案例中未经验证便宣称预约成功，Demo 等级缺乏数据去向界限。 | 明确三级 Demo：视觉稿（静态排版无真实数据）、交互稿（Mock 驱动）、候选稿（真实数据去向）；摄影站明确区分纯展示、真实第三方留言邮件表单与在线预约日历，表单以摄影师真实邮箱收到测试邮件为验收标准。 | `PRD_NOVICE_WEBSITE_MODE_v0.2.md`<br>`2026-11-23-novice-website-mode-n0-n7.md` | 无（已杜绝虚假业务承诺）。 |
| **7** | **过度承诺与未经测量的固定时间** | v0.1 出现了“40秒完成”、“3分钟就绪”等未经测量的固定时间断言；未说明本地消费限额与第三方账单的差异。 | 彻底删除固定时间断言；明确本地消费限额为客户端请求拦截保护，第三方账单以官方后台为准；删除捏造的“DNS 85% 进度条”，展示真实探测状态；分别说明代码、部署、数据与外部行为多维回退。 | `PRD_NOVICE_WEBSITE_MODE_v0.2.md`<br>`TECHNICAL_CHALLENGES_AND_SOLUTIONS_v0.2.md` | 无（已去伪存真）。 |
| **8** | **管理后台手册截图存在隐私泄露风险** | v0.1 提出自动截图生成图文手册，但未考虑测试账号、真实凭证与客户个人信息泄漏。 | 增加强安全脱敏机制：E2E 截图渲染管线中强制内置脱敏遮蔽策略，自动遮蔽测试账号、密码、API 凭证与客户敏感明文。 | `PRD_NOVICE_WEBSITE_MODE_v0.2.md`<br>`TECHNICAL_CHALLENGES_AND_SOLUTIONS_v0.2.md` | 无（安全红线已固化）。 |
| **9** | **五项建议方案状态未决却疑似批准** | v0.1 的表述容易被误读为维护者已批准这些选项。 | v0.2 初稿在全套文档中以“推荐待批”标记并陈述备选方案；2026-12-22 经 Owner 与 CONTROL 正式拍板，全套文档统一更新为 `APPROVED_BY_OWNER_2026_12_22` / `N0_LOCKED_READY_FOR_N1`。 | `DECISIONS_FOR_OWNER_REVIEW_v0.2.md`<br>全套文档 | 无（5 项决策已全部批准锁定）。 |

---

## 五项架构裁决锁定汇总（APPROVED_BY_OWNER_2026_12_22）

1. **平台优先级**：已批准方案 A — **macOS Apple Silicon 首发**，保留 Windows 后续路线。
2. **首版边界**：已批准方案 A — 首个业务闭环严格收敛至 **N1–N4**（纯展示型网站 + 真实留言表单），N5–N7 保留为后续阶段。
3. **默认 AI 通道**：已批准方案 A — 单一已验证主选接入锁定为 **DeepSeek（`deepseek-chat`，复用主干 `src/core/executor/api/catalog.ts` 已实测配置，国内直连低成本）**，其余 OpenAI / Anthropic / Gemini / 订阅 CLI 折叠至“高级设置”。
4. **默认边缘托管**：已批准方案 A — 首发默认边缘托管平台锁定为 **Cloudflare Pages**，兼具纯静态资源 ZIP 一键导出保底及中国大陆合规与备案指引。
5. **UI 入口关系**：已批准方案 A — 新手六步向导为主入口，右上角常驻可折叠“专业工作台”开关，共享同一 `src/core/app/task-controller.ts` 与 Git worktree 状态机。
