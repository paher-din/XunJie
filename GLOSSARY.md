# 术语表（Glossary）

本表以学生端 Agent 内核收拢计划第 2 节为准，记录当前唯一术语。其他业务的 execution/run 名词不机械替换；Gateway／课程模块已有请求 ID 保留其业务意义。

## Agent 内核

- **场景（Scenario）** — 一类会话的职责、可访问来源与可用能力。学生主页、学生工作区和教师课程对话是三个场景。
- **上下文装配（Context Assembly）** — 一次模型请求实际使用的规则、当前事实、获准材料、会话历史与工具定义。请求记录可核对每一部分进入模型的范围。
- **会话摘要（Conversation Summary）** — 同一会话中已闭合历史的派生证据，带原条目及固定来源。原始会话记录保留，新会话有自己的历史。

- **Session（会话）**：长期对话及其历史。同一 Session 同时最多一个活跃 Turn。Session 身份与业务目录（`agent_session_directory`）长期保留。
- **Turn（回合）**：由用户输入、手动继续或符合条件的后台完成通知启动的一次连续处理，包含一个或多个 Step。终态：`completed` / `stopped` / `interrupted` / `failed`。用户点击“继续”会新建 Turn，不恢复原执行位置。
- **Step（步）**：一次逻辑主模型生成，加上该响应产生的全部 ToolCall。无工具的响应也算一个 Step。不同 Step 串行；整个 Step 结束才接纳 steering 输入。
- **Attempt（尝试）**：实际的主模型调用尝试。失败重试仍归属同一个 Step；只有被选为有效响应的 Attempt 能派发工具。默认每 Step 最多 3 个 Attempt，退避 1s/2s。
- **ToolCall（工具调用）**：主模型响应中的单项调用，具有稳定 `toolCallId`、批次序号、输入、执行模式（foreground/background）和唯一结束结果。单响应最多 8 个 ToolCall；Turn 累计上限 64。
- **ToolResult（工具结果）**：五种结束种类——`completed`（success/error）、`accepted`（后台任务真实受理回执，含 taskId）、`interrupted`、`not_started`、`outcome_unknown`。任务当前状态、取消确认与工具返回种类分开表达。
- **Question（问题）**：绑定 ToolCall 的真实问题及真实答案，是提问能力的业务记录，不再是通用 AgentWait。状态：`pending` / `answered` / `skipped` / `expired` / `closed`。答案持久化先于唤醒；重复提交返回已有回执。
- **通知（Notification）**：任务终态的简短输入记录，带稳定来源、版本及 `notificationId`（由 taskId + 稳定终态版本派生）。它不是旧工具调用的第二个结果。最小字段：`notificationId, sessionId, originTurnId, taskId, taskVersion, terminalStatus, summary, resultRef`。
- **steering（转向输入）**：Turn 活跃时到达的普通新消息，保存后在整个当前 Step 完成后进入上下文；不抢占、不跳过当前批次尚未开始的调用。
- **deferred（延迟输入）**：目标为 stopped/interrupted/failed Turn 但未接纳到 Step 的用户消息，保留原文、顺序、requestId，在下一次新用户输入或手动继续开启新 Turn 时按原顺序一起接纳。

## 空间与账号

- **桌面应用**：师生在电脑上独立安装的循阶入口，支持通过系统应用打开资料和参考网页。
- **浏览器版**：师生从浏览器进入的循阶入口，与桌面应用共用产品界面，独立分发。
- **本机学习空间**：由当前设备承载的个人学习环境，保存本机项目、资料和学习历史。连接学校后可在同一应用中使用课程。

- **学生端（学生空间）**：默认入口。初次启动、未登录或退出学校登录后进入本地学生空间；学校学生账号也在此继续课程任务。
- **教师空间（教师端）**：同一学校账号体系中的教师界面，由账号能力 `course.manage` 决定，不是第二套账号。教师账号登录完成或刷新后自动进入；退出学校登录回到本地学生端。
- **调试学生账号（`_stu`）**：团队开发用学校账号，登录名由对应教师账号加 `_stu` 构成，密码相同、无教师权限、获授全部演示课程；只用于验证学生端，不代表产品角色。

## 任务与归属

