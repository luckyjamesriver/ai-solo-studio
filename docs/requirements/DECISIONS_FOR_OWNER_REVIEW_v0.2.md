# AI Solo Studio — 新手建站模式待维护者裁决事项 (DECISIONS_FOR_OWNER_REVIEW) v0.2

**文档版本**：v0.2 (Revised & Locked)  
**当前状态**：`N0_LOCKED_READY_FOR_N1`（`APPROVED_BY_OWNER_2026_12_22`）  
**关联任务**：`AISS-NOVICE-WEBSITE-MODE-DESIGN-R1` / `AISS-N0-CLOSEOUT`  
**提交日期**：2026-11-23  
**裁决批准日期**：2026-12-22  
**状态声明**：以下 5 项关键产品与工程决策已于 **2026-12-22** 经 Owner 与 CONTROL 正式拍板批准（全部采纳方案 A），统一更新为 `APPROVED_BY_OWNER_2026_12_22`。N0 架构决策门禁已闭环锁定（`N0_LOCKED_READY_FOR_N1`），正式具备进入 **N1（极简接入与自包含环境）** 的条件。

---

## 裁决项 1：目标操作系统平台的首发优先级

- **当前设计标记**：`APPROVED_BY_OWNER_2026_12_22`
- **方案 A (已批准)**：**macOS Apple Silicon 首发，保留 Windows 后续路线**。
  - **推荐理由**：当前主开发机与核心测试环境均为 macOS (Apple Silicon)，沙箱、便携 Node/Git 路径以及 Keychain 凭证存储验证最为充分。先在 macOS 上把 N1–N4 全链路打磨顺畅并建立真实交付闭环，待 N4 完成后，在 N5 或独立阶段专门处理 Windows 签名与路径兼容。
  - **备选方案 B**：**双平台齐发**。N1 同时交付 macOS DMG 与 Windows 安装包，需承担双倍的打包签名证书成本与跨平台路径调试成本。
- **维护者裁决**：**已批准方案 A（2026-12-22）** — **macOS Apple Silicon 首发**，保留 Windows 后续路线。

---

## 裁决项 2：首个交付版本（MVP）的业务边界收敛

- **当前设计标记**：`APPROVED_BY_OWNER_2026_12_22`
- **方案 A (已批准)**：**严格收敛首个业务闭环至 N1–N4（纯展示型网站 + 真实留言表单），保留 N5–N7 长期目标**。
  - **推荐理由**：维护者的 11 项原始需求涵盖了展示、后台、图文手册与未来交易。若首版贪大求全，会严重拖慢交付节奏。将 N1–N4（安装 -> 6步向导 -> 选模板 -> 三级 Demo -> 点选修改 -> 双轨验收 -> 边缘发布 -> 留言表单邮箱直达）作为第一个可交付的商用切片，价值闭环完整且风险最低。N5（后台与手册）、N6（维护监控）、N7（交易与沙箱支付）在产品规划中完整保留，作为后续版本阶段演进。
  - **备选方案 B**：**首版直接包含 N5（后台与手册）**。预估增加 3~4 周开发周期，并需提前引入复杂的无头端到端截图与脱敏管线。
- **维护者裁决**：**已批准方案 A（2026-12-22）** — 首个业务闭环严格收敛至 **N1–N4**（纯展示型网站 + 真实留言表单），N5–N7 保留为后续阶段。

---

## 裁决项 3：默认推荐的 AI 接入通道与展示策略

- **当前设计标记**：`APPROVED_BY_OWNER_2026_12_22`
- **方案 A (已批准)**：**单一已验证主选接入锁定为 DeepSeek（`deepseek-chat`，复用主干 `src/core/executor/api/catalog.ts` 已实测配置，国内直连低成本），其余 OpenAI / Anthropic / Gemini / 订阅 CLI 折叠至“高级设置”**。
  - **推荐理由**：新手面对多个模型名词（OpenAI / Anthropic / Gemini / DeepSeek / CLI）会产生强烈的决策阻抗。默认界面推荐 1 个经过充分验证、国内直连且成本可控的主选渠道（DeepSeek `deepseek-chat`），提供图文 3 步申请指引，凭证存入系统钥匙串；其余高级或多模型选项放入“高级设置”折叠，既保证新手开箱即用，又满足高阶创作者需求。
  - **备选方案 B**：**平铺所有 AI 选项**。在首次接入界面并列展示 4~5 家厂商卡片，由新手自行选择与承担注册配置成本。
