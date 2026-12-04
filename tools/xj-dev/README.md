# xj-dev — XunJie 本地全栈开发环境

一条命令在当前工作树启动本地全栈：Vite 热更新 + 真实业务后端 + 单一 HTTPS 入口，数据与浏览器身份按工作树（及实例）隔离。

## 用法

```sh
node tools/xj-dev/xj-dev.mjs doctor     # 检查运行时、依赖、证书与环境状态
node tools/xj-dev/xj-dev.mjs up         # 启动（或恢复）本工作树的环境
node tools/xj-dev/xj-dev.mjs status     # 查看进程、入口、数据归属与能力状态
node tools/xj-dev/xj-dev.mjs down       # 停止本工具管理的进程；不删除数据
node tools/xj-dev/xj-dev.mjs delete     # 显式删除已登记的环境数据；保留永久锁守卫
```

- 所有命令把版本化 JSON（`xj-dev/result-v1`）写到 stdout，日志在 stderr；失败按 `stage`/`code` 诊断并给出恢复动作。`--json` 可省略。
- `--worktree <dir>` 显式指定工作树（默认从当前目录向上查找 `.git`）；`--instance <name>` 在同一工作树再起一套完全独立的环境（端口、数据、浏览器身份均隔离）。
- 运行时需要精确的 Node 24.21.0；CLI 会自动重定向到受管运行时（`~/.xunjie/xj-dev/runtime/`，缺失时按 doctor 的恢复提示安装）。
- `better-sqlite3@13.0.3` 按锁文件从源码构建。Windows 需 Python 3 与 Visual Studio 2022 Build Tools 的「使用 C++ 的桌面开发」工作负载（含 Windows SDK）。可用 `winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --override "--quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"` 安装构建工具。
- 开发证书生成需要 OpenSSL 在 PATH 中可用；Windows 可使用 Git for Windows 或 MSYS2 提供的 OpenSSL。
- Windows 保持默认的 `~/.xunjie/xj-dev` 工具目录。本轮主机的 .NET ACL 接口在过深私有文件路径上失败；自定义很长的 `XJ_DEV_HOME` 尚未通过。遇到 `PRIVATE_FILE_REQUIRED` 时核对路径和 ACL，保留原数据，不通过取消文件保护掩盖错误。

一次完整会话（输出为要点节选，实际为单个 JSON）：

```console
$ node tools/xj-dev/xj-dev.mjs up --json
{
  "ok": true,
  "command": "up",
  "environment": { "id": "…", "worktree": "…", "root": "~/.xunjie/xj-dev/envs/…" },
  "page": { "url": "https://127.0.0.1:31746" },
  "accounts": {
    "list": [ { "loginName": "synthetic-teacher", "role": "teacher" }, … ],
    "credentials": { "file": "…/envs/…/secrets/baseline-accounts.json" }
  },
  "capabilities": { "frontend": { "available": true }, "execution": { "available": false }, … },
  "next": [ "浏览器打开 https://127.0.0.1:31746 …" ]
}
```

## 首次启动之后

`up` 输出的 `page.url` 是唯一的浏览器入口（`https://127.0.0.1:<端口>`）。首次按下节信任本次本地开发 CA，再使用正常证书校验打开页面。浏览器证书告警、临时继续、`ignoreHTTPSErrors` 或关闭 TLS 校验都不能作为 HTTPS/浏览器验收通过。

`status` 通过本 home CA 严格校验本环境网关的页面/API，并结合归属进程报告能力；未启动、`down` 后或组件故障时不报告完整入口就绪。`status.ok` 表示完整入口就绪；`doctor.ok` 仍表示前置检查通过，停止状态不影响该前置结论。

### 手动登录与账号文件

Agent从实时 `status` 取得 `accounts.credentials.file`。这是仓库外的私有文件，Agent可提供绝对路径链接或在编辑器打开，供本人手动查看和登录；密码不复制到聊天或日志。

### 开发 CA 的系统信任与精确撤销

CA 路径以 `doctor`/`up` 的提示为准，默认是 `~/.xunjie/xj-dev/ca/ca-cert.pem`；`XJ_DEV_HOME` 改根时须使用对应文件。先核对这是自己本次环境的 CA，记录指纹与导入前是否已存在，只撤销本次新增的信任。系统要求密码、管理员权限或 UAC 时由本机所有者确认，工具不会绕过系统确认。