- **Task（任务）**：课程执行模块持有的长任务，以稳定 `taskId` 标识，可跨 Step、Turn 存活。Task 持续运行不意味着其发起 ToolCall 仍未返回。
- **originTurnId（来源 Turn）**：任务的来源追踪信息，不是阻止跨 Turn 查询的限制。任务可访问性由身份、任务持有人、所属 Session／工作区、目标环境和教学权限决定。
- **executionMode（执行模式）**：支持长任务工具公开 schema 中的可选字段，缺省 `foreground`，可显式 `background`。不支持的工具传入 background 返回参数错误。注意：参考仓库 DSH 的同名 `executionMode` 指并行/独占，与此处前台/后台业务参数含义不同。
- **宿主级独占 owner（host owner lock）**：对同一 Agent 存储 owner（environment/service/binding）用一条专用 PostgreSQL 连接持有稳定键的 `pg_try_advisory_lock`。未取得锁的进程不运行该存储的 Agent 循环，也不执行启动修复。

## 课程任务与发布

- **CourseTask（课程任务）**：教师课程中拥有稳定 `taskId` 的持续教学单元。任务可以形成多个发布版本，任务设计列表按 `taskId` 保持一行。Agent 内核的长任务继续使用上方 **Task**。
  _Avoid_: 把发布版本或更新草稿建成另一项课程任务
- **教师课程资料库（TeacherCourseLibrary）**：按本机、学校账号和课程隔离的教师资料目录。它包含手动资料及任务已保存或已发布材料在本机的可见投影，不是学校服务器的另一份课程包。
- **UpdateDraft（更新草稿）**：基于某个发布版本继续编辑、尚未发布的课程任务设计。它保存当前可编辑内容，并归属于原 `taskId`。
  _Avoid_: 新任务、新发布版本
- **本机教师草稿（LocalTeacherDraft）**：保存在教师设备 `learning-data` 的权威草稿，包含内容、修订和本机材料原件。保存或预览草稿不把草稿和材料上传学校。
- **Release（发布版本）**：课程任务在某一时点不可变的学生可见快照，包含当时的任务内容、学习清单、材料和 Agent 辅导规则。
  _Avoid_: 当前草稿、可覆盖的发布内容
- **发布包（ReleasePackage）**：教师明确确认发布后才提交给学校的固定版本，包含发布元数据、完整材料、分片和保留引用。学生读取始终绑定发布版本，不读取本机草稿。
- **选入快照（LibrarySelectionSnapshot）**：从教师资料库加入任务时固定下来的名称、来源版本和内容。来源之后改名、移动、替换或删除不会改变已选入任务。
- **内容资源（ContentResource）**：由校验后的 `SHA-256` 与字节长度标识的物理内容。名称、归属、权限、版本和引用各自保留业务身份；同一存储服务内相同字节只保存一份。
- **发布历史**：同一课程任务全部有权查看的发布版本，按发布时间倒序排列，并标出当前发布版本。历史版本以只读方式打开。

## 主页通道与定时任务

- **通道绑定（AssistantChannelBinding）**：本机学生与一个外部账号的对应关系，绑定类型为微信或飞书，并指向一条主页通道会话。凭证只保存在本机学习数据中；一台电脑每种通道同时最多一个绑定。
  _Avoid_: 机器人登录、云账号
- **通道会话（ChannelSession）**：主页助手的一条会话，与某个通道绑定相连。手机发来的文字或图片进入这条会话；助手回复若仍可送达，按原通道推回手机。解绑后会话仍可阅读，但不能继续通过该通道收发。
- **通道栏（ChannelRail）**：主页侧栏普通「置顶」上方的固定通道区域。未绑定过时只有添加入口；绑定后按微信、飞书固定顺序显示，解绑行留在原位表示停用。
- **定时任务（ScheduledTask）**：主页助手的本地任务记录，由说明、时间表或收件箱触发、运行方式、目标会话和运行历史组成。到点后把说明作为用户输入提交给现有会话，不另建一套对话。不是课程 **Task**。
  _Avoid_: Task、提醒、定时器
- **任务运行（ScheduledTaskRun）**：定时任务的一次实际执行记录，包含触发时间、状态和结果。它描述任务的执行，不是 Agent 的 **Turn**。
  _Avoid_: Run、Attempt

## 预算默认值

默认没有 Turn 累计 token、Step 数、ToolCall 数、普通调用时限或硬截止。宿主可设置 Turn 上限，教师端可通过 `teacher-chat.json` 的 `budget` 提供覆盖值。每次模型请求仍检查连接的上下文窗口和输出上限。提问等待保留 24 小时上限。配置累计 token 上限时，压缩等辅助调用也计入用量。

## 取代关系

本表取代旧“逻辑 Run 原位恢复”术语。Run 不再作为与 Turn 并列的 Agent 公共生命周期；详见 [ADR 0004](docs/student-agent-implementation/adr/0004-direct-turn-step-loop.md)。
