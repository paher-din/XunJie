# 开发协作工具：Agent 操作、复现包与产品隔离

更新：2026-12-04。状态：`tools/xj-dev` 提供本地全栈、显式环境删除、复现包与本地基线。开发者通过 Agent 使用这些工具；普通用户产品安装不依赖它们。上层说明见[开发协作环境](development-collaboration.md)。

## 新 Agent 的工具入口

项目统一入口为 [xunjie-development Skill](../skills/xunjie-development/SKILL.md)。新成员只需调用 `$xunjie-development`，Agent 先检查已有配置、依赖和环境，再补齐并介绍一次；后续按当前任务直接执行。只读咨询不初始化。Skill 主文只做判断，首次流程和日常操作分别按需进入 references，不要求成员预读文档或找命令。本节及工具 README 维护工具事实，参数以当前源码和命令帮助为准。

| 当前工具 | 如何找到用法与前置条件 | 能做什么、不能据此声称什么 |
| --- | --- | --- |
| 组件实屏：`npm run dev -w @xunjie/web` 后访问 `/ui-catalog.html` | 在仓库根执行 `npm ci`，统一使用根锁文件；使用项目要求的 Node 24。见 [根 package.json](../package.json)、[Web package.json](../apps/web/package.json)、[运行说明](../apps/web/README.md) | 使用隔离合成数据，不是正式产品入口；旧版准备夹具已移除 |
| 正式产品开发预览：`npm run dev:product` | 仓库根执行；沿用已有本机环境的地址和数据，同源提供当前 checkout 的正式前端与真实 API | 正式产品界面开发入口；不读取安装记录里的旧前端产物 |
| 真实前端开发：`npm run dev -w @xunjie/web` | 在仓库根运行；核对 [Vite 配置](../apps/web/vite.config.ts) 的来源与 API 接线 | 当前只启动前端，源码尚无 API 代理；单独启动此命令不能宣称已有可用后端 |
| 后端构建/启动：`npm run build`、`npm start -w @xunjie/server` | 在仓库根安装和构建，构建包含公共契约；使用 [后端 package.json](../apps/server/package.json) 声明的精确 Node 版本，核对[启动入口](../apps/server/server/main.ts)的业务配置条件 | 普通无业务配置启动仅提供基础健康服务；完整课程服务需要明确的配置与初始化数据，不能把进程启动或健康响应当作本地课程环境已准备好 |
| `xj-dev` 开发 CLI | [tools/xj-dev README](../tools/xj-dev/README.md)；`node tools/xj-dev/xj-dev.mjs --help` | doctor/up/status/down/delete、repro、baseline；独立数据、固定基线与单一 HTTPS 入口 |

以上 npm 命令的工作目录均为仓库根。根 `npm run typecheck`、`npm run build`、`npm test` 是 workspace 的统一检查入口；不再分别安装 Web 和后端依赖或维护 app 锁文件。公共 wire 契约经 `@xunjie/contracts` 的公开导出使用，浏览器导出及传递依赖不含 Node 专属库；内部 schema、repository 和权限投影留在后端，viewmodel 留在 Web。测试分组、环境标志及后续运行安装与存储接入见[工程交接](student-agent-implementation/engineering-entrypoints.md)。

