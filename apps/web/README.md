# 循阶 · 师生共用 Web（XunJie `apps/web`）

正式工作区新增按固定课程发布装入组件的宿主，材料标注样例复用可靠工作区状态；不经过旧课程演示路由。隔离边界、保留消费者、实际 UI 前后截图及 Mac 待验项见 WP03 #169 交付记录。

XunJie 主仓库的师生共用 Web 工程。旧版准备夹具（`dev:prep`）、`/#/task/*` 路由及其浏览器用例已移除；下文涉及它们的历史说明只记录当时的取舍。首次内容由设计仓库 `XunJie_Design` 的固定提交导入，
来源版本、文件映射、许可与后续同步办法见 [IMPORT_SOURCE.md](IMPORT_SOURCE.md)。

本轮开发以负责人当前要求与根 [AGENTS.md](../../AGENTS.md) 为准。下方既有实现说明供核对代码与运行方式；历史任务记录已归档，停止作为需求、授权与验收依据。
设计仓库的说明只作为 UI 来源参考（见下方「设计参考」），其中与主仓库冲突的业务描述不继承为契约。

页面、组件、样式或交互修改前先读根目录 [DESIGN.md](../../DESIGN.md)，遵循其中的视觉与交互规则，复用原有组件；缺真实数据时按实际可用字段呈现，不另写一套简化 UI。

## 学生端性能验收

使用 `npm run check:performance -w @xunjie/web` 构建并检查普通 Web 与产品 Web 的完整首屏静态依赖图。产品入口 JavaScript 限制为 350 KiB gzip，兼容旧教学入口的普通 Web 为 400 KiB gzip，首屏 CSS 含按需字体声明限制为 82 KiB gzip（原样式预算 80 KiB，加上分片字体声明的 2 KiB）；常用核心字库限制为 64 KiB，产品角色的主图与底图合计限制为 64 KiB。字体分片不得以 data URL 塞入首屏 CSS。工作区、模型设置、Agent 空页和 Monaco 不得进入首屏依赖图。这些是本项目的构建预算，不替代浏览器实测。

