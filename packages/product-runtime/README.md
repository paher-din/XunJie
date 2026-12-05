# XunJie 产品运行库

默认本机学习副本、学校交付与显式混合／独立部署的接线、课程执行位置及运行恢复规则见 [产品部署说明](../../docs/deployment.md)。

保留的显式学校身份/课程与客户端学习数据混合组合、窄领域能力 `learning.authority`、`createSshRecoveryReceiver` 和正式接管配置见 #154 操作说明。远端 SSH 仅承接维护，不是学生业务隧道。

`@xunjie/product-runtime` 提供本机/学校可信宿主共用的运行生命周期、连接授权、维护、完整备份、隔离恢复及接管编排。CLI 见 [apps/local-runtime](../../apps/local-runtime/README.md)，既有运行交接见 #143，#145 的命令、失败处理和实际验收见 维护与恢复，组合结论见 WP01 父票验收。

## Session v2 与 HTTP 边界

本包是可信组合层：安装/部署、身份与连接、领域 owner 路由、模型/工具工厂、HTTP、维护与恢复由宿主装配；[agent-runtime](../agent-runtime/README.md) 负责持久推进，[agents](../agents/README.md) 负责场景，[model-gateway](../model-gateway/README.md) 负责 SDK 与模型事实，[learning-space](../learning-space/README.md) 负责学习领域数据。

`createProductAgent` 共用两种场景装配和 defer-recovery 生命周期；`session-runtime` 组合实际目录、原 Agent owner、模型/工具依赖与 direct runner。普通 `student-assistant` session 不先创建 activity；`workspace-assistant` session 绑定真实 activity/target，固定输入保留 `context.action`，由实际领域 owner 校验作品和引用。

`learning-http/sessions-http` 在学校 forwarding 前处理 `/api/learning/agent-sessions`，要求 `x-xj-agent-contract: 3`，可信身份来自本机或经核对的连接，核验 expected subject 与 namespace。根 GET 返回 `{items}`，create 返回真实 session；目录保存标题/置顶/归档/删除，不作为内核 Turn 存储。

- `/:sessionId/conversation?after=` 返回产品投影；原消息、Run、输入、等待、工具反馈和成功工作区结果按稳定身份合并。snapshot 保持独立调试接口。
- `/:sessionId/inputs`、`requests/:requestId`、`inputs/:inputId/control` 负责接收、原回执及 CAS edit/remove/move；停止/继续和用户回应沿原 run/wait 身份操作。
- `/:sessionId/materials/*`、`pdf/*`、`skills`、`skills/select` 使用明确 session scope；全局 `/skills` 是独立个人库。资料与 Skills 由所属 learning-data owner 保存，sessionId 不替代 activityId。
- `agent.sessions.v3` / `agent.dependencies.v2` 为显式 versioned RPC；独立 Agent 的 dependency factory 从当前可信 source/call 取得权限。initialize 与 assertDispatch 只向已授权宿主开放，answerQuestion 仅用于真实用户回应，不接受浏览器自报执行成功。