完整检查使用 `npm run verify`，与 CI 共用公共契约浏览器检查、文档链接检查及工程回归；原始输出增量写入 `.verification/`。使用 RTK 时运行 `rtk bypass npm run verify`，以便实时看到阶段进度；日志定位和单项检查见[工程交接](student-agent-implementation/engineering-entrypoints.md#安装构建与测试)。

工具 README 随实现放在 `tools/xj-dev/README.md`，按已交付能力逐项更新；现阶段不创建空目录或假入口。让未参与设计的 Agent 通过根规范和 Skill，能回答“现在能用什么、命令怎么调用、数据在哪里、失败怎么办”，并完成一条已实现流程，才算说明交付完成。

## Agent 调试包的操作入口

负责人于 2026-10-27 要求将选定调用、案例与评估结果的分享过程加入 Skill。沿用 [xunjie-development](../skills/xunjie-development/SKILL.md)，在[Agent 调试包参考](../skills/xunjie-development/references/agent-debugging.md)维护发送、接收、导入和重跑流程。后续 Agent 开发与案例回归会持续使用该分支，关键是避免把平台查看、文件下载与真实复现混为完成。

当前工具事实：`xj-repro/1` 业务复现已实现；纯 Agent 调试包的采集、受限包类型扩展和 Phoenix 导入仍待实现。Skill 先核对当前能力，缺口存在时交付可读材料和明确状态，不生成不可执行命令。包内容与共享设计只在[接入设计](student-agent-implementation/references/2026-10-27-agent-evaluation-integration.md#分享的具体形式与交接步骤)维护。

## 安装与发现

Skill 的 Git 源码在 `skills/xunjie-development/`。这不是 Codex 文档列出的仓库发现路径；Codex 从当前目录向上到仓库根扫描 `.agents/skills`，支持跟随 Skill 目录软链。团队在每个 checkout 的 `.agents/skills/xunjie-development` 建立指向真实源目录的发现入口；当前 `.gitignore` 忽略 `/.agents/skills/`，因此 clone 或新建工作树后需由 Agent 检查安装，不能假定链接随 Git 自动出现。上述扫描与软链支持已核对 [OpenAI 官方技能文档](https://learn.chatgpt.com/docs/build-skills)。

由 Agent 在确认的仓库根操作，先检查入口是否存在以及目标是否正确，保留未知文件和其他 Skill；仅入口缺失时创建：

```sh
# macOS / POSIX：目录软链的相对目标以 .agents/skills/ 为基准
mkdir -p .agents/skills
ln -s ../../skills/xunjie-development .agents/skills/xunjie-development
```

```powershell
# Windows：本机目录 junction，目标取实际绝对路径；已有入口不覆盖
New-Item -ItemType Directory -Path .agents\skills -Force | Out-Null
$skillTarget = (Resolve-Path skills\xunjie-development).Path
New-Item -ItemType Junction -Path .agents\skills\xunjie-development -Target $skillTarget
```

PowerShell 的 `Junction` 用法见 [Microsoft New-Item 文档](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.management/new-item?view=powershell-5.1)。junction 是本项目的 Windows 安装方案，不能仅凭文件可读就声称当前 Codex 版本已发现；必须在该宿主的技能列表/选择器确认 `xunjie-development` 并实际调用。若链接受系统限制，由 Agent 按该宿主支持的方式安装完整 Skill 目录并维护同步；不是让成员复制主文。官方说明变更可自动发现，未出现时重启 Codex；重启本身不算发现验收。

安装后核对 `SKILL.md`、references 可读，且入口的真实路径等于源目录。仓库文档链接从真实 `skills/xunjie-development/` 解析，references 中的仓库链接多上一层；不能从发现别名或进程 cwd 解算。采用安装副本的宿主，应定位当前项目源码后再读取仓库文档，不能按用户级安装路径的 `../..` 猜仓库。其他 Agent、远程电脑、容器及新工作树都需重新检查各自的发现机制；本页不承诺跨宿主自动发现。

2026-10-24 本机核查：Codex CLI 0.163.0 的 `skills/list` 在临时目录通过上述相对软链发现该 Skill，返回真实源码路径、`scope: repo`、`enabled: true`。集成工作树随后由主 Agent 安装同目标入口，并保持 ignored；新 checkout 仍按上面的检查处理。该结果不代替其他宿主的发现或 Windows junction 实测。

## 首引导状态

环境与依赖优先复用 `doctor`、`status`；它们决定要补什么，不证明成员听过介绍。Skill 的[极小状态脚本](../skills/xunjie-development/scripts/intro-state.mjs)只补充工具没有记录的“说明已展示”事实，在新会话也能查询：

```sh
node skills/xunjie-development/scripts/intro-state.mjs status --worktree <项目根>
node skills/xunjie-development/scripts/intro-state.mjs mark-shown --worktree <项目根>
```

`status` 只读，不创建目录。`mark-shown` **只在 Agent 已向成员实际展示一次功能、场景、数据归属和能力缺口后调用**，不能在准备好文案或启动命令成功时自动标记。初始化失败且尚未介绍时保持 `introShown: false`；若已实际解释可用部分与失败缺口，可标记“已展示”，后续只续缺失步骤。

脚本不提供“就绪”字段，始终返回 `readiness: not-checked`；就绪、版本和数据目标每次从真实工具核实。标记为真但环境没启动时照常准备/恢复，不重讲；缺失标记但已有环境时复用环境，完成首次介绍后再标记。只读询问不初始化、不写标记；用户明确要求重听时才再介绍。

标记位于工具 home 的 `onboarding/<Git common directory 真实路径的 SHA-256>.json`，默认在 `~/.xunjie/xj-dev` 下，遵守 `XJ_DEV_HOME`。同仓库各工作树及新进程共享，只存 schema 与展示时间；不存成员 ID、凭据、环境成功状态或业务数据。复用工具既有私有文件 API 原子写入，Unix 目录/文件为 0700/0600、Windows 使用当前用户受限 DACL，拒绝将标记放入 Git 工作树或 Git 元数据目录。损坏或不可信标记报错并保留，不擅自重置。

## 预期体验

人负责说明任务和现象，开发 Agent 负责选择操作、补齐上下文与检查结果，固定程序负责环境、数据和文件操作。这里的开发 Agent 指协助团队开发的编码 Agent，与产品里的学生端 Agent 无关。

| 开发者对 Agent 说 | Agent 调用工具完成 | 交付给开发者 |
| --- | --- | --- |
| “在这个分支启动开发环境” | 检查依赖；建立或复用当前工作树的独立环境；准备基线；启动前后端与本地 HTTPS 入口 | 可打开的页面、当前环境和可用能力 |
| “把这个反馈异常打包” | 整理现象与步骤；采集指定场景和代码状态；校验包并落盘 | 一个复现包、完整摘要、验证到哪一步 |
| “打开这个复现包，排查原因” | 校验包；还原对应代码到隔离工作树；建立独立数据与浏览器环境；按步骤复现 | 环境入口、复现结果和下一步排查依据 |

日常无需手动复制数据库、编辑环境文件或操作压缩包。操作系统要求的开发证书信任由本人确认，Agent 处理具体步骤。准备后主动解释功能、场景、数据归属与未就绪项，后续不重复首引导。模型凭据和真实执行节点只在任务确实需要时配置。

## 获取与更新数据基线

`baseline list/publish/use` 提供本机固定版本。首次 `up` 使用代码内置 `local-baseline-1`，后续启动复用本工作树数据。

| 操作 | 已实现接口 | 结果 |
| --- | --- | --- |
| 查看固定起点 | `xj-dev baseline list --json` | 已发布版本、完整摘要、schema 与体积；另报告内置起点 |
| 显式采用版本 | `xj-dev baseline use <version> [--target <new-dir>] --json` | 验证兼容后新建工作树与独立数据，返回继续开发路径；旧环境保留 |
| 发布新起点 | `xj-dev baseline publish --context <file> --version <version> --json` | 从明确选定的课程/成员/任务构造允许共享的包；本地同名版本不可覆盖 |

不维护可变 `latest` 指向，版本不符直接失败，不暗中迁移 schema 或切换原分支。A 发布 B13 后，B 继续使用 B12；只有 B 显式 `use B13` 才新建副本。发布不改变场景验证状态。完整 context、命令及失败处理见 [xj-dev 复现与基线示例](../tools/xj-dev/README.md#复现包与基线)。

## 复现包的形态

`repro capture/inspect/restore/verify` 已交付本地文件闭环。格式为普通 ZIP `xj-repro/1`，不依赖编码 Agent 的私有会话或外部服务：

```text
manifest.json       # 格式/工具、来源、源码清单、schema/基线、工具条件、采集边界与生成状态
scenario.json       # before-trigger / after-incident、输入、步骤、预期与现象
code/source.bundle  # 自包含 Git 源码快照，包括明确选中的未提交/未跟踪文件
data/shared.sqlite # 从一致 SQLite 视图重建的新业务库
assets/             # 明确选中的必要资源（可选）
evidence/           # 经筛选的证据（可选）
checksums.json      # 除自身之外的逐文件 SHA-256；整个 ZIP 另有完整摘要
```

代码默认携带两个工程及开发工具的已提交源码，`code.roots` 可缩小范围，`code.paths` 指定必要的本地差异。未选的 dirty/untracked 工作不进入包。未推送提交的所选源码通过 bundle 转移；原提交号只作来源，不要求接收端取得该 SHA，也不分发整段历史、作者身份或无关路径。ZIP、bundle、源码与资源按原字节校验；依赖条件单独声明 `sha256:utf8-lf/v1`，仅归一 CRLF→LF 以兼容 Windows checkout，真实依赖变更仍拒绝。

`data.scope.courseIds/userIds/attemptIds` 为必须的非空范围。工具先取得单库一致读取视图，再用当前可信 schema 按白名单、业务引用与 JSON 成员归属校验构造新库；不直接分发原库删行后的文件。原密码、会话、模型 Key、个人模型数据、SSH 私钥、机器身份、其他成员记录与旧执行/模型队列排除。角色的登录名和密码在恢复环境重建，秘密只在仓库外受限文件。无法表达的引用或疑似秘密阻止采集。

SQLite 事务、源码与附件分别记录边界；清单明确 `crossStorageAtomic: false` 和未采集的个人模型、浏览器、节点及外部服务，不声称全系统原子快照。缺附件、摘要错误、版本不匹配或危险路径均准确失败。ZIP 和 bundle 内路径均在建立工作树前检查，跨平台大小写冲突、文件/目录冲突、越界和特殊文件会拒绝。

默认 `restore` 建立新的 detached Git 工作树和新的数据/身份环境，保护原分支与业务库；恢复不执行包内脚本、Git hook/filter、安装、迁移或启动。Agent 审阅源码后单独 `up`。`verify` 是显式的同源业务 HTTP 步骤执行，使用恢复后的登录身份，登录与每一步均以该 home 的受管 CA 严格认证网关；通过可信 CLI 指定 `--worktree <新恢复target>` 并保持同一 `XJ_DEV_HOME`。缺失、无效或不匹配 CA 时拒绝，不改全局信任、不关闭 TLS 校验或写入新的成功验证回执；结果写在环境回执中，不执行任意 shell/JS。

**生成、恢复与复现分别报告。** 不可变 ZIP 的清单始终保存生成时的未验证状态；只有实际执行了声明步骤并观察到预期状态/错误码，恢复回执才记录 `verified`。事后现场、外部响应不确定或执行/模型条件缺失保持 `unverified`。已有 ZIP 的同请求重试只校验复用，不重新抓取变化中的现场。完整示例与常见失败见 [工具 README](../tools/xj-dev/README.md#复现包与基线)。

## 工具结构与 Agent 接口

独立仓库开发工具包 `tools/xj-dev/` 复用项目固定的 Node 工具链，独立管理工具依赖；配套项目 Skill，教开发 Agent 发现环境、调用命令和报告结果。Skill 只描述使用方式；数据库处理、进程管理和错误恢复写在可测试的程序里。不同编码 Agent 因此可以调用同一套 CLI，不需要各自在对话中临时拼装启动脚本。

| 接口 | 职责 |
| --- | --- |
| `xj-dev doctor --json` | 返回运行时、依赖、证书与环境状态的检查结果及可执行恢复动作 |
| `xj-dev up --json` | 启动或恢复当前工作树的本地全栈；首次准备固定基线 |
| `xj-dev status --json` | 查询进程、入口、数据归属与能力；不报告未就绪的入口 |
| `xj-dev down --json` | 停止本工具管理的进程；停止不等于删除数据 |
| `xj-dev delete --json` | 显式删除当前工作树/实例的已登记环境数据；整体预检归属，持锁删除载荷并保留永久锁守卫 |
| `xj-dev baseline list/use/publish ... --json` | 本机固定版本；采用后新建工作树并保留旧环境 |
| `xj-dev repro capture --context <file> --out <zip> --json` | 采集并校验本地包；`inspect <zip>` 检查包与完整摘要 |
| `xj-dev repro restore <zip> [--target <new-dir>]` | 恢复隔离环境；显式 `up` 后 `repro verify <zip>` 记录实际 HTTP 步骤结果 |

每个命令返回带版本的 JSON：成功状态、环境 ID、产物或页面地址、能力状态、检查结果和下一步；失败返回稳定错误码、失败阶段与可重试方式。日志与最终结果分开，凭据不出现在输出中。

环境以仓库与工作树身份区分，拥有独立的数据、个人模型目录、浏览器身份和服务进程。反复 `up` 不重置数据；并行 Agent 操作同一环境时，由工具协调锁与进程归属。端口冲突、服务异常退出和版本不符都返回明确状态，不能靠 Agent 猜一个成功日志。只有显式清理操作才删除环境，且只删除工具登记的资源。

停止用 `down`；重建已登记环境用 `delete` 后 `up`，不手工删除环境根或锁。`delete` 拒绝无有效登记的陌生目录、符号链接、未知子项和外来 PID；不存在/已删除有明确幂等结果。永久 SQLite 锁 inode 保留，使 Windows 删除与并发 `up` 继续使用同一把锁。具体范围、结果字段和中断恢复见 [停止与显式删除](../tools/xj-dev/README.md#停止与显式删除)。

`restore` 默认新建环境，不覆盖接收者正在开发的分支或数据库。先核对包版本、源码与 schema，再恢复；不能悄悄迁到最新版本。解包限制在目标目录内，包内说明作为数据读取，不自动执行携带的任意脚本。

Agent 的收尾需区分“包已生成”“环境已恢复”“问题已复现”。恢复成功不自动等于问题重现；步骤可由浏览器/API 自动化执行，也可以是需人工配合的硬件动作。工具提供事实，Agent 据此报告和继续排查。

## 与普通用户本地安装的边界

开发工具与产品可以共享业务构造接口，但依赖方向是开发工具调用产品代码；产品启动、安装和正常业务不得反向依赖开发工具或开发者身份。

| 内容 | 放置与依赖边界 | 普通用户安装 |
| --- | --- | --- |
| 环境编排、复现采集/恢复、工具依赖 | 独立 `tools/xj-dev/` 包 | 不纳入产品运行包、不在安装时拉取 |
| 开发 Agent Skill 与操作说明 | 项目开发文档及 Skill | 产品运行不加载 |
| 本地环境、开发证书与工具配置 | 工具专属目录，按环境分开；凭据位于仓库外 | 不打包；产品使用自己的配置与数据目录 |
| 场景基线、测试账号、开发替身 | 开发工具或测试资源目录，由显式开发入口装配 | 不自动创建或注册 |
| 业务服务、数据访问与必要的启动参数边界 | 正常产品源码，可由产品与开发入口复用 | 按产品实际需要交付 |

这并不意味着产品源码绝对零修改。例如当前宿主把浏览器 Origin 端口与监听端口绑定，可能需要拆清配置和启动组合接口。此类修改应是正常运行能力的整理；种子数据和开发身份留在开发工具中。不要只依赖 `NODE_ENV` 分支把整套开发设施隐藏在产品进程里。

交付时要验证依赖方向与实际打包清单，并从干净的产品安装产物启动：没有开发工具目录和开发配置，正常功能仍可使用。源码仓库包含开发工具，与用户安装必须使用它们，是两个不同条件。