浏览器验收使用桌面 Chrome 和生产构建，记录 CPU、网络与缓存条件。学生端目标是点击反馈 ≤ 100ms、回访缓存内容 ≤ 200ms、首次页面切换主要内容在 300–500ms 内出现；正常桌面首次打开争取约 1 秒、尽量不超过 1.5 秒。在 4× CPU、100ms 延迟、10Mbps 下载、关闭缓存条件下，首页、Agent 空页、设置和普通会话的冷启动 LCP 目标 ≤ 1.5 秒，CLS ≤ 0.1。另行记录正文出现、模型可选和输入可用时间，不能用标题已绘制代替整页就绪；实验室交互采样不等同于线上用户的第 75 百分位 INP。[Core Web Vitals](https://web.dev/articles/vitals) 的通用良好阈值不是本产品“极速”的验收目标。覆盖首页、学校／个人列表、设置各标签、历史对话和工作区往返，长对话使用至少 500 条明确标注的合成消息，核对滚动、输入焦点与历史访问。性能测试不能发起真实模型调用或改写已有作品。

列表与已核对的活动元数据按命名空间及空间主体隔离，在 30 秒内复用，刷新和身份变化会更新边界，活动状态写入同时更新元数据缓存；实际操作仍由原服务核对资格。首次进入会话时，正文读取与活动元数据、页面模块并行，挂载时共享未完成或刚完成一秒内的读取；会话轮询不受列表的 30 秒缓存影响。Agent 输入与模型选择不等待角色模块，角色插槽预留尺寸。打开设置时预热个人设置模块，但不挂载未访问的面板或提前读取其业务数据；模型供应商列表无需等待较慢的检查历史返回即可展示。对话快照仅用于回显，最多保留 24 个读取条目，不能替代可靠作品与草稿仓库。展示轮询等待前次读取完成；文档不可见或活动被设置遮住时暂停，回到页面立即核对。Agent 有活动任务时每 1.5 秒读取，空闲时每 5 秒读取，发送与操作变化会立即唤醒；后台执行和可靠保存不受展示轮询暂停影响。

## 正式产品入口与后续 WP

本机产品、学校网页及混合连接共用 [`product/LearningApp.tsx`](src/product/LearningApp.tsx)，普通 Web 的默认入口与产品包 `build:runtime` 都装配这一个应用。`runtime/` 只保留启动装配和 `?diagnostics=1` 辅助诊断，不再承载独立学习页面。正式产品消费 `/api/learning/*` 的空间身份、活动、课程发布、作品、问题草稿与 session v2 接口；不会在请求失败时回退演示课程或旧 Session。

| 位置 | 当前职责与后续接入 |
| --- | --- |
| [`components/ShellFrame.tsx`](src/components/ShellFrame.tsx)、[`ProductShell`](src/components/ProductShell.tsx) | 从原 AppShell 抽出的共享外壳、品牌、导航轨道、主题与焦点；以新空间身份与实际可用能力驱动。新导航在此增补。 |
| [`product/ProductHome.tsx`](src/product/ProductHome.tsx)、[`ProductShell`](src/components/ProductShell.tsx) | 复用旧版看板与课程卡，按学校／个人空间呈现课程和自主活动。缺少学习统计时保留看板空态，不补演示进度；学校连接与个人模型配置集中在设置页。 |
| [`product/ProductAgent.tsx`](src/product/ProductAgent.tsx)、[`SessionConversation.tsx`](src/product/SessionConversation.tsx)、[`agent-sessions.ts`](src/product/agent-sessions.ts) | 普通首问建立个人 session，不创建 activity。沿原 requestId 核对接纳回执；历史、新建、重命名、置顶、归档和删除接入现有侧栏。 |
| [`product/ActivityPage.tsx`](src/product/ActivityPage.tsx)、[`PersonalProjectPlan.tsx`](src/product/PersonalProjectPlan.tsx) | 保留目标／材料、`CenterToolArea`、文件条与问题面板；真实 activity 使用独立 workspace session。个人项目的 title/goal/stages 来自 project 读取接口，在原布局显示任务清单。 |
| [`product/ActivityWorkspace.tsx`](src/product/ActivityWorkspace.tsx)、[`FileTabs`](src/components/workspace/FileTabs.tsx) | 稳定对象身份上的创建、编辑、改名、删除和同名重建；复用 Monaco、原文投影和选区交互。 |
| [`product/ActivityReferences.tsx`](src/product/ActivityReferences.tsx)、[`ActivityActions`](src/product/ActivityActions.tsx) | 维护可靠作品、固定引用和问题草稿。workspace 输入直接以 v2 accept 保存固定 `context.action`，receiver 沿已保存 session owner 的原身份；不再先调用旧 question intent dispatch。 |
| [`reliable-workspace`](src/reliable-workspace/README.md) | 工作区作品、草稿、引用与动作的持久状态权威；本机保护、冲突、离开与恢复调用其公开接口。普通 session 首问另有持久 outbox，接纳未知时先 query 原 request，避免重复输入。 |

活动地址使用 `?space=<key>&activity=<id>`，课程选择使用 `course` 查询参数。浏览器前进／后退与页面导航同样先完成离开保护；保护失败留在原活动并提供复制、导出。退出与空间切换继续核对原身份，异步结果按视图代次隔离。新产品没有手动保存、确认／冻结前置操作或常态保存状态。

侧栏普通对话使用 `?view=agent&session=<id>`，始终以本机 personal identity 调用 `/api/learning/agent-sessions` 并携带 `x-xj-agent-contract: 2`；工作区使用真实 activity 的独立 session，可属于学校身份。切页不停止后台运行，回到页面继续读取当前 conversation 并按消息身份稳定合并增量。输入待发编辑、移除、steering、停止、继续与提问回应使用 v2 操作；snapshot 仅是独立调试接口。

资料统一走 `/agent-sessions/:sessionId/materials/*` 和 `pdf/*`；会话技能从 `/agent-sessions/:sessionId/skills` 读取或选择，全局 `/skills` 只管理个人库。真实工具成功返回的 workspace 投影使用现有 MessageTaskCard，创建后刷新 CourseTiles；个人项目标题可由真实 project 内容补全。个人资料与学习看板只展示已有身份及统计事实。以上是源码接线说明，真实 host、浏览器与跨连接验收须单独报告。

WP07 #198 将普通 Web（含非 prep 开发模式）的 `/#/agent`、`/#/agent/:conversationId` 接入同一个 `LearningApp`：有正式 `space` / `activity` 查询参数时读取原活动，否则显示学习空间首页，由已有活动或新学习目标进入同一讨论面板。从旧任务、设置等 hash 路由站内进入 Agent 时，先退出旧路由并保留 URL 外层查询参数，再打开正式学习空间；不嵌套第二个工作区。旧个人聊天 ID 不转换为活动 ID，也不重发旧问题、迁写旧历史或回退 `/api/agent/*`、`student_help`。旧 `AgentPage` 曾由显式 `dev:prep` 保留作隔离演示参考，该入口已随夹具移除。保留的旧消费者、后续迁移归属和验证边界见 #198 旧消费者清单。

后续 WP 在上述外壳、页面与工作区对应位置新增或替换能力，完成所属模块公开接口的真实接线，并清理被替代的实现。教学交付（WP12）接当前活动操作；不再建立另一套正式学习页。仍被旧执行／教师路径使用的组件和 API 由对应 WP 替换时移除。

WP04 的正式 ALU 单次实验已接入同一活动页、作品和组件工具区，复用可靠编辑、公共执行、固定结果及资源保留。课程包见 [ALU 导入说明](../../components/alu-experiment/README.md)，实际 Windows 产品包/普通 Web、离线运行、双标签及界面对照见 #192 本机交付；Mac 和独立学校 HTTPS 验收边界单独记录。

WP06 #164 已在同一外壳加入“模型设置”（`?settings=models`），通过 `PersonalModelSettings` / 纯展示 `ModelTab` 消费独立模型 owner：管理本人连接，保存前或保存后进行有限 Chat 文本检查，查询原检查及取消。普通正式 Web 和独立产品包使用同一实现。检查成功不验证图像/工具/strict schema，也不启用真实 Agent；模型未配置不阻止活动、作品和问题草稿。协议、凭据及恢复边界见[模型连接模块](../../packages/model-gateway/README.md)。旧设置控制器显式使用 `LegacyModelTab`，不与正式配置双写或相互回退。

正式交付执行 `npm run build:runtime -w @xunjie/web` 与 `npm run package:product -- --platform <目标平台>`，后者提供真实宿主与同源 API；单独运行 Vite 默认页只提供前端，须由产品宿主提供 `/api/learning`。组件实屏通过 `npm run dev -w @xunjie/web` 的 `/ui-catalog.html` 查看。新界面与证据见 #159 实施与验收。

开发新版界面时，先停止已有本机产品服务，再用 Node 24.21.0 从仓库根执行 `npm run dev:product`。该命令沿用已有本机环境和地址，在同一入口提供真实 API 与当前工作树的前端源码；保存修改后刷新页面即可看到，无需打包。它不会读取安装记录里的旧前端产物；源码桌面版也校验该入口确由当前 checkout 提供后才打开。按 Ctrl+C 停止服务并保留数据；`-- --root <目录>` 可指定其他已安装的本机环境。

## 尚未替换的教学与执行入口

以下说明仅适用于 [`LegacyApp.tsx`](src/LegacyApp.tsx) 的既有执行、设置与教师消费方，以及旧的 Agent 预览页面；它们保留原业务模型，不能作为 WP02 正式首页、数据恢复或后续 WP 的新接入路径。普通 Web 仅对 `/#/teacher` 等既有链接保留过渡路由，`/#/task/*` 已移除；产品独立包不装配这些旧业务。下述原确认、快照、Session 和演示看板均不进入新的默认产品链路。

教师工作台复用此工程与设计系统。真实入口 `/#/teacher` 使用现有登录与任教课程授权，接通材料、原生蓝图编辑/检查、三角色预览、确认分配、固定提交审阅、正式反馈及修订、修订许可和后续项目复制；学生在原任务页的“提交与反馈”中明确提交并主动消费许可。真实材料按既有后端限额 256 KiB 导入，权限默认关闭。操作结果未知时保留原字节与幂等键，通过“核对原教师操作”读取原回执。

教师“工作台设置 → 模型”（`/#/teacher/settings/model`）直接复用学生模型设置页：供应商、API Key、模型能力/上下文/最大输出、默认模型、思考强度、连接测试和个人启停均使用当前教师账号的后台配置。Key 留空保留原值，服务端读取仅返回脱敏状态，不与学生账号共享。开发教师预览不加载真实配置；教师项目设计的模型预算仍由原宿主开关控制。

这些能力要求显式启用复核的 41 表教学宿主；本地全栈由 [tools/xj-dev](../../tools/xj-dev/README.md) 启动，教师工作台从该环境的 `/#/teacher` 进入。教师模型预算保持关闭，项目从真实已确认范例进行手工设计。开发专用 `/#/teacher/preview` 仍提供隔离交互预览，示例数据不进入正式构建，也不补齐真实请求失败。

真实项目设计页新增“AI 协助设计”：新项目可请求项目候选或完整建议，已保存草稿可请求允许字段内的局部建议或样例量规试评。只选择获准教师设计用途的材料段落；试评样例另须教师明确确认。根候选采纳为新草稿时保留已选课程配置，已有草稿采纳产生新 revision；文字目标与量规建议仍须教师建立正式关联、保存并检查。任务可以取消、刷新后读取及按原请求核对；人工修改后旧候选保留对照但不能覆盖。该入口消费真实 API，未配置 provider 或预算时显示实际拒绝，不回退示例。provider/预算接线以当前本地环境的实际配置为准，本地源码完成不表示真实模型已调用。

## 既有教学宿主与开发预览

团队演示和共用任务各自启动本地全栈，由同一进程提供页面、API 和数据库。姓名、课程名、项目显示标题来自 Session 与分配的后端资料，缺字段时保留原 ID/Activity 标题。

代码区支持 C/头文件、Verilog/SystemVerilog 的语法高亮。已有确认实例的当前草稿在输入停顿后自动做静态检查，错误显示波浪线，悬停可读消息；下方“编辑检查”可展开问题列表。新文件或文件生命周期变更先“确认保存”一次，之后修改草稿无需再次保存即可检查。暂停过程采集、尝试不可编辑或限定检查期间停止自动检查；检查故障不阻断编辑保存，检查完成不等于课程验收通过。

正常自动检查需要教学后端与专用 VM 的诊断通道；参考 编辑器交付记录。浏览器专项为 `e2e/editorDiagnostics.spec.ts` / `editorHighlight.spec.ts`；真实 HTTPS/SQLite/VM 专项为 `editorDiagnosticsService.spec.ts`，显式指定 `XUNJIE_E2E_SERVICE_NODE` 与 `XUNJIE_E2E_DIAGNOSTICS_CONFIG`（已有本机宿主配置的路径，只读复用 SSH 设置）。执行身份需显式指定时使用 `XUNJIE_E2E_SERVICE_USER`，其取值与材料由负责人私下交接。缺条件的 skip 不计通过；该专项仅创建独立合成账号/项目，不操作现有学习会话。

使用仓库固定的 Node 24.21.0；本机默认 Node 更高时，把该版本的可执行目录放到 `PATH` 前面，机器专有路径不写进仓库。
依赖由仓库根 npm workspace 和唯一的 `package-lock.json` 管理；Web 通过公开导出使用 `@xunjie/contracts`，不需要设计仓库的本地 checkout。
从仓库根执行：

```sh
npm ci
npm run dev -w @xunjie/web       # http://127.0.0.1:5180，组件实屏 /ui-catalog.html
npm run typecheck               # 公共契约、后端与 Web 类型检查
npm run build                   # 依次构建公共契约、后端、Web
npm test                        # 各工程本地回归；外部环境专项另列
npm run test:e2e -w @xunjie/web  # Playwright 浏览器验收
```

开发入口在启动 Vite 前自动构建公共契约，干净安装后可直接预览。
运行单个 Web 测试可用 `npm test -w @xunjie/web -- --run <测试路径>`；应先构建公共契约，或先运行上述开发/根构建入口。
生产产物不包含准备 fixture。更多构建、测试分组和后续包接入见[工程入口](../../docs/student-agent-implementation/engineering-entrypoints.md)。

`test:e2e` 直接以 `dist-runtime` 与原生 PostgreSQL 启动产品运行时，不再拉起 Vite 服务。
数据库路径默认从桌面端安装目录探测，也可用 `XUNJIE_PRODUCT_POSTGRES_BIN` 显式指定；版本取自该发行版本身。
缺少原生 PostgreSQL 时用例整体 skip 并打印警告，不计通过；`XUNJIE_E2E_REQUIRE=1` 时直接失败，推送闸门用的就是这个模式。

| 命令 | 范围 | 说明 |
| --- | --- | --- |
| `npm test` | Vitest（Node 环境） | 导入来源规则、原文保真、冻结回执与摘要/Core 输入/公开结果；fixture HTTP 验证会话/权限/双键/拒绝原子性/持久读取与快照 |
| `npm run test:e2e` | Playwright（Chromium） | 以 `dist-runtime` 与原生 PostgreSQL 启动产品运行时，断言正式界面的宽度、主题、键盘焦点、课程流转与恢复路径 |

`test:e2e` 不拉起 Vite；每个用例自建临时数据库与端口。首次使用需安装浏览器：`npx playwright install chromium`。

`e2e/productUi.spec.ts` 串行跑正式产品界面；每个用例自建临时数据库与端口，失败现场随
Playwright 输出保留。提交候选跑完整 `npm run test:e2e`，专项通过和全量通过分别记录。

推送闸门在 `.githooks/pre-push`：`npm ci` 的 prepare 阶段把 `core.hooksPath` 指向 `.githooks`，
推送涉及产品可见路径时自动跑一遍产品验收，其余推送直接放行。远程 CI 不跑浏览器验收，
`scripts/check-e2e-surface.mjs` 只守住「验收必须打构建产物、不得再有第二套界面入口」这条不变式。

## 已准备的本机真实 C / HDL 入口

仍保留的专用执行 VM 准备工具见 [tools/i0-hdl](../../tools/i0-hdl/README.md)；本地全栈开发统一使用 [tools/xj-dev](../../tools/xj-dev/README.md)。从实际 Assignment 深链进入原登录页面；只有获准的 `execution.kind=hdl_board` 使用真实 HDL 分支。构建引用确认快照，装载引用成功 Build；板卡和有限 Trace 只展示原节点返回的四态信号与时间。普通 C 保留 Core/历史入口。

课程首页将同一学生、同一课程中标题、活动正文、材料、帮助政策和执行配置均相同的多次分配显示为一个任务入口；不同内容仍分别显示。重复分配的原深链及作品记录保持可访问。本次 ALU 列表去重与验证见 任务记录。

先检查并构建，再装载到虚拟板，才能操作按钮和开关。板卡旁显示禁用原因及已确认输入；推进周期必须是1～5000000的整数。会话结束后可显式“重新装载已构建设计”，状态不确定时使用“读取板卡状态”。输入确认而输出不变时，检查已装载HDL是否使用该输入；未绑定的按钮/复位不可操作。全板修复与验证见本轮记录。

本批固定源码、原始结果、正常 Chrome 截图、真实模型展示及失败记录见 逐项回交。这些是开发隔离合成验证，真人及完整产品验收另计。

## 设计参考

设计系统已接收到主仓库；其余来源说明按固定提交查阅：

- 设计系统与 UI 修改规范：[DESIGN.md](../../DESIGN.md)
- 首页 / 课程任务 / 工作区：[docs/home-design.md](https://github.com/wubq511/XunJie_Design/blob/a9bb1dd016489d3e60e0b45933e440296c1194d8/docs/home-design.md)
- Agent 对话页：[docs/agent-page-design.md](https://github.com/wubq511/XunJie_Design/blob/a9bb1dd016489d3e60e0b45933e440296c1194d8/docs/agent-page-design.md)
- 设置页信息架构：[docs/settings-design.md](https://github.com/wubq511/XunJie_Design/blob/a9bb1dd016489d3e60e0b45933e440296c1194d8/docs/settings-design.md)
- 前端技术选型：[docs/frontend-architecture.md](https://github.com/wubq511/XunJie_Design/blob/a9bb1dd016489d3e60e0b45933e440296c1194d8/docs/frontend-architecture.md)
- 领域词汇：[CONTEXT.md](https://github.com/wubq511/XunJie_Design/blob/a9bb1dd016489d3e60e0b45933e440296c1194d8/CONTEXT.md)
- 品牌资产：[docs/brand-assets/xunjie-logo/README.md](https://github.com/wubq511/XunJie_Design/blob/a9bb1dd016489d3e60e0b45933e440296c1194d8/docs/brand-assets/xunjie-logo/README.md)
- IP 动作精修：[docs/research/brand-ip/motion-refinement/README.md](https://github.com/wubq511/XunJie_Design/blob/a9bb1dd016489d3e60e0b45933e440296c1194d8/docs/research/brand-ip/motion-refinement/README.md)
- IP 道具修正：[docs/research/brand-ip/props-refinement/README.md](https://github.com/wubq511/XunJie_Design/blob/a9bb1dd016489d3e60e0b45933e440296c1194d8/docs/research/brand-ip/props-refinement/README.md)

源码注释里出现的 `docs/xxx.md`、`docs/prototypes/xxx` 等相对路径都是**设计仓库**的路径，
基准是上面这个固定提交；它们不是本仓库的失效链接，也没有随导入复制过来。其中桌面宿主、
匿名本地使用、自动引导、能力百分比等描述与主仓库基线冲突，不作为正式契约继承。

图标库的来源、许可与补绘说明见 [packages/ui/src/icons/ATTRIBUTION.md](../../packages/ui/src/icons/ATTRIBUTION.md)；
字体许可正文见 [public/fonts/OFL.txt](public/fonts/OFL.txt)。

## 技术选择

| 领域 | 采用 | 说明 |
| --- | --- | --- |
| 界面 | React 19 + TypeScript + Vite 7 | 导入来源 |
| 路由 | React Router（hash） | 导入来源；静态资源加载无需服务端路由回退 |
| 异步数据 | TanStack Query + 本地接口适配 | 导入来源，驱动演示数据层 |
| 弹层 | Radix Dialog | 导入来源 |
| 样式 | CSS 语义令牌 + 普通样式表 | 导入来源；无 Tailwind |
| 验证 | Vitest（规则）+ Playwright（浏览器） | Vitest 是导入来源；Playwright 由 I0_UI_01 引入 |
| I0-A 传输 | 自写窄 HTTP 客户端（`src/workspace/`） | 只消费可序列化契约投影，不导入服务端模块 |

编辑器路线见客户端约束 §4：02 在本工程内使用
`monaco-editor@0.57.0`（已安装并精确锁定），不另起前端工程、不退回静态代码行。

## 旧教学宿主的个人模型配置与独立聊天

本节记录旧宿主与个人聊天实现，不能作为 #198 正式 Agent 的当前说明。正式 Agent 已由上述 `LearningApp` 的 session v2 普通对话与工作区对话承载；旧聊天页面只在显式准备模式展示。旧设置和教师模型消费者仍在使用的共享服务继续保留，完整清单见 #198 旧消费者清单。

新版正常宿主提供个人模型 API。登录后进入「设置 → 模型」，添加公网 HTTPS 的 OpenAI 兼容 Base URL、API Key 和准确的模型 ID，选择默认模型并启用。界面等待服务端保存成功才生效；重新打开只显示 Key 是否已保存与掩码，浏览器不持久保存明文 Key。连接测试由服务端读取供应商模型列表，不等同于付费生成验证。

同账号页面会同步已确认的模型选择；切回页面时重新读取。发送同时核对发起页的配置版本；若其他页面已改动配置，先刷新选择并保留原问题，由本人核对后重新发送，不自动换模型或档位。

独立对话生成中刷新会读取并接回原回合；连接中断时保留原问题与已收到正文，通过“核对原回合”继续接收，接纳回包丢失时沿原幂等键核对。停止或失败后排队问题仍可显式发送。复制操作只在剪贴板实际成功后显示“已复制”。

首页点击吉祥物或旁边的提问气泡，输入后按 Enter 或点发送会直接进入独立 Agent 对话页；原问题先在对话中显示，服务端接纳后地址更新为原会话。连接中断时在该页核对原回合，不在首页等待整条回复完成。

在独立对话中明确询问本人课程任务时，服务端会按当前登录账号读取真实分配及固定活动公开标题，交给本轮模型回答；普通闲聊不把任务清单发给模型。与课程首页一致，同课程中公开活动内容、材料、帮助政策和执行配置相同的历史分配只算一个可见任务，优先链接开放的分配；原分配、作品和深链仍保留。现有数据只有分配开放/暂停状态，没有任务完成标记，因此 Agent 应列出可见任务并说明完成状态未知，不能把它们直接称为未完成。读取失败会保留错误，不回退演示任务。回复成功落定且明确提到一项本人任务时，正文下显示任务卡；点击「进入任务」打开对应分配的工作区，工作区会重新核验权限。回复涉及多项、同名但内容不同的任务或部分清单时，不显示猜测的卡片；卡片不显示不存在的进度和截止时间。实现与验证见任务上下文记录、任务卡接线和可见任务口径修复。

工作区辅导窗口随视口放大，可用“展开阅读”切换大窗口；Enter发送，Shift+Enter换行，收起保留草稿。问答沿原Job关联排列，来源与教学历史可展开查看；向上阅读时不会自动拉回底部，可点“回到最新消息”。工作区显示真实生成进度，并在原政策与版本检查后交付完整回答。

项目内辅导和独立 Agent 页下一次发送使用本人已确认的模型、low/high/max、上下文窗口及最大输出配置；独立聊天支持真实流式正文、停止、继续、重新生成与编辑重发。思考强度按供应商协议发送，未指定则沿供应商默认。切换页面会请求停止原回合，原始历史保留，模型失败不回退演示回复。两处个人调用均不设总思考时限，收到保活、推理或正文会续期，仅连续600秒完全无网络活动才结束；每回合一次调用，不自动重试。项目辅导保留原帮助政策和投递守卫，非个人通道沿原限制。没有实际用量时保持未知。

独立 Agent 页可选择或拖入PNG、JPEG、GIF、WebP图片，支持只发图片。选择声明支持图片的模型后，显式发送会将原图内容与问题一起保存到本人会话并发送给该供应商；刷新、编辑问题和重试保留原图，历史缩略图可下载。每张内联图片最多32 MiB，整个请求（包含历史图片和base64编码）最多48 MiB；DeepSeek还沿其官方尺寸/数量限制。超限、格式错误或模型不支持时明确失败，不悄悄丢图或自动改模型。视频/PDF仍仅是能力声明，本轮不支持其附件发送；项目内辅导继续使用文字及原受信上下文。

普通 `npm run dev` 仍需同源真实 `/api`；它不自带正常后端。准备模式继续使用明确的隔离演示，不发送 Key 或模型请求。部署时要同步新版 `apps/server` 服务端、学生构建产物及对应宿主工具；仅刷新浏览器或拉取源码不会替换现有部署副本。

标准受控配置可选添加 `personalModels` 对象，字段为绝对路径 `directory` 和布尔值 `callsEnabled`；未指定时使用课程数据库同目录下的 `personal-agent`。此目录受限、位于源码外，含获准四表的 `personal-agent.sqlite` 与 `credentials.key`。二者需一起受控备份，不能把数据库或主密钥提交进仓库。原课程库不迁移；停用调用保留配置和历史。具体授权、API 与验证见本轮任务。
