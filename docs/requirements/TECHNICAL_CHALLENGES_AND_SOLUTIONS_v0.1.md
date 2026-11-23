# AI Solo Studio — 新手建站模式关键技术难点与可行解决路径 v0.1

**文档版本**：v0.1  
**当前状态**：`DESIGN_READY_FOR_OWNER_REVIEW`  
**任务标识**：`AISS-NOVICE-WEBSITE-MODE-REQUIREMENTS-001`  
**核心导向**：直面工程实现中的深水区，不回避困难，为安装、AI 账单、版权、域名、部署、后台、手册与长期维护提供可落地、经得起考验的技术路径。

---

## 1. 安装器与运行环境自包含 (Installer & Runtime Self-Containment)

### 难点痛点
- 新手用户电脑环境极其复杂：缺乏 Node.js、没有 Git、路径权限混乱、缺少开发工具链。
- 如果在安装过程中要求用户在终端敲 `xcode-select --install` 或配 PATH 环境变量，超过 80% 的新手会直接放弃。
- 操作系统安全门禁（macOS Gatekeeper 阻断、Windows SmartScreen 拦截）造成严重信任障碍。

### 可行解决路径
1. **完全自包含便携运行时（Bundled Portable Toolchain）**：
   - 将精简版 Node.js LTS 运行时、免安装 Git 二进制可执行文件直接打包进 Electron 应用的 `Contents/Resources/bin/`（macOS）或安装目录（Windows）。
   - 内部进程调度（`src/core/proc/`）直接显式调用内置二进制的绝对路径，环境变量完全内部隔离，不污染、不依赖宿主系统的全局 PATH。
2. **正规签名与公证（Code Signing & Notarization）**：
   - macOS 必须配置 Apple Developer ID 签名与 `notarytool` 自动化公证流程；
   - Windows 配置 EV 代码签名证书，消除“未知发布者”风险警告。
3. **分阶段平台交付策略**：
   - 阶段 N1 先聚焦已充分验证的平台（macOS Apple Silicon），做深做透安装器闭环后，再平移扩展至 Windows。

---

## 2. AI 账号申请、API Key 安全与消费防穿透 (AI Onboarding & Billing Protection)

### 难点痛点
- 主流 AI 厂商（OpenAI、Anthropic、Google）的开发者平台对新手极不友好（英文界面、绑定国际信用卡、Token 计费概念抽象）。
- API Key 属于明文高危凭证，若明文保存在前端或项目代码中，极易泄漏并造成巨额账单。
- 新手对“循环提示词可能无休止扣费”存在巨大的恐惧心理。

### 可行解决路径
1. **单一默认推荐 + 图文向导（Single Primary Route）**：
   - 首选推荐支持国内网络且成本极低的官方服务或经过严密合规审核的正规代理渠道，折叠复杂多模型选项。
   - 在应用内提供 1:1 中文截图对照引导（从注册、获取 Key 到粘贴），消除语言与认知壁垒。
2. **凭证隔离与系统钥匙串存储（OS Keychain Vault）**：
   - 使用 Node 原生安全模块或操作系统钥匙串（macOS Keychain / Windows Credential Vault）存储凭证。
   - 绝不将 Key 写入项目目录、Git 提交或日志文件。
3. **本地消费安全阀（Local Budget Cap & Token Metering）**：
   - 在请求拦截器中累计消耗的 Token 数与预估费用（$ 或 ¥）；
   - 提供硬限额功能（例如用户设置“每月最高消耗 ¥30”）：达到 80% 弹窗告警，达到 100% 自动熔断停止外发，杜绝天价账单。

---

## 3. 开源模板版权许可合规与沙箱防护 (Template Licensing & Security Sandboxing)

### 难点痛点
- 网络开源模板鱼龙混杂，部分带有 GPL 等传染性协议，商用存在法律侵权风险；
- 外部模板可能潜藏恶意 NPM 依赖、供应链投毒脚本或挖矿代码；
- 新手无法甄别代码质量与可维护性。

### 可行解决路径
1. **官方预审模板白名单库（Curated & Vetted Gallery）**：
   - 不允许系统直接从外网任意抓取未审查的 Git 仓库；
   - 建立官方审核并维护的模板库（如基于 Astro、Tailwind、Next.js 优质静态样板），严格锁定为宽松商用协议（MIT / Apache 2.0 / BSD）。
   - 固定模板依赖版本的 SHA 哈希，杜绝动态拉取恶意次级依赖。
2. **沙箱构建与静态扫描（Sandboxed Build & Audit）**：
   - 模板解压后，强制在无网络或受限网络的独立 worktree 沙箱中初始化；
   - 自动运行 `npm audit` 与轻量 AST 语法检查，确保无恶意脚本与隐私窃取代码。
3. **明确署名与商用声明**：
   - 在生成的网站源代码及用户界面中，显式展示模板原作者的 Copyright 声明与开源许可文件，保证版权合规。

---

## 4. 自动化构建、托管与零门槛部署 (Zero-Config Deployment)

### 难点痛点
- 传统服务器部署涉及 SSH、Nginx、Linux 运维、防火墙配置，新手完全无法理解。
- 静态网站与动态网站的托管需求差异大。