macOS 使用当前用户的 login keychain（按系统提示确认）：

```sh
CA="$HOME/.xunjie/xj-dev/ca/ca-cert.pem" # 使用 doctor/up 给出的实际路径
openssl x509 -in "$CA" -noout -fingerprint -sha256
openssl x509 -in "$CA" -noout -fingerprint -sha1
security add-trusted-cert -r trustRoot -k "$HOME/Library/Keychains/login.keychain-db" "$CA"
```

在「钥匙串访问」中按该证书指纹核对信任并重新打开浏览器。结束本次验收、确认没有环境仍使用它后，仅对本次新增且指纹匹配的证书执行：`security delete-certificate -Z <本次CA的SHA256指纹去掉冒号> -t "$HOME/Library/Keychains/login.keychain-db"`；`-t` 同时清除该证书的当前用户 trust 设置。不要按同名 CN 批量删除，也不要移除原先已有的证书或信任。

Windows 在有 **LocalMachine Root 写权限**的 PowerShell 中执行下列脚本；普通会话权限不足时需由本机所有者打开管理员 PowerShell 并确认 UAC。实际 Windows 主机曾对 `CurrentUser Root` 的 Add 返回 `ERROR_NOT_SUPPORTED`；同机所有者使用下述 LocalMachine 方法已完成添加、指纹读回与精确移除。能 Open 不代表能 Add，必须检查读回结果：

```powershell
$caPath = Join-Path $env:USERPROFILE '.xunjie\xj-dev\ca\ca-cert.pem' # 替换为实际路径
$pem = [IO.File]::ReadAllText($caPath)
$der = [Convert]::FromBase64String(($pem -replace '-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s', ''))
$ca = [Security.Cryptography.X509Certificates.X509Certificate2]::new($der)
$thumbprint = $ca.Thumbprint
$store = [Security.Cryptography.X509Certificates.X509Store]::new('Root', 'LocalMachine')
$store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
try {
  $existed = @($store.Certificates | Where-Object Thumbprint -eq $thumbprint).Count -gt 0
  if (-not $existed) { $store.Add($ca) }
  if (@($store.Certificates | Where-Object Thumbprint -eq $thumbprint).Count -ne 1) { throw 'CA readback failed' }
  [pscustomobject]@{ Thumbprint = $thumbprint; ExistedBefore = $existed; Readback = $true }
} finally { $store.Close() }
```

记录输出，重新打开浏览器并确认正常 HTTPS。清理时仅当 `ExistedBefore` 为 `False`、确认没有环境仍使用此 CA，才在同等权限 PowerShell 中重新加载**同一 CA 文件**并按同一指纹移除：

```powershell
$store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
try {
  @($store.Certificates | Where-Object Thumbprint -eq $thumbprint) | ForEach-Object { $store.Remove($_) }
  if (@($store.Certificates | Where-Object Thumbprint -eq $thumbprint).Count -ne 0) { throw 'CA removal readback failed' }
} finally { $store.Close() }
```

不要清空 Root store、按证书名称批量移除或删除其他用户/项目的 CA。若策略阻止系统信任，报告具体权限/策略障碍，交本机所有者处理；这不算浏览器通过。

固定基线 `local-baseline-1` 提供账号 `synthetic-teacher`（教师）与 `synthetic-student`（学生，已分配 C 与数字逻辑任务）。
**密码不进入仓库与 CLI 输出**：首次构造基线时随机生成，只写在该环境的 `secrets/baseline-accounts.json`（0600，仓库外；`up`/`status` 输出的 `accounts.credentials.file` 给出路径）。

可完成：登录 → 课程查看 → 作品保存 → 冻结快照 → 提交 → 教师正式反馈 → 学生读取反馈。

## 修改代码后的验证回路

- **前端**（`apps/web/src/**`）：Vite 经同一 HTTPS 入口热更新，保存即生效，无需重启。
- **后端**（`apps/server/server/**`、`apps/server/contracts/**`）：重新执行 `xj-dev up`——检测到源码较新会只重启 backend，数据不动；随后重放 API 或页面操作验证。
- **不生效时的诊断**：`status --json` 的 `checks` 给出进程与网关/API 探活结论；组件日志在环境目录 `logs/`。

## 隔离模型

