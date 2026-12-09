# 学生端 Agent 设计与实施

本轮面向真实使用中的多种课程，设计长期使用的学生端 Agent 与可装配学习工作区。八个 Wayfinder 主题已形成最终决议，包括统一原生 PostgreSQL、直接重建旧开发模型、完整 Agent 能力及部署组合。数字逻辑 ALU 与 STAT 20 / Flights 是开发交付资料，其活动流程不构成所有课程的限制。当前进入[实施总览](student-agent-implementation-overview.md)，按工作包逐包完整验收；设计定稿不等于实现或验收通过。

当前云端共享数据和部分服务是尽量小的开发协作环境，用于减少成员设备、环境与数据差异造成的调试难以复现；它不决定产品运行拓扑或存储选型。教师仍设计课程运行方案，尽量由学生本地执行。依据见[需求与决策记录 L7](student-agent-decisions.md#开发协作与产品运行边界l7)。

本目录集中保存架构、需求、实施总览、ADR、已有组件规范、Wayfinder 决议，以及研究与验证附件。后续本轮工作包以 GitHub 规范母票为审阅与拆票入口，`specs/` 保留索引及已有实施文档。

2026-11-14 Agent 运行时迁移完成后，WP07/WP08 的交付与验收页保留当时的产品行为、证据和测试名，不能作为当前源码入口。当前包职责、session v2、测试命令和旧开发数据边界分别从[当前架构](student-agent-architecture.md)、[工程入口](engineering-entrypoints.md)及对应包 README 读取。

最终结论从Wayfinder 本地决议索引读取，包含完整决议、后续确认及研究附件入口。讨论与原始确认保留在 [GitHub 决策地图：学生端 Agent 与工作区重新设计](https://github.com/paher-din/XunJie/issues/112)。本地决议索引不复制 Issue 的动态认领或实施状态；实施工作包的边界与 `blocked by` 见总览，具体规范和实施票随后逐包形成。

| 需要了解什么 | 阅读入口 |
| --- | --- |
| 当前 Agent 包职责、session v2、真实普通/工作区会话与部署 | [当前架构](student-agent-architecture.md) · [通用内核](../../packages/agent-runtime/README.md) · [场景与传输](../../packages/agents/README.md) · [模型 Gateway](../../packages/model-gateway/README.md) · [可信宿主](../../packages/product-runtime/README.md) |
| 旧开发 Agent 数据的显式重置 | [部署与数据边界](../deployment.md#旧开发-agent-数据的显式重置)；不属于旧引擎/API 自动兼容 |
| 本轮有哪些工作包、前置依赖和完整验收边界 | [实施总览](student-agent-implementation-overview.md) |
| 目标代码结构、依赖规则及各 WP 同步完成的结构改造 | [代码结构与实施节奏](student-agent-implementation-overview.md#代码结构与实施节奏)；取舍见 [ADR 0003](adr/0003-runtime-entrypoints-and-owned-modules.md) |
| 当前工程入口、测试环境及 #143/#144 接入交接 | [工程入口与 WP01 交接](engineering-entrypoints.md) |
| 直接重建范围、统一 PostgreSQL、STAT 20 / Flights 与实施验收 | [重构、存储与验收方案](references/2026-10-28-rebuild-storage-and-acceptance-proposal.md) |
| SQLite / PostgreSQL 与文件 / S3 资源的事实和代价 | [存储方案官方研究](references/2026-10-28-storage-options-research.md) |
| 原生 PostgreSQL 本机管理与 PGlite 的实际差异 | [本机数据库运行研究](references/2026-10-28-postgres-local-runtime-research.md) |
| 工作包规范、实施票与已交付的选区引用、IP 展示层 | [规范目录与已有交付记录](specs/README.md) |
| 长期目标架构、领域职责与产品流程 | [学生端 Agent 架构](student-agent-architecture.md) |
| 模块、内核、持久运行、部署组合与演进契约 | [总体运行与部署设计](references/2026-10-27-overall-architecture-proposal.md) |
| Agent tools、Skills、MCP、plugin、提示词的覆盖审计与术语口径 | [Agent 设计覆盖审计](references/2026-10-27-agent-design-coverage-audit.md) |
| Agent 定义、工具、Skills/MCP/Plugin、Prompt/上下文/Memory 与交付 | [Agent 能力与质量契约](references/2026-10-27-agent-capabilities-design.md) |
| 默认引导/排队、工具与思考摘要显示、无课程自主学习 | [Agent 交互设计](references/2026-10-27-agent-interaction-design.md) |
| DeepSeek Harness / Pi 的实际新消息介入时点、收尾和无模型探针 | [steering 调度研究](references/2026-10-27-agent-steering-research.md) |
| OpenCode / Claude Code 的工具记录、thinking 和等待状态 | [过程显示研究](references/2026-10-27-agent-progress-display-research.md) |
| 后续开发调试、Prompt 迭代和评估平台选择 | [Langfuse、Phoenix、LangSmith 与 Braintrust 比较](references/2026-10-27-agent-observability-evaluation-research.md) |
| 两平台在 M5 上的功能、界面、资源与独立实例移交实测 | [Phoenix 与 Langfuse 本机试用](references/2026-10-27-observability-local-trial.md) |
| 本机调试、选定案例共享与开源发布边界 | [本机 Phoenix 与调试包协作](references/2026-10-27-agent-evaluation-integration.md) |
| 个人本地、学校与混合部署的产品参照 | [Open WebUI、Dify、Immich 与 Supabase 部署研究](references/2026-10-27-deployment-patterns-research.md) |
| 自有循环、Pi core/durable 与 DeepSeek Harness 的当前事实 | [Agent 内核复用研究](references/2026-10-27-agent-kernel-reuse-research.md) |
| DeepSeek Harness 的 session log、上下文投影、持久屏障与 WP07 取舍 | [Session log 源码研究](references/2026-11-05-harness-session-log-research.md) |
| 内核比较的可复现代码、故障情形与实际结果 | [隔离接入探针](references/probes/2026-10-27-agent-kernel/README.md) |
| Robert 已明确的要求、工程决定与待验证项 | [需求与决策记录](student-agent-decisions.md) |
| 主页与工作区 Agent 的上下文工程实施顺序、接口、两批交付与验收门禁 | [上下文工程实施方案](context-engineering-implementation-plan.md) |
| 提交后生成学生课程画像、整体画像与本机交互偏好 | [学生画像 V1 计划](XunJie_Student_Profile_Plan.md) · [本机配置](#学生画像本机配置) |
| 已确认的学生主动性设置与无扰检测路线、验证方法 | [跨课程主动引导方案](references/2026-10-23-proactive-guidance-proposal.md) |
| 活动恢复、学习证据、学生画像纠正与教师共享边界 | [连续教学方案](references/2026-10-23-continuous-learning-proposal.md) |
| 自动保存、实验输入、固定引用、待发动作与同浏览器恢复 | 工作区交互与状态决议及[可操作原型](../../apps/web/prototypes/workspace-state.README.md) |
| 教师组件库、组件接入、生成内容状态与版本更新 | 课程组件决议、[详细设计](references/2026-10-26-course-tool-host-proposal.md)及[宿主技术研究](references/2026-10-26-course-tool-host-research.md) |
| GitHub 议题、原生依赖与后续会话工作方式 | [Issue tracker](../agents/issue-tracker.md) |
| 教师设计运行方案、本地优先的理由 | [ADR 0001](adr/0001-teacher-owned-course-execution-plan.md) |
| 历史持久 driver 选型、替代方案与维护责任；当前按通用内核包实现 | [ADR 0002](adr/0002-own-teaching-state-and-effect-control.md) |
| 三协议实际端点、SDK 验证与模型连接层选择 | [端点评估与工程判断](references/2026-10-23-model-endpoint-assessment.md) |
| 固定版本 SDK 如何保留原生续接数据 | [SDK 源码调查](references/2026-10-22-model-protocol-sdk-research.md) |
| Agent 如何阅读 PDF，以及循阶的按页读取路线 | [PDF 能力调查](references/2026-10-22-agent-pdf-capabilities-research.md) |
| 项目领域术语 | [CONTEXT.md](../../CONTEXT.md) |
| 最早的产品愿景 | 最初 idea |
| 原聊天中每条用户消息 | [用户原话](references/2026-10-18-user-discussion.md) |
| 原聊天交付的架构附件 | [2026-10-18 架构底稿](references/XunJie_Student_Agent_Architecture_2026-10-18.md) |
| 当前实现差距与关键技术前提 | [架构事实核对](references/2026-10-18-architecture-checks.md) |
| 跨课程执行、教师低门槛准备与首条 ALU 的运行方向 | [本地执行决议](https://github.com/paher-din/XunJie/issues/114#issuecomment-6363162710)及[讨论与实测记录](references/2026-10-23-local-execution-proposal.md) |
| SystemVerilog 浏览器工具链与原生打包的来源核对 | [本地执行技术调查](references/2026-10-23-systemverilog-local-execution-research.md) |
| 浏览器、本机组件与远端执行的早期比较 | [执行位置研究](references/2026-10-18-execution-topology-research.md) |

架构与决策记录随本轮讨论更新。最初 idea、用户原话和架构附件作为来源保留；其中的建议、技术核验声明和落地顺序不自动成为本轮已批准决定。最初 idea 中的教师设计、教学分析和跨学生案例库描述整体愿景，本轮教师端范围以决策记录为准。

本目录的设计状态与代码实现状态分别记录。产品要求、工程选择和具体确认来源已在决策记录中区分；端点、生产恢复、安装、渲染器和性能仍需实测。工程测试、浏览器验收与教学效果分别记录。

## 学生画像本机配置

学生可见画像简写证据，按实际发现展开分析。课程画像按学科问题组织，每个主题简写最能支撑判断的观察，解释学生理解到了哪一步、哪些条件影响判断，以及下一步能验证什么。平台画像的专业版和学生可见版都依次保留「代码实现」「逻辑推理」「验证能力」。在对应章节内分析任务组织、独立推理与迁移、监控与修订、求助与支架的条件和关系。证据不足的固定章节简短说明，有独立证据支持的其他主题可在三节之后补充。一门课程的表现可以形成待新任务验证的线索，稳定或可迁移的判断需要独立情境支撑。

平台分析使用课程画像、课程学习总览和带引用的学习行为。新增日志只提供类别与条目位置。学生可见版由平台专业版改写。

默认的学校课程本机学习模式会保存学习日志及提交范围。工作区 Markdown 文件位于本机运行目录的 `private/learning-logs/<activityId>.md`，由学习数据中的原始 Markdown 条目生成。课程画像和整体画像按学校学生身份读取。交互偏好按本机个人身份保存。

本机为每门课程保存一份课程画像，为该学生保存一份平台画像。每份 Markdown 先放专业版，再放学生可见版。模型仅以已通过校验的专业版为输入生成学生可见版。两部分在同一版本中发布，学生页读取下半部分。已发布文件位于本机 `private/student-profiles/<学生标识>/`，包括 `course-<课程 ID>.md` 和 `platform.md`。

学生 Agent 通过「查看学生课程画像」和「查看学生平台画像」按需读取已发布的学生可见版与专业版。明确要求查看画像时，主页默认查平台画像，课程工作区默认查本课程画像。主页按本机当前绑定的学校学生身份读取，查课程画像时按课程名定位。工具记录保存读取状态和来源，正文在该轮模型上下文中载入，专业版用于选择辅导方式。课程工作区预测前隐藏结果的阶段暂停画像读取和带有该来源的历史上下文。教师端接入留待后续实施。

Profile Management 后端保留平台画像和每门课程的完整发布版本，可读取任一版本并恢复当前辅导版本。恢复使用不可变存储回执记录，下一次新画像发布后自动切回最新发布版。学生页始终读取最新发布版并提供刷新，不展示历史版本或恢复操作；当前辅导版本只影响 Student Agent 和后续画像分析。

本机后端以 `GET /api/learning/student-profile-history?scope=platform` 或 `?scope=course&courseId=<课程 ID>` 读取版本历史，以 `POST /api/learning/student-profile-restore` 提交 `{ "requestId": "<UUID>", "target": { "kind": "platform" } | { "kind": "course", "courseId": "<UUID>" }, "version": 1 }` 恢复当前辅导版本。两类请求都使用当前绑定学校学生的空间、namespace 和 expected-subject，不能跨学生读取或恢复。

在本机循阶进入「设置 → 学生画像」，选择画像分析模型并保存。学生点击「确认提交」后，本机固定提交和学习日志范围，并将固定批次及相关历史材料发送给所选模型分析。学校收件回执与画像分析独立。选项来自已启用、已配置容量的个人 HTTPS 文本连接。原连接的版本发生变化时，需要重新选择并保存；选择「关闭自动分析」可暂停模型调用。

远程分析默认关闭。开发者可用 `GET /api/learning/student-profile-settings` 读取配置，使用同一路径的 `POST` 保存 `{ "requestId": "<UUID>", "model": { "connectionId": "<UUID>", "version": 1 } }`。请求使用正式本机页面的 namespace、个人身份和 `x-xj-space: personal`。`model` 设为 `null` 可关闭两层画像分析。仅在请求显式带 `includePreferences` 时才调整独立的交互偏好分析授权。

本机为画像分配 `本机001` 一类稳定引用标识。学校提交事务仍负责正式提交编号，回执补到本机时不重排画像批次或改变其截止线。升级前的回执保持原样，旧活动在首次产生新日志时开始积累。课程画像先发布，整体画像随后独立发布。任一阶段超限时保留该批次和此前已发布的画像，同一学生身份的后续批次依序等待。

旧版只固定了截止线的提交仍可通过原学校回执恢复。配置请求可附上 `submissionId` 只分析指定提交，此操作不会保存常驻模型设置，也不会运行交互偏好分析。