### 可行解决路径
1. **主推现代化边缘托管平台（Edge / Jamstack Hosting）**：
   - 首选对接 Cloudflare Pages、Vercel 或 Netlify：
     - 提供全球免费 CDN 加速、自动化 HTTPS、抗 DDoS 能力，且对小微站点具有极其慷慨的免费额度。
   - 实现“一键式构建产物推送”：Studio 在本地编译生成静态 HTML/CSS/JS 产物包，通过官方部署 API 或 Git 托管直接推送到边缘平台。
2. **纯静态导出保底方案（Static Export Fallback）**：
   - 支持一键导出“独立可运行的静态资源 ZIP 包”，用户可直接解压上传至任何支持虚拟主机的传统服务器或对象存储（OSS/COS/S3）。

---

## 5. 自定义域名、DNS 自动化体检与国内合规 (Domain, DNS & Compliance)

### 难点痛点
- 域名购买涉及注册商、Nameserver、DNS 解析（A 记录、CNAME 记录）、TTL 等晦涩术语。
- DNS 生效需要全球传播时间（5 分钟至 48 小时不等），新手在此期间会以为“网站做坏了”。
- 中国大陆地区建站存在强制性的工信部 ICP 备案、公安联网备案要求。

### 可行解决路径
1. **DNS 状态自动化探测轮询（Automated DNS Healthcheck）**：
   - 系统生成清晰的“傻瓜式解析指引表”（例如：主机记录填 `@`，记录类型选 `CNAME`，记录值填 `xxx.pages.dev`）。
   - Studio 内置 DNS 查询引擎，后台静默定时查询，以通俗的进度条展示“全球解析生效中（已完成 85%）”，消除新手恐慌。
2. **地区合规分流引导（Compliance Separation）**：
   - 区分国内线路与海外线路：
     - 若用户选择海外/香港节点：无需 ICP 备案，提示快速上线但说明国内部分地区访问延迟；
     - 若用户选择国内服务器：应用内提供《工信部 ICP 备案全流程操作指南》，明确指引用户准备营业执照/身份证、法人核验，并标明预计 7~14 个工作日的法定周期。

---

## 6. 无代码管理后台与数据持久化 (Zero-Maintenance Admin Console)

### 难点痛点
- 传统 CMS（如 WordPress）臃肿、漏洞频发且需维护数据库服务器；
- 过于简单的纯静态页面无法满足用户“偶尔发一篇新闻、修改一个产品价格、查看访客留言”的基本诉求。

### 可行解决路径
1. **基于轻量 Git/文件存储的无头后台（Decoupled Content Layer）**：
   - 内容采用 Markdown / JSON 结构化存储；
   - 用户在 Studio 本地管理后台中新增文章、修改信息时，本质上是由 Studio 自动修改本地文件、提交 Git 并自动触发重构建与部署。
   - 用户完全无需自行维护 MySQL / PostgreSQL 等复杂数据库，真正实现“零运维成本”。
2. **无服务表单服务对接（Serverless Form Handling）**：
   - 访客留言表单通过集成的轻量安全接口（如 Formspree、Cloudflare D1 或自建 Edge Worker）接收，直接转发至用户的个人邮箱或微信服务通知。

---

## 7. 真实场景自动化图文手册生成 (Self-Generated Illustrated Manual)

### 难点痛点
- 人工撰写产品使用手册极其耗时且随着页面改动极易过时；
- 纯文字手册新手看不懂，必须配有清晰的操作截图与红框标注。

### 可行解决路径
1. **基于 Playwright 的无头端到端截图管道（Headless E2E Pipeline）**：
   - 核心验收流程跑通时，借助内置的自动化测试脚本驱动真实无头浏览器，依次模拟以下核心业务路径：
     - `Path A`：管理员进入后台登录；
     - `Path B`：点击“发布新内容”，填写标题正文并点击保存；
     - `Path C`：查看并导出访客留言。
2. **视觉合成与文档渲染**：
   - 脚本在每个关键交互点自动截取 1920x1080 高清视窗图，并在被点击按钮周围自动绘制红框高亮和数字序号；
   - 模板引擎自动生成精美的 HTML / PDF 格式《网站管理与使用操作指南》，随网站发布一并交付给用户。

---

## 8. 长期维护、改动安全与非破坏性版本回滚 (Long-term Maintenance & Revert)

### 难点痛点
- 网站运行数月后，用户提出新需求时可能破坏已有稳定功能；
- 发生改动冲突或错误时，新手无力处理 Git 冲突与发布崩溃。

### 可行解决路径
1. **生产分支强锁定 + 维护任务独立 Worktree**：
   - 线上运行的生产代码锁定在 `main` 分支的指定 Tag；
   - 用户的每一次维护要求（“换张大图”、“更新联系地址”），均自动新建 `maintenance/{date}-{taskId}` 临时 worktree；
   - 修改完成后必须重新生成本地 Demo 并跑通自动化回归测试，待用户验收满意后才合并上线。
2. **一键快照回滚（Instant Disaster Recovery）**：
   - 每次发布在托管平台与本地均打上永久快照点；
   - 发生意外故障时，控制台提供醒目的“🚨 退回上一版”红色按钮，点击后系统调用部署平台的回滚 API，1 分钟内切回上一版本，将生产故障时间降至最低。