- 环境数据在仓库外：`~/.xunjie/xj-dev/envs/<环境ID>/`（`XJ_DEV_HOME` 可改根）。环境 ID 由工作树路径 + 实例名派生。
- 数据库、个人模型目录、浏览器配置目录、证书与日志全部在环境目录内；`status` 的 `browser.profile` 可传给浏览器 `--user-data-dir` 得到独立浏览器身份。
- 端口按环境身份确定性分配（24000 起三连段），冲突时报 `PORT_IN_USE` 并指出占用者，不动他人进程。
- `down` 只停止本环境登记的进程（按命令行归属核对），不删数据；重复 `up` 幂等，沿用原数据。
- 重置已登记环境 = `delete` 后 `up`；重新播种固定兼容基线。不要手工递归删除环境根或永久锁目录。

### 停止与显式删除

`down` 停止当前工作树/实例登记的各组件进程，保留数据。`delete` 只删除当前工作树/实例的已登记环境：先整体核对持久 `environment.json` 中的 ID、规范工作树/实例、真实目录、子项及 PID 归属，再停止该环境进程，删除业务数据库、个人模型数据、浏览器身份、局部证书、日志和进程状态。其他实例目录、源 Git 工作树、全局 CA、运行时、依赖和账号材料保留；环境内的 `repro/` 证据也保留。

```sh
node tools/xj-dev/xj-dev.mjs down --instance experiment --json
node tools/xj-dev/xj-dev.mjs delete --instance experiment --json
node tools/xj-dev/xj-dev.mjs up --instance experiment --json
```

删除全过程持有目标 `lock/` 的 SQLite OS 锁，永久目录/SQLite inode 不移动、不替换、不删除。Windows 不尝试删除已打开的锁文件；保留锁守卫不表示保留已删除的数据现场。结构化输出 `deletion.result` 为 `deleted`、`already-deleted` 或 `not-present`，回执 `deletion.json` 供中断后显式重试；后续 `up` 仍争用相同 inode，再重建环境。

并发操作返回 `LOCK_HELD`；未知/损坏登记返回 `ENVIRONMENT_UNREGISTERED`，未知子项返回 `ENVIRONMENT_UNKNOWN_OBJECT`，符号链接/特殊对象返回 `ENVIRONMENT_UNSAFE`，外来 PID 返回 `ENVIRONMENT_FOREIGN_PROCESS`，变化中的登记返回 `ENVIRONMENT_CHANGED`。这些情况先保留现场、核对归属。没有有效登记的陌生目录不会被自动认领。文件占用或删除中断返回 `ENVIRONMENT_DELETE_FAILED`，关闭占用该环境文件的程序后重试同一命令，不删除锁来恢复。

## 复现包与基线

本地文件闭环已实现，不需要云存储或模型 Key。`repro capture/inspect/restore/verify` 分别负责采集、校验、恢复、显式执行声明式 HTTP 步骤；生成和恢复均不自动声称问题已复现。

完整示例：保存“两个编辑现场先后保存，旧版本返回 `VERSION_CONFLICT`”的触发前起点。先 `up`，再从现有业务库读取实际任务引用创建 context（下面为 macOS / Git Bash，PowerShell 可将 JS 保存为仓库根临时 `.mjs` 后执行）：