- **维护者裁决**：**已批准方案 A（2026-12-22）** — 单一已验证主选接入锁定为 **DeepSeek（`deepseek-chat`，复用主干 `src/core/executor/api/catalog.ts` 已实测配置，国内直连低成本）**，其余 OpenAI / Anthropic / Gemini / 订阅 CLI 折叠至“高级设置”。

---

## 裁决项 4：首发默认部署托管与域名绑定平台选型

- **当前设计标记**：`APPROVED_BY_OWNER_2026_12_22`
- **方案 A (已批准)**：**首发默认边缘托管平台锁定为 Cloudflare Pages，兼具纯静态资源 ZIP 一键导出保底及中国大陆合规与备案指引**。
  - **推荐理由**：传统云服务器（Linux/Nginx/安全组）心智负担过重，且国内服务器强制要求 7~14 天 ICP 备案。首期集中对接全球免费 CDN、自动 HTTPS 证书、支持自定义域名的 Cloudflare Pages，几分钟即可全球上线；同时提供一键导出纯静态资源 ZIP 包，满足自备服务器的高阶用户；中国大陆合规与备案提供独立的真实官方指引文档。
  - **备选方案 B**：**首期直接对接国内云厂商 API（如腾讯云/阿里云轻量应用服务器）**。需要用户购买国内服务器、申请云 API 密钥并处理自动化 SSH 部署，技术与安全复杂度显著上升。
- **维护者裁决**：**已批准方案 A（2026-12-22）** — 首发默认边缘托管平台锁定为 **Cloudflare Pages**，兼具纯静态资源 ZIP 一键导出保底及中国大陆合规与备案指引。

---

## 裁决项 5：新手建站模式与现有专业开发工作台的 UI 关系

- **当前设计标记**：`APPROVED_BY_OWNER_2026_12_22`
- **方案 A (已批准)**：**新手六步向导为主入口，右上角常驻可折叠“专业工作台”开关，共享同一 `src/core/app/task-controller.ts` 与 Git worktree 状态机**。
  - **推荐理由**：新用户启动默认呈现温馨极简的六步向导卡片，不显示代码、Diff 与终端输出；但在右上角常驻“专业工作台”折叠开关。两个视图完全共享 `src/core/app/task-controller.ts` 的同一套任务与 Git worktree 状态。新手专心做业务，进阶用户或调试时随时可展开查看底层工程实况。
  - **备选方案 B**：**两套完全独立的窗口与工程实例**。新建工程时强制二选一，彼此视图与操作流程彻底隔离。
- **维护者裁决**：**已批准方案 A（2026-12-22）** — 新手六步向导为主入口，右上角常驻可折叠“专业工作台”开关，共享同一 `src/core/app/task-controller.ts` 与 Git worktree 状态机。

---

## 总结声明

本任务所有修订文件：
1. `docs/requirements/MATRIX_REQUIREMENTS_TO_FEATURES_v0.2.md`
2. `docs/requirements/PRD_NOVICE_WEBSITE_MODE_v0.2.md`
3. `docs/plans/2026-11-23-novice-website-mode-n0-n7.md`
4. `docs/requirements/TECHNICAL_CHALLENGES_AND_SOLUTIONS_v0.2.md`
5. `docs/requirements/DECISIONS_FOR_OWNER_REVIEW_v0.2.md`
6. `docs/requirements/REVISION_CHANGELOG_R1_v0.2.md`

均已完整更新并合入唯一主仓 `/Volumes/AISS-Dev/ai-solo-studio` 的主干分支 `rebuild`。  
全部 5 项架构裁决已于 2026-12-22 获 Owner 与 CONTROL 正式批准锁定（`APPROVED_BY_OWNER_2026_12_22`），状态更新为 `N0_LOCKED_READY_FOR_N1`，下一阶段正式进入 **N1（极简接入与自包含环境）**。