旧 `/agent/:activityId/*` 与旧教学协议明确拒绝 incompatible，不将旧请求改派成新会话。模块和服务标识沿用 `teaching-agent`、`model-connection`；源码包拆分不改变部署拓扑。旧开发数据须按[显式重置](../../docs/deployment.md#旧开发-agent-数据的显式重置)处理。当前源码接线、工程回归与真实 UI/供应商/跨机验收分别记录；本 README 不给出本轮已验收声明。

## 教师普通对话

在本机预览绑定学校后，从工作台打开课程进入教师 Agent。教师在「设置 → 模型」配置本机连接，在课程输入框选择模型。本机供应商和模型在未登录、教师及学生账号间共用。选用项按身份与教师／学生用途分别保存。技能和教师对话保存在本机。学校保留课程权限及固定发布和公开材料。默认学校启用 `space-course` 和 `learning-data`，负责验证 `course.manage`，并通过 `manage/teacher-course-read` 提供固定发布和公开材料的授权读取。较旧的学校可沿用已授予的课程读取权限。

需要单独验收学校运行时直接承载教师对话时，开启 `teaching-agent` 和 `model-connection` 并使用下列独立配置。

在学校运行根目录配置 `teacher-chat.json`。其中 `grants` 列出允许对话的 `spaceId`、`principalId` 和 `courseId`，教师仍须持有该学校的 `course.manage`。课程须属于该学校。移除特定授权后，原会话停止接受该教师的读取和继续请求。文件不包含凭据，模型密钥仍通过模型连接配置。

```json
{
  "grants": [{
    "spaceId": "10000000-0000-4000-8000-000000000001",
    "principalId": "10000000-0000-4000-8000-000000000002",
    "courseId": "10000000-0000-4000-8000-000000000003"
  }],
  "connectionId": "10000000-0000-4000-8000-000000000004",
  "budget": {
    "maxSteps": 8,
    "maxToolCalls": 12,
    "maxInputTokens": 96000,
    "maxOutputTokens": 8000,
    "maxCallMs": 90000,
    "hardDeadlineMs": 120000
  }
}
```

示例 ID 替换为联调环境的学校、教师、课程及已授权的学校模型连接 ID。教师可选择学校模型或本人在当前学校身份下保存的连接。教师每轮限额仍由 `budget` 决定。

在课程任务设计的已发布列表可打开该任务的对话草稿，发送时固定任务与发布版本。输入 `/` 可按消息选择一个技能，技能由教师身份的设置页导入。

使用已登录的学校身份和 v3 头创建 `agent-sessions`，提交 `requestId`、`sessionId`、`scenario: "teacher-assistant"` 和 `courseId`。教师列表使用 `GET /api/learning/agent-sessions?courseId=<课程 ID>`。向对应会话的 `inputs` 发送 `requestId`、`sessionId`、`text` 和 `context`，从 `conversation?after=<游标>` 读增量。使用既有 `runs` 和 `requests` 获取状态和原请求回执。

## 默认学校客户端

默认本机启用 `space-course`、`learning-data`、`teaching-agent`、`model-connection`、`tool-execution`，学校只启用前两个模块，保存账号／课程、活动登记、领取回执、明确提交及学校收件回执。其余学习过程在本机。`school-client` 有本机 `studyCopies`、学校授权元数据允许本机学习，且连接无显式 `localBinding`／`modelBinding` 时采用 `localStudy`；原 Web API 路径不变，默认 Agent、模型、执行及作品／草稿等过程访问转入本机。学校按实际启用模块及成员／活动固定 owner 判定模式，旧显式混合绑定、学校过程数据及独立 Agent／模型部署继续由原接口和授权装配，不能作为默认接入步骤。

客户端按原学校主体受领课程并缓存发布、材料、组件、算法、依赖与运行资源，完整缓存后可离线继续本机学习；外部模型仍依赖实际供应商。解绑隐藏原学校内容、保留本机数据，同主体重绑不会覆盖 dirty 作品。

迁移 29 的学校过程迁接遵循 `freeze → 导出 → 本机校验并持久化完整资源 → ack → 源端定向清理／GC`。客户端持久保存 ready 与清理待办，ack 丢包按原 digest 续接；历史 outbox／未知执行不重放。清理只涉及当前主体冗余过程副本，官方登记、正式提交、其他主体和仍有引用／备份 pin 的资源保留。

领取与正式提交分别走 `activity-receipts/*`、`submissions/*`。客户端先持久保存固定输入及原 `requestId`，提交前查原回执，丢包继续原请求；`works`、产物版本及选定 `evidence` 经学校完整持久化后才有收件回执。已提交版本可回读，后续编辑仍在本机。

## 公开入口

```js
import {
  openProductRuntime, createProductRuntimeHost,
  createMaintenanceCoordinator, createRecoveryManager,
  restoreRecoverySet, restoreProductRecovery, upgradeProductRecovery,
  sealRecoverySet, verifyRecoverySet, restoreRecoverySetBundle,
  recoverySetMemberDirectory, newRecoverySetKey,
  createStorageRecoveryOwner, createStorageRecoveryTarget, openRecoveredStorage,
  storage,
} from '@xunjie/product-runtime';
```

`@xunjie/product-runtime/connections` 导出连接 authority/outbound API，`@xunjie/product-runtime/maintenance` 导出维护 coordinator。候选包同时提供自包含 `app/product-runtime.js`，含同一恢复 API 和 `storage` namespace，供可信宿主装配；这是 Node 入口，数据库连接、管理员权限和秘密不进入浏览器 wire 契约。

| 入口 | 行为 |
| --- | --- |
| `openProductRuntime({ root, resources? })` | 安装、启动、状态、停止、保留数据卸载、显式删除、凭据与连接管理；resources 来自固定产品资源 |
| `runtime.recovery` | `configure`、`catalog`、`backup`、`resume`、`retire`、`fenceSource`、`takeover`；调用该 root 的私有控制接口，要求宿主在线 |
| `createProductRuntimeHost` | 通过 `recoveryOwners` 或数据库可用后执行的 `createRecoveryOwners` 装配业务 owner；`participants` 可登记其他维护参与者 |
| `createRecoveryManager` | 绑定 environment、maintenance、owners、requiredServiceIds、receiverIds，编排同一关闭边界备份与目标接管 |
| `restoreRecoverySet` | 认证完整备份，精确匹配全部 targets，空的独立目标恢复并验证，返回 `{ manifest, owners }`，保持 isolated |
| `sealRecoverySet` | 逐个验证多个安装已密封的原备份，生成带认证清单的恢复集合；目录写入 `members/<backupId>/` |
| `verifyRecoverySet` | 全量验证集合认证、成员目录、原备份摘要与构件；任一缺成员/原件/损坏/引用不匹配在还原前整体拒绝 |
| `restoreRecoverySetBundle` | 先全量验证，再按与成员精确匹配的 restores 逐个执行隔离还原；集合不完整或还原数不符则拒绝 |
| `restoreProductRecovery` | 默认按认证后的备份装配 runtime、空间身份和学习数据 target；自定义宿主可用 `targets` 显式提供完整业务目标集合；可提供目标 `database`、`databaseCredential` 与 `installation` |
| `upgradeProductRecovery` | `schema` / `pg-minor` / `pg-major`：从 callback 取得 held 备份，以目标 resources、database、databaseCredential、installation 在独立 root 恢复，完成后仍隔离 |
| `createStorageRecoveryOwner/Target` | 对接 [storage](../storage/README.md) 的真实快照、schema、原资源、pin、迁移与 owner 服务验证 |
| `openRecoveredStorage({ root, serviceId, migrations, backend })` | 重启时读取目标私有 binding，以恢复时生成的新凭据重新打开所属 storage；不恢复源登录凭据或自动开闸 |

## owner 与维护装配

默认 daemon 在有数据库的产品组合中注册 runtime、空间/课程、学习数据、模型连接和教学 Agent owner，提供[真实学习入口](src/learning-http/index.ts)；没有数据库的客户端组合仍可显式连接学校，但不具备默认本机学习副本。`model` 组合持有身份/课程和模型服务，`agent` 组合仅持有 runtime 与独立教学 Agent。生产依赖不得导入验收 owner 或测试宿主。

显式独立 Agent 通过 `agent.dependencyConnectionId` 固定依赖连接，向学习数据 owner 调用 `agent.dependencies.v2`；可信宿主通过 `agent.sessions.v3` 调用固定的 Agent owner。每个 serviceId 只发布自身实际装配的能力。维护者使用 `authorize(input,targetServiceId)` 签发对应授权，并配置成员 Agent 与独立模型绑定，学生使用同一正式对话和工作区界面。连接、路由、任务及分片资源随各自所属 owner 参加维护、备份和隔离恢复。

`createProductLearningApplication` 装配生产业务和 HTTP，`createLearningRecoveryTargets` 按备份实际描述提供空间/课程、学习数据、模型连接及教学 Agent owner 的独立恢复目标，使用与验收限制见 #149 交接 与[模型连接](../model-gateway/README.md)。实际 owner 集合由 environment.services、部署启用集合和 requiredServiceIds 核对，源码包的数量不是 owner 数量。

Agent 的正常与独立装配均使用 agentServiceMigrations（core v1–v8 + chunk v9），并登记 Agent runtime boundary 与 service source closure；目标通过 `validateAgentServiceStorage` / `validateAgentServiceSources` 核对内核记录、输入、等待及 chunk 原资源，运行层不枚举或修改场景业务表。返回的还原 owner 保留同一领域清单接口，供隔离校验及后续备份使用。维护与接管沿用本模块的关闸、源退休、接收端撤权及命名空间流程；历史交付见 #204 交付。

恢复按备份实际 owner 集合、schema 版本与边界格式核验。旧教学 schema 不属于 session v2 的自动恢复兼容范围；开发数据重置也不是旧备份升级或生产恢复流程。已有安装的升级、隔离、源退休和唯一写方规则仍按下文执行。

每个 owner 提供 `MaintenanceParticipant` 与 `RecoveryOwner.export/release`，宿主以 requiredServiceIds 列明必需服务。全部参与者关闭新写/派发、排空并确认同一边界后才导出任何 owner。只注册 participant 而缺少 recovery owner、遗漏必需参与者或验证失败均不得生成可用完整备份。`resourceRoots` 须列出真实资源位置，备份目录不得与环境/文件资源根重叠。

storage owner 通过 `snapshot` 在快照事务存活期间完成逻辑导出与资源复制，保留业务引用、回执和既有备份 pin；target 校验迁移历史、独立数据库/资源位置和原字节，应用已登记迁移后通过 `validateService` 检查约束、回执及未决效果身份。备份退役后才释放 pin；未知外部效果不自动重放。

`export` 的 Promise 完成后不得继续创建该备份的 pin 或文件；`release(backupId)` 必须幂等，也接受没有 pin 的身份。失败或中断的备份在 `recovery-operations/` 留下私密清理记录，先退役目录再逐 owner 释放 pin；清理失败可由可信宿主调用 `manager.cleanup()`，后续 backup/resume 也会重试。超时不等于导出已结束：忽略 abort 的 owner 结束或其进程退出之前，保留记录并拒绝清理；正常超时仍按期返回。已经验证的完整备份在 resume 或后续保留策略失败时继续保留 pin。旧候选版本没有清理记录的失败备份不自动推断或迁移。

`RecoveryTarget.restore({ backupId, targetRoot, directory, recovery, signal })` 接收持久目标环境根 `targetRoot`；`directory` 是本 owner 的解密暂存目录，不能用作重启配置的持久位置。storage target 默认将包含新角色凭据的 binding 私密保存到 `targetRoot/credentials/storage-<serviceId>`，不依赖当前进程的 `onRestored` 回调保留凭据。

目标宿主重启后，用公开 `openRecoveredStorage({ root, serviceId, migrations, backend })` 读取该目标 binding、校验 environment/service 身份并取得新的 `OwnedStorage` 句柄，再装配业务服务及维护/恢复参与者。`root` 指恢复后的目标，migrations 与 backend 由所属 module/可信宿主提供；秘密不写日志。此接口沿用持久维护闸和存储代际，不自动 resume、接管或复活源凭据，也通过候选包 `app/product-runtime.js` 导出。

直接 manager 的 `backup({ directory, key, leaveClosed? })` 接收原始 key，`configure` 接收 `BackupPolicy.recoveryKeyRef`，`catalog(directory, key)` 返回认证后的备份。控制代理 `runtime.recovery.backup` 使用私有 `recoveryKeyRef`，`runtime.recovery.catalog` 使用策略/最近备份保存的 key 引用，二者不要混用。

`restoreProductRecovery` / `upgradeProductRecovery` 的 `databaseCredential` 是 string，仅供可信 API 在内存中传入目标数据库密码；external 目标要求提供，库将其保存为目标 `database.credentialRef` 对应的私有 credential。`installation` 类型为 `Omit<InstallOptions, 'database' | 'requiredServiceIds'>`，支持 profile、host、port、publicEndpoint、tls，供学校部署选择目标 HTTPS/TLS 入口；数据库通过独立 `database` 参数指定，requiredServiceIds 从备份恢复。源 TLS 私钥不自动复用。

CLI 的 restore/upgrade JSON 对应支持 `database`、`databaseCredentialFile` 和 `installation`；密码从单行私密文件读取，读后纳入错误输出 redaction，不将明文写进 JSON、argv 或日志。默认产品的空间身份与学习数据 owner 自动恢复；其他业务 owner targets 仍须由可信宿主提供。external 数据库维护使用带匹配 PostgreSQL 备份/还原工具的**完整管理分发包**；不含 PG 工具的 remote-client 包不能作为外部数据库维护入口。

## 恢复与唯一写方

目标 root、cluster/schema、文件根/S3 bucket 必须独立、未占用。恢复保留 environment/service 与原业务身份，创建新 installation、client namespace、本地凭据；不复活源 grant、control token 或旧连接秘密。storage 维护 generation 推进，旧句柄失效。恢复/升级默认隔离，需用 restored owners、目标 environment 与 maintenance 创建目标 host/manager，验证后由**目标**执行 takeover。

takeover 要求最新且仍 held 的源备份、源 `retire` 绑定证明及全部 receiver。receiver id 为 `environmentId/serviceId`；默认 root 适配器核对实际 receiver 身份，再对源 environment 及全部传入 serviceIds 调用真实 authority 的 `fenceSource`。旧 grant 视为 generation 0；fence 持久推进代际，拒绝旧 token（含重启和旧文件复活），等待已接受 handler 全部结束才返回无秘密 proof。新 token 只能由 authorize 取得当前代际。

源不可达/拒绝、receiver 缺失/身份错误、断线/超时或验证失败均不得启用目标；确认源退休、receiver fencing 及校验后才恢复写入/派发，失败重新封闸。退休源即使在线也不能 resume。active 后仍需接收方重新授权；已移除的出站连接用 `connect` 登记，仍保留的固定连接用 `reconnect` 和新的私有 `credentialRef` 保存新授权。`reconnect` 先核对真实握手，禁止变更固定 owner、能力或传输描述；重试读取相同原凭据引用，不覆盖私有原件。能力就绪与权威交接分别判断。维护 resume 不能跳过目标隔离或源退休。

接收端在关闸并排空轮询后撤销旧安装授权，逐服务记录绑定备份、旧安装和目标安装的继任事实；事实与退休记录一起进入运行时备份。固定活动路由原件保持不变，仅经该证明匹配继任安装，之后仍逐次校验新 grant。真实学习数据 owner 在新授权签发时附加执行授权交接记录，原 origin/命令/回执不改写；原活动关闭或已开始清理的命令不恢复。目标在启用前移除失效连接，重复接管不会删除重新建立的新授权连接。独立 Agent 本次要求保持稳定 `publicEndpoint`，由运维在主机切换时调整该地址的路由。

固定引擎为 17.10、17.11、18.6，升级走逻辑备份与独立目标恢复。失败保留原备份及现场，用兼容资源从原备份再还原到另一个独立目标；只换回旧 binary 不构成数据库回滚。学校 external 的独立目标 cluster、权限、工具及启停由管理员负责，产品不接管其服务生命周期。

## 组件与执行恢复（#176）

维护材料与恢复接线见 #176 实施记录。新增备份要求每个必要 owner 提供版本化 `material()`；逐命令证据在加密数据中，公开清单仅保留聚合计数。排队投影不能证明浏览器 Worker 未开始：服务已接收的浏览器命令没有确认终态时，维护拒绝安全排空，保留原身份等待原浏览器核实。

`restore` 后可用同一产品的 `start` 打开目标，状态为 `maintenance`，首页、活动与工作区只读。此模式不启动实验、自检、后台同步或旧队列；个人身份只读取既有绑定，学校隔离登录使用进程内只读会话。接管后重新登录，新的成员写入必须携带当前 `x-xj-namespace`；旧 namespace 和缺失握手均拒绝。普通维护不开放此读取例外。

接收端 fencing 必须通过其真实 owner 排空并返回执行边界，绑定完整源服务集合、源安装、`backupId` 与目标安装。接管持久保存证明；成功回包丢失时重试返回原结果，不再次封闭已开放的目标。安装退休同时约束普通 grant 和学校原生领取通道，并随接收端备份恢复保留；新安装授权不复活旧安装。重新授权仅适用于新的 installation，原文所述 scope 级代际轮换不代替安装永久退休。

实际产品包 Chrome 探针：`node scripts/probe-execution-recovery.mjs <产品包目录> <报告目录>`。它使用包内 Node/PostgreSQL/执行器创建独立测试环境，包含真实计算、检查点、隔离打开和接管；需桌面 Chrome 及测试环境初始化/清理授权。Mac 与独立学校机验收单独跟踪于 [跨平台与跨机验收](https://github.com/paher-din/XunJie/issues/188)。

## 验证命令

```sh
# 会准备依赖并写构建输出；共享 checkout 先协调统一构建
npm run typecheck -w @xunjie/product-runtime
npm run build -w @xunjie/product-runtime
npm test -w @xunjie/product-runtime
node scripts/probe-recovery.mjs --help
```

独立原生验收使用实际产品包与仓库外新 root，完整命令与证据见 #145 维护验收。普通回归、独立分发恢复、浏览器和教学结果分别记录，未执行不算通过。

### 教师任务查询、附件与任务设计

- `read_course_task` 通过 `mode: list / search / detail` 读取当前课程。列表和搜索使用 `pageOffset`、`limit` 及返回的 `nextOffset`。旧任务名与固定版本调用继续可用。`read_design_material` 使用 `list` 列公开材料，使用 `detail` 加 `materialId` 读取 UTF-8 正文。PDF、Word 和 PowerPoint 作为学生可见原件发布，正文工具对这类材料返回 `unsupported-format`。
- 教师消息沿用会话 `materials`、`pdf` 和 `models/images` 上传。页面接入草稿和附件时使用共用契约 `teacherCourseChatInputContextSchema`，发送时附带 `context.materials`、`context.messageImages`。文本引用固定版本与 SHA256，PDF 引用固定文件摘要。资料工具只读取本条消息授权的固定附件。学生可见资料由任务设计页单独提交。
- 教师 Agent 在学校侧同时校验 `course.manage` 和 `teacher-chat.json` 中按学校、教师和课程配置的 `grants`。连接学校使用 `POST /api/learning/manage/course-catalog` 和 `{ "scope": "teacher-agent" }` 查询获准课程。普通课程管理目录继续使用空请求体。
- 教师页面用 `POST /api/learning/teacher-task-design` 提交 `{ courseId, command }`，沿用教师会话请求标头。`command.action` 支持 `list`、`release`、`create`、`read`、`save`、`uploadMaterial`、`proposal`、`adopt`、`conflicts`、`recordConflict`、`resolveConflict`、`preview`、`confirm`、`result` 和 `publication`。修改命令附稳定 `requestId`，涉及草稿修订的命令附 `draftId` 和 `revision`。`uploadMaterial` 另收 `title` 和 `contentBase64`，返回供 `save.fields.publicMaterials` 引用的原件信息，单份最多 8 MiB。
- 草稿页发问附 `context.teacherTarget: { kind: 'draft', draftId, revision }`。`create_design_proposal` 返回待审阅的 `proposalId`，页面 `adopt` 时提交选中的字段。学校可核验的附件才能成为正式出处。连接学校时设备私有附件可用于会话讨论，作为提案或冲突出处提交时返回 `forbidden`。预览返回 `previewId`、确认用 `requestId`、候选发布版本、公开材料、组件准备和阻断。确认用预览 ID 与原请求 ID，结果不明时用 `result` 查询原回执，刷新后可用 `publication` 找回原预览。旧修订返回 `conflict`，越权或缺失返回 `forbidden` 或 `missing`。已发布草稿退出 `list`，仍可按固定修订读取历史。
- 页面在消息获接收回执后清理本次已发送的待发送附件，发送失败保留选择供重试。草稿编辑需保护离页或版本冲突时的未保存输入，正式状态以服务回执为准。
- 任务设计插件须在本条执行中读完固定版本的备课 Skill 后才能保存。保存结果待核实时，Agent 可用 `read_course_task` 的 `save_result` 模式带原 `requestId` 查询。课程接口通过 `draftSaveResult` 返回同一作者在本课的已保存修订。预览仍走 `publication` 与现有发布窗口。教师确认发布期间若又保存了新修订，已确认版本照常发布，新修订保留为待编辑的更新草稿。
- 教师课程会话默认可发现内置任务设计插件。模型按需启用后可读取固定备课 Skill，并调用 `prefill_task_design` 生成待保存的表单内容。宿主按当前教师消息检查明确的保存指令，仅在满足条件时装配 `save_task_design`。自装包的自动装配仍以获准读取为主。正式发布由教师在发布窗口确认。
- 预填回包携带 `prefillId`、课程、固定目标、修改前后字段及待保存附件。后续明确要求保存该结果时，`save_task_design` 用 `apply_prefill` 和 `prefillId` 取回当前会话的结果，复核修订并查询同一保存回执。页面也可从对话打开表单，由教师点击保存。教师确认保存后，`importSessionMaterial` 通过原会话固定引用与草稿修订核对并复制资料原件。发布预览以草稿中已保存的资料为准。
- 教师「Agent 个性化」可为独立 Skill 逐个允许自动使用，也可关闭内置备课 Skill 的自动使用。关闭后，本次任务设计可以通过对话中的「仅本次使用」继续，长期设置保持关闭。聊天支持上传 PowerPoint 原件。PPTX 可按页提取文字，旧版 PPT 保存原件。
- `GET /api/learning/plugins` 返回自装插件状态。已登录用户可向同一路由下的 `plugins/auto-use` 提交 `{ pluginId, version, autoUse }`。自装包默认关闭自动使用，关闭后仍可手动选用已启用的包。停用插件同时撤销两条路径。运行时在每次插件读取前复核当前授权和开关状态。
- 新任务可选择本课一个固定发布版本来复用组件与公开资源。课程服务重新核对组件登记和发布条件。

内置任务设计插件随产品提供自己的[备课 Skill](../../plugins/teacher-task-design/skills/project-lesson-design/SKILL.md)。[项目式备课 V3](../../skills/project-lesson-design/SKILL.md) 可通过现有设置单独导入。教师选用或允许自动读取的 Skill 均按固定版本提供。