```sh
node tools/xj-dev/xj-dev.mjs up --json
node --input-type=module <<'JS'
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {resolveContext} from './tools/xj-dev/src/commands.mjs';
import {databaseDriver} from './tools/xj-dev/src/repro-data.mjs';
const context = resolveContext();
const Driver = databaseDriver(context.repo.server);
const db = new Driver(context.env.database, {readonly: true});
const row = db.prepare("SELECT * FROM attempts WHERE course_id='synthetic-textscope-c' LIMIT 1").get();
const attempt = JSON.parse(row.attempt_json);
const generation = db.prepare('SELECT recovery_generation FROM application_control').get().recovery_generation;
db.close();
const body = {recoveryGeneration: generation, expectedWorkspaceRevision: attempt.workspaceRevision,
  clientId: 'stale-editor', clientSeq: 1,
  operations: [{kind: 'create', clientFileKey: 'first', path: 'stale-editor.txt', text: 'first tab saved'}]};
const spec = {formatVersion: 'xj-repro-context/1', code: {paths: []},
  data: {scope: {courseIds: ['synthetic-textscope-c'], userIds: ['synthetic-teacher', 'synthetic-student'], attemptIds: [row.attempt_id]}},
  scenario: {title: '旧编辑现场保存冲突', start: 'before-trigger', expected: '旧版本不覆盖新保存', observed: 'HTTP 409 VERSION_CONFLICT',
    capabilities: {execution: 'not-required', models: 'not-required'}, steps: [
      {actorId: 'synthetic-student', method: 'POST', path: `/api/attempts/${row.attempt_id}/sync`, body, expect: {status: 200}},
      {actorId: 'synthetic-student', method: 'POST', path: `/api/attempts/${row.attempt_id}/sync`,
        body: {...body, clientSeq: 2}, expect: {status: 409, errorCode: 'VERSION_CONFLICT'}}]}};
const file = join(context.home, 'stale-editor-context.json');
writeFileSync(file, JSON.stringify(spec, null, 2));
console.log(file);
JS
node tools/xj-dev/xj-dev.mjs repro capture --context ~/.xunjie/xj-dev/stale-editor-context.json --out ~/.xunjie/xj-dev/stale-editor.zip
node tools/xj-dev/xj-dev.mjs repro inspect ~/.xunjie/xj-dev/stale-editor.zip
node tools/xj-dev/xj-dev.mjs repro restore ~/.xunjie/xj-dev/stale-editor.zip --digest sha256:<capture返回的完整摘要>
# 审阅恢复结果的源码后，用返回的新工作树路径继续；旧环境保持原样。
node tools/xj-dev/xj-dev.mjs up --worktree "<返回的environment.worktree>"
node tools/xj-dev/xj-dev.mjs repro verify ~/.xunjie/xj-dev/stale-editor.zip --worktree "<返回的environment.worktree>"
```

路径以输出为准；`XJ_DEV_HOME` 改根时同步调整示例路径。`restore --target <不存在的目录>` 可指定新工作树。正常依赖按锁安装，恢复本身不会运行 `npm`、任何包内脚本、Git hook/filter、schema 迁移或旧队列；`up` 是审阅后的单独操作。`verify` 仅在匹配包摘要的已恢复本地环境中，使用重新生成的角色身份发送同源 HTTP 请求；登录及每一步均以同一 home 的 `ca/ca-cert.pem` 严格校验服务器证书，不生成 CA 或修改全局信任。调用可信 CLI 时用 `--worktree <新恢复target>` 明确目标，保持原 `XJ_DEV_HOME`。回执记录真实状态/错误码，不记录 Cookie、CSRF 或密码；缺失、无效或不匹配的 CA 不产生新的成功验证回执。

恢复以真实父目录与目标 `basename` 组合规范路径，预检查、Git 工作树、数据环境 ID 和目标预留使用同一路径，支持盘符根目录下的新目录。目标父目录中的 `.xj-repro-restore-<ID>.lock/` 使用永久 SQLite OS 锁，跨 `XJ_DEV_HOME` 互斥；竞争者返回 `LOCK_HELD` 或 `TARGET_EXISTS`。释放锁保留目录，请勿删除正在使用的锁。失败只回滚本次拥有的新工作树、数据和 Git 工作树登记，保留已有环境。

采集契约：

