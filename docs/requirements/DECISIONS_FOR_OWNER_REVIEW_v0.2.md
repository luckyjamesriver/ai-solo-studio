# AI Solo Studio — 新手建站模式待维护者裁决事项 (DECISIONS_FOR_OWNER_REVIEW) v0.2

**文档版本**：v0.2 (Revised)  
**当前状态**：`AISS_NOVICE_WEBSITE_MODE_V0_2_READY_FOR_OWNER_REVIEW`  
**关联任务**：`AISS-NOVICE-WEBSITE-MODE-DESIGN-R1`  
**提交日期**：2026-11-23  
**状态声明**：以下 5 项关键产品与工程决策已作为**推荐方案**整合进 v0.2 设计中，统一标记为 `RECOMMENDED_PENDING_OWNER_APPROVAL`（推荐待批），**绝对不假冒维护者已经批准**。在维护者正式给出决策裁定前，系统保持纯文档设计就绪状态，不启动任何代码改造。

---

## 裁决项 1：目标操作系统平台的首发优先级

- **当前设计标记**：`RECOMMENDED_PENDING_OWNER_APPROVAL`
- **方案 A (推荐)**：**macOS Apple Silicon 首发，保留 Windows 后续路线**。
  - **推荐理由**：当前主开发机与核心测试环境均为 macOS (Apple Silicon)，沙箱、便携 Node/Git 路径以及 Keychain 凭证存储验证最为充分。先在 macOS 上把 N1–N4 全链路打磨顺畅并建立真实交付闭环，待 N4 完成后，在 N5 或独立阶段专门处理 Windows 签名与路径兼容。
  - **备选方案 B**：**双平台齐发**。N1 同时交付 macOS DMG 与 Windows 安装包，需承担双倍的打包签名证书成本与跨平台路径调试成本。
- **维护者裁决**：[待维护者明确批准/调整]

---

## 裁决项 2：首个交付版本（MVP）的业务边界收敛

- **当前设计标记**：`RECOMMENDED_PENDING_OWNER_APPROVAL`
- **方案 A (推荐)**：**严格收敛首个业务闭环至 N1–N4（纯展示型 + 真实留言表单），保留 N5–N7 长期目标**。
  - **推荐理由**：维护者的 11 项原始需求涵盖了展示、后台、图文手册与未来交易。若首版贪大求全，会严重拖慢交付节奏。将 N1–N4（安装 -> 6步向导 -> 选模板 -> 三级 Demo -> 点选修改 -> 双轨验收 -> 边缘发布 -> 留言表单邮箱直达）作为第一个可交付的商用切片，价值闭环完整且风险最低。N5（后台与手册）、N6（维护监控）、N7（交易与沙箱支付）在产品规划中完整保留，作为后续版本阶段演进。
  - **备选方案 B**：**首版直接包含 N5（后台与手册）**。预估增加 3~4 周开发周期，并需提前引入复杂的无头端到端截图与脱敏管线。
- **维护者裁决**：[待维护者明确批准/调整]

---

## 裁决项 3：默认推荐的 AI 接入通道与展示策略

- **当前设计标记**：`RECOMMENDED_PENDING_OWNER_APPROVAL`
- **方案 A (推荐)**：**单一已验证主选接入，备选高级渠道折叠**。
  - **推荐理由**：新手面对多个模型名词（OpenAI / Anthropic / Gemini / DeepSeek / CLI）会产生强烈的决策阻抗。默认界面推荐 1 个经过充分验证、稳定且成本可控的渠道，提供图文 3 步申请指引，凭证存入系统钥匙串；其余高级或多模型选项放入“高级设置”折叠，既保证新手开箱即用，又满足高阶创作者需求。
  - **备选方案 B**：**平铺所有 AI 选项**。在首次接入界面并列展示 4~5 家厂商卡片，由新手自行选择与承担注册配置成本。
- **维护者裁决**：[待维护者明确批准/调整]

---

## 裁决项 4：首发默认部署托管与域名绑定平台选型

- **当前设计标记**：`RECOMMENDED_PENDING_OWNER_APPROVAL`
- **方案 A (推荐)**：**首期集中打磨单一成熟边缘托管平台（Cloudflare Pages 或 Vercel），兼具纯静态 ZIP 导出保底**。
  - **推荐理由**：传统云服务器（Linux/Nginx/安全组）心智负担过重，且国内服务器强制要求 7~14 天 ICP 备案。首期集中对接全球免费 CDN、自动 HTTPS 证书、支持自定义域名的边缘静态平台，几分钟即可全球上线；同时提供一键导出纯静态资源 ZIP 包，满足自备服务器的高阶用户；中国大陆合规与备案提供独立的真实官方指引文档。
  - **备选方案 B**：**首期直接对接国内云厂商 API（如腾讯云/阿里云轻量应用服务器）**。需要用户购买国内服务器、申请云 API 密钥并处理自动化 SSH 部署，技术与安全复杂度显著上升。
- **维护者裁决**：[待维护者明确批准/调整]

---

## 裁决项 5：新手建站模式与现有专业开发工作台的 UI 关系

- **当前设计标记**：`RECOMMENDED_PENDING_OWNER_APPROVAL`
- **方案 A (推荐)**：**新手建站入口为主，专业工作台抽屉式可折叠，两者共享同一底层状态机**。
  - **推荐理由**：新用户启动默认呈现温馨极简的六步向导卡片，不显示代码、Diff 与终端输出；但在右上角常驻“专业工作台”折叠开关。两个视图完全共享 `src/core/app/task-controller.ts` 的同一套任务与 Git worktree 状态。新手专心做业务，进阶用户或调试时随时可展开查看底层工程实况。
  - **备选方案 B**：**两套完全独立的窗口与工程实例**。新建工程时强制二选一，彼此视图与操作流程彻底隔离。
- **维护者裁决**：[待维护者明确批准/调整]

---

## 总结声明

本任务所有修订文件：
1. `docs/requirements/MATRIX_REQUIREMENTS_TO_FEATURES_v0.2.md`
2. `docs/requirements/PRD_NOVICE_WEBSITE_MODE_v0.2.md`
3. `docs/plans/2026-11-23-novice-website-mode-n0-n7.md`
4. `docs/requirements/TECHNICAL_CHALLENGES_AND_SOLUTIONS_v0.2.md`
5. `docs/requirements/DECISIONS_FOR_OWNER_REVIEW_v0.2.md`
6. `docs/requirements/REVISION_CHANGELOG_R1_v0.2.md`

均已完整更新至 v0.2 并提交于独立文档工作树（`docs/novice-website-mode`）。  
**原开发工作区 `/Users/jamesho/ai-solo-studio-rebuild` 中的 8 个未提交文件完好无损，受到 100% 隔离保护。**  
本任务达到状态 `AISS_NOVICE_WEBSITE_MODE_V0_2_READY_FOR_OWNER_REVIEW`，停止等待维护者裁定，不自动启动新功能代码开发。