- `code.roots` 可缩小源码范围，默认包含两个工程、xj-dev 和根规范；`code.paths` 只列必要的未提交或选定未跟踪文件，未选差异保持提交版本。自包含 `code/source.bundle` 携带所选源码快照，未推送源码无需接收方取得原提交；原 SHA 只作来源，不携带历史或作者身份。源码与 bundle 摘要按原始字节校验。
- `data.scope` 必须给出 `courseIds/userIds/attemptIds`。工具从一致 SQLite 读取结果按白名单和业务引用构建新库，原库的页面、会话、密码、个人模型、节点绑定、执行/模型队列与其他成员记录均不分发。选中任务的幂等绑定、原回执和对应审计作为必要依赖保留，支持成功保存后以相同 `clientId/clientSeq`、新 `idempotency-key` 重试；同课程其他成员及同成员其他任务的绑定和自由文本不随之扩大采集。恢复后账号名为 `repro-<摘要前缀>`，新密码只在新环境的 `secrets/baseline-accounts.json`。无法安全表达的引用直接失败。
- `assets` / `evidence` 是明确选择的文件数组，如 `[{"path":"relative/file.txt","name":"notes.txt"}]`；默认均为空。附件采集时间分别记录，缺资源或疑似秘密会拒绝。SQLite 一致视图不代表跨存储原子快照，缺失的个人模型/浏览器/外部服务条件在清单中明确列出。
- 仅依赖条件摘要采用 `sha256:utf8-lf/v1`（仅归一化 CRLF→LF），同时核对接收工作树和已验证 bundle 的实际锁文件，支持 Windows 干净 checkout 的行尾变化；真实锁内容变化在发布新目标之前拒绝。ZIP、源码和资源摘要始终保留原始字节规则。
- `scenario.start` 为 `before-trigger` 或 `after-incident`。后者、`externalUncertainty: true`，或声明执行/模型能力为必需时，自动验证保持 `unverified`，能力需单独准备。`inspect` 和 `verify` 均拒绝空或无效步骤；非空自然语言步骤可保存，自动验证只接受示例中的 HTTP 数据格式，并要求实际观察到全部步骤结果。可识别的无效 synthetic fixture 保留，真实秘密拒绝。
- 已完成的同请求 ZIP 再次 `capture` 只校验并返回 `reused: true`，不会从变化后的现场重新采集。修改内容要用新文件名。ZIP 限制为 128 MiB、展开总量 256 MiB、单文件 64 MiB、10000 文件，拒绝路径越界、特殊文件和跨平台路径冲突。

本地基线版本保存在 `XJ_DEV_HOME/baselines/<version>/`，发布只影响本机目录：

```sh
node tools/xj-dev/xj-dev.mjs baseline publish --context ~/.xunjie/xj-dev/stale-editor-context.json --version course-b1
node tools/xj-dev/xj-dev.mjs baseline list
node tools/xj-dev/xj-dev.mjs baseline use course-b1 --target "<新的工作树绝对路径>"
```

同名版本不可覆盖；`latest` 不作为可变指针。`use` 验证兼容后返回新工作树和新数据副本，Agent 在该路径继续开发；原工作树、浏览器与数据保留，其他工作树不自动升级。发布基线也不会把未验证的场景变成已复现。

用于课程起点的基线 context 可显式设置 `data.includeUnstartedAssignments: true`。除选中 attempt 所需任务外，额外包含选定 `courseIds/userIds` 范围内、当前尚无任何 attempt 的 assignment 及必要 activity，避免只分发已打开任务而漏掉未开始任务。仍需有效的非空 `data.scope.courseIds/userIds/attemptIds`；范围外成员、其他已开始任务的 attempt/作品和旧执行队列不会因此加入，原有引用与秘密检查继续生效。该选项只接受布尔值，默认关闭，普通 repro 的选定 attempt 范围不变；启用后清单记录 `data.includeUnstartedAssignments: true`。

公开模块供文件传输复用：`captureRepro(context, {contextFile, out})`、`inspectRepro(file, {expectedDigest})`、`restoreRepro(context, {file, target, expectedDigest})`，位于 `src/repro.mjs`。返回 `package: {path, digest, bytes, formatVersion, manifest}`；格式 `xj-repro/1`，整个 ZIP 摘要为 `sha256:<64位hex>`。完整文件先通过 `inspectRepro`，再登记/传输；重试复用原 ZIP。

0.2.0 复现实测（2026-10-23）：从源码提交 `fde601f` 的默认范围（812 文件）重采两个触发前包。macOS 与 Windows 11 / Node 24.21.0 均通过公开 CLI `inspect → restore → up → verify`：旧编辑现场为 `200 → 409 VERSION_CONFLICT`；成功保存后的相同 `clientId/clientSeq`、新 `idempotency-key` 重试为 `200`。包生成和恢复结果均保持 `unverified`，只有实际观察完声明步骤的独立回执记录 `verified`。验证器每次 HTTPS 请求使用独立连接，不自动重试业务请求。

| 0.2.0 正式包 | 完整 ZIP 摘要 |
| --- | --- |
| `mac-scene.zip`（旧编辑现场） | `sha256:eb654e222b866061c186d20886eb1bfd956b2aa461ed64c5c1af4195e63de67e` |
| `retry-scene.zip`（成功保存后重试） | `sha256:7f707608be89a003b1bbd7785b85f69abe277c8ba739cdceb3d93145a9b15006` |

macOS 完整 xj-dev 回归为 68 total / 67 pass / 1 skip（Windows 盘符根目录专用）；Windows 复现专项为 18/18，含同/异 CLI home 并发、失败回滚、空步骤拒绝、bundle 锁内容交叉校验和盘符根目录恢复。两种包的独立公开 CLI 验收在两端各 2/2。Windows 使用本票独立依赖副本和真实 CRLF checkout；恢复未运行安装脚本。0.1.0 历史证据保持冻结。浏览器交互、真实执行节点、模型响应与教学效果未在此项验收。

专项测试：`node --test tools/xj-dev/tests/repro.test.mjs tools/xj-dev/tests/repro-restore.test.mjs tools/xj-dev/tests/repro-e2e.test.mjs`。设置 `XJ_REPRO_EXPORT_DIR` 可从 e2e 导出版本冲突和成功同步后重试两类触发前 ZIP 与实际发送端结果；跨机传递文件后，设置 `XJ_REPRO_TRANSFER_ZIP`、`XJ_REPRO_TRANSFER_DIGEST`、`XJ_REPRO_DEPENDENCIES_FROM`（锁内容一致的已安装工程根），运行 `node --test tools/xj-dev/tests/repro-transfer.mjs`，通过公开 CLI 验证接收端。`XJ_REPRO_TRANSFER_RESULT` 可指定对应发送端结果 JSON（重试包必须指定）；`XJ_REPRO_TRANSFER_EVIDENCE` 可保存接收端实际观察结果。它要求真实材料，不以替身补齐。测试各自停止进程并清理临时工作树、数据和依赖链接；盘符根目录用例仅在 Windows 创建带随机 ID 的本测试目标，macOS 跳过该用例。

常见失败：`DIGEST_MISMATCH` 重新取得正确文件；`RESOURCE_MISSING` 补齐范围或附件；`LOCKFILE_MISMATCH`/`SCHEMA_MISMATCH`/`TOOL_VERSION_MISMATCH`/`NODE_VERSION_MISMATCH` 使用清单对应条件，保持旧环境；`TARGET_EXISTS` 选新目录；`LOCK_HELD` 等待目标操作结束后重试，勿删除使用中的锁；`UNSAFE_PATH`/`SECRET_DETECTED`/`SCOPE_VIOLATION` 修正采集范围后新建包；`BASELINE_EXISTS` 发布新版本；`NOT_RESTORED`/`ENVIRONMENT_NOT_RUNNING` 在返回的恢复工作树审阅并 `up`。失败不会覆盖当前分支或业务库。

## 能力边界

| 能力 | 状态 |
| --- | --- |
| 前端（HMR 热更新） | 可用，经同一 HTTPS 入口 |
| 业务 API | 可用，真实 teaching 后端源码直接运行 |
| 运行/仿真执行节点 | 未接线：运行请求明确返回 `RUNTIME_NOT_READY` |
| 个人/教师模型调用 | 未配置凭据，调用停用 |

## 测试

```sh
# 需要受管 Node 24.21.0（doctor 会报告定位结果）
cd tools/xj-dev && npm test
```

单元测试覆盖路径/端口/锁/进程归属/envelope；集成测试用临时 `XJ_DEV_HOME` 起真实双环境，覆盖全教学闭环、安全断言（CSRF/Origin/匿名）、隔离、幂等、端口冲突与重启保数据。

浏览器验收（真实 UI 闭环，需干净基线）：

```sh
node tools/xj-dev/xj-dev.mjs up
cd apps/web
XUNJIE_XJ_DEV_URL=https://127.0.0.1:<网关端口> npx playwright test xjDevBaseline
```

## 常见失败与恢复

| 失败 | 处理 |
| --- | --- |
| `NODE_VERSION_MISMATCH` | 按输出安装精确 Node 24.21.0 到受管目录，或设 `XJ_DEV_NODE_24` 指向它 |
| `repro/DEPENDENCIES_NOT_READY` | 当前可信接收 checkout 的数据库依赖缺失或 native 模块无法加载，schema 尚未检查、恢复目标未发布。按 `recovery` 在该 checkout 显式运行 `doctor --worktree <可信checkout>`，再运行 `up --worktree <可信checkout>`；后者按锁文件准备依赖、启动本地服务并通过健康检查。成功后重试 `restore`，不从包内执行安装或脚本 |
| `repro/CA_MISSING` / `repro/CA_INVALID` / `repro/GATEWAY_TLS_INVALID` | 核对可信 CLI 的 `--worktree` 是否为新恢复目标、`XJ_DEV_HOME` 是否与该环境一致，以及受管 CA 与网关证书是否匹配；缺失或损坏时保留现场并恢复匹配材料，不轮换根或关闭 TLS 校验。未认证服务身份时不发送登录凭据，原验证回执保持 |
| `PORT_IN_USE` | 停止占用进程后重试；若占用者是本环境残留进程，先 `down` |
| `HEALTH_TIMEOUT` | 看环境目录 `logs/` 下对应组件日志 |
| `BASELINE_FAILED` | 重试 `up`；曾成功登记的环境可显式 `delete` 后 `up`，无有效登记时保留现场检查 |
| `BASELINE_MARKER_MISSING` / `BASELINE_MARKER_INVALID` / `BASELINE_CREDENTIALS_MISSING` / `BASELINE_CREDENTIALS_INVALID` / `BASELINE_INCOMPLETE` | 保留已有数据库与凭据，从可信备份恢复匹配的标记/账号材料，不自动重置账号或业务数据 |
| `CA_INCOMPLETE` / `CA_INVALID` | 保留 `home/ca` 与永久锁，恢复同一根的配对材料；不删除或轮换已受信任 CA |
| `CERTIFICATE_STAGING_UNREGISTERED` | 发现 096 遗留且无归属记录的 `tls/.initialize-*`，原对象保持；核对来源与归属后再决定恢复，工具不按目录名前缀或 PEM 内容自动认领/清理 |
| `CERTIFICATE_UNSAFE` | TLS 目录或固定暂存对象类型/归属不符，或存在符号链接、硬链接；整批候选保留，先检查现场，不放宽未知路径保护 |
| `GATEWAY_TLS_INVALID` / `GATEWAY_RESTART_REQUIRED` | 在原工作树、同一 `XJ_DEV_HOME` 和 instance 执行 `down` 后 `up`，重载修复后的叶证书；保留原 CA、数据与入口，不接管外来进程 |
| `LOCK_HELD` | 另一进程正在操作同一锁；等待后重试，进程退出会自动释放 OS 锁，勿删除锁目录 |
| `LOCK_LEGACY` | 遇到已退出 holder 的有效旧 JSON 锁；停止所有旧版 CLI、确认无操作后，将该文件移到原路径之外保留，再使用新版重试 |
| `LOCK_UNSAFE` | 锁路径未知、损坏、尚未写完、是符号链接，或内部不是工具专用 SQLite；原对象保持不动，停止相关 CLI 后检查权限、路径和内容并保留现场，不删除业务库 |

### 锁格式与中断恢复（0.2.0）

`acquireLock(...).release()` 保持同步接口。每个锁路径（环境的 `lock`、基线的 `publish.lock`、共享 CA 的 `home/ca/initialization.lock`）现在是永久目录，内部 `mutex.sqlite` 仅保存工具锁标识，与业务 `data/xunjie.sqlite` 无关。精确 Node 24.21.0 的内置 `node:sqlite` 在获取锁时延迟加载，普通 CLI 可先定位并转入受管 Node；不增加依赖或常驻服务。

首次本地基线先持久保存随机凭据，再构造私有数据库与标记，最后发布数据库。初始化中断时复用已保存的凭据；已有数据库缺少完整材料会明确失败并保留现场。共享 CA 在 home 级锁内完成同代配对发布，中断后只恢复可验证的同一根；叶证书修复时 `up` 仅重启本环境 gateway，保持端口、Origin、数据与其他组件。若此前在磁盘修复后中断、运行进程仍持旧叶证书，严格 TLS 检查会拒绝假成功，按上表 down/up 恢复。

叶证书的新流程只使用 `tls/key.pending.pem`、`tls/cert.pending.pem` 和既有 `request.csr`、`extensions.txt` 固定暂存文件。重试在复用有效 leaf 前也整体验证这些候选，再清理当前用户的普通单链接文件；显式 `delete` 仅接受这些精确名称，并继续检查登记、类型、归属和进程。真实进程在生成、签发、发布阶段被 SIGKILL 后，重试再 delete 与直接 delete 均有行为回归覆盖；原 CA 与永久锁 inode 保留。

`096e7c6` 旧流程生成的随机 `tls/.initialize-*` 没有持久归属记录，无法安全自动迁移。即使名称或 PEM 内容形似工具产物，工具仍保留目录：`up` 明确返回 `CERTIFICATE_STAGING_UNREGISTERED`，`delete` 继续返回 `ENVIRONMENT_UNKNOWN_OBJECT`，不安全类型返回对应 unsafe 错误。此类历史现场需独立核实来源与归属；未知对象保持不动，不能通过放宽 allowlist 或递归删除恢复。新固定格式的中断恢复通过不代表旧随机目录已自动恢复。

首次创建先在锁目录的私有 `.initialize-*` 子目录中完成数据库，再用不覆盖目标的硬链接原子发布。多个创建者始终使用同一个已完整初始化的文件；目录创建或初始化期间被中断，下一次可继续初始化。持有期间保留 `BEGIN IMMEDIATE` 事务及连接，正常释放只关闭自身连接，异常退出由 OS 释放，不按 PID、文件年龄或解析失败删除锁。不同路径各自独立，释放后目录与数据库继续保留。需要支持 SQLite 文件锁与硬链接的本地文件系统；不能创建硬链接时会明确失败。

0.1.0 把非 JSON 当 stale 的删除逻辑无法非递归删除新目录，因此不能偷走新版锁。遇旧 JSON 时，新版不自动迁移或删除：活 PID 返回 `LOCK_HELD`，格式完整且 PID 已退出返回 `LOCK_LEGACY`，空文件、损坏或未知内容返回 `LOCK_UNSAFE`。升级时先停止所有旧版 CLI 操作，确认旧 holder 已退出，再将旧锁文件改名保存到锁路径之外，之后运行新版。PID 复用或无法确认归属时保留对象并检查，不根据时间猜测。不要在旧版 CLI 仍运行时移动锁，也不要通过删环境数据来处理锁失败。

内部 SQLite 的最终组件同样拒绝符号链接、外来数据库及非预期 `-journal`/`-wal`/`-shm` 文件，不执行未知数据库恢复。创建进程被强制结束可能留下未发布的 `.initialize-*` 目录，它们不持有公共锁；停完相关 CLI 后可将这些目录移出保留或清理，正常初始化的临时目录会自动清理。不要在 holder 存活时删除或替换公共锁目录/数据库。

上述未发布 SQLite 初始化目录的恢复说明仅适用于锁目录；TLS 旧随机暂存按其无登记的保留/报错边界处理。

工具版本同步升级为 `0.2.0`。复现包继续要求工具版本精确一致；冻结的 `0.1.0` 包不会被默认为兼容，应由对应版本恢复，或用新版重新采集场景。原包证据保持不变。

锁专项回归：`node --test tools/xj-dev/tests/operation-lock.test.mjs`。使用精确受管 Node，覆盖真实进程的创建/发布暂停、初始化与持有进程死亡、并发接管/重试、重复 release、不同锁、旧实现拒绝目录，以及旧 JSON、外来 SQLite 和符号链接保护。

2026-10-23 实测：macOS arm64 与实际 Windows x64 均在 Node 24.21.0 下通过锁专项 18/18，无跳过；每个平台都运行六进程累计 90 次临界区互斥检查，并实际强制终止创建、初始化、发布和持有阶段的进程。Windows 使用本票独立临时目录，未使用既有共享验收工程；文件符号链接与 junction 均实际验证。Linux 未测。该专项不涉及浏览器交互或教学效果。

平台状态：macOS 与 Windows 11 x64（10.0.26200.9711）已实机验收，均使用 Node 24.21.0。

Windows 实测结果（2026-10-23）：xj-dev 23/23；student 类型检查、构建及 684 项测试通过；teaching 类型检查、构建及 525 项测试通过（另有 24 项依赖外部执行环境的测试跳过）。Chromium 完成登录、课程、保存、冻结、提交、教师反馈和学生读取，并实际修改组件源码验证 HMR。另验证后端源码修改后仅 backend 重启、API 响应更新，以及 down 后自有 PID 全部退出、重启保留原反馈。验收结束已停止该环境，保留独立开发数据。执行节点、模型与教学效果不在本次验证范围内。
