# 循阶 Agent 插件体系与运行机制

> 本文用于快速建立对循阶 **Agent 插件（Plugin）** 的完整认知：它是什么、解决什么问题、包含哪些文件、如何在运行时安全装配、以及为什么“装上插件就能跑，却不会越权改代码或泄露规则”。

---

## 一、一句话定位：插件在循阶里是什么？

在循阶中，**Agent 插件是一份「声明式能力与方法指导包」（Manifest + Skill 文档 + 工具/Hook 声明）**：

- 它**向大模型提供场景化的工作方法、检查清单与约束**（通过内置 Skill Markdown）；
- 它**向宿主申请挂载某组受控的宿主内置工具与观测 Hook**；
- 它**不包含、也不允许执行任何插件自带的 JS/Shell 代码**——所有工具的真实执行代码均由平台宿主持有和裁决，插件只决定“哪类场景允许申请哪些工具，以及动手前必须先读完哪份 Skill”。

### 容易混淆的四类对象边界

| 对象 | 面向谁 | 运行在哪里 | 携带代码还是规则 | 与另外三者的关系 |
| --- | --- | --- | --- | --- |
| **Agent 插件（Plugin）** | 对话 Agent（LLM） | 宿主 Agent 运行时（按消息选用并锁定版本） | 声明式 JSON 清单 + Markdown Skill（**无插件可执行代码**） | 给 LLM 提供方法论、声明申请工具键与观测 Hook；例如用插件约束 Agent 如何设计课程组件或任务 |
| **课程组件（Course Component）** | 学生练习为主、教师装配复用 | 隔离 iframe（`hostApiVersion=1`）或受控执行器 | 不可变版本化的 HTML/CSS/JS、WASM 或原生适配器引用 | 是 `teacher-component-design` 插件**产出的成品**，跨课程可复用，不等于插件本身 |
| **教学产物（Teaching Artifact, WP09）** | 单次学习活动中的师生 | 隔离渲染宿主 | 单次活动临时生成的交互页，含 `activityId` 与实例数据 | 可经清洗剥离实例数据后提取成课程组件草稿 |
| **个人独立 Skill** | 个人自由对话 Agent | 本机技能库（`skills/*`） | 纯 Markdown 指导文档 | 不附带声明式工具装配策略与按消息版本号绑定（[agent-plugins.ts](../../../packages/contracts/src/agent-plugins.ts)） |

---

## 二、插件包结构与清单契约（`plugin.json`）

一个可分发的插件目录遵循固定结构（最多 **96 个文件**，总体积不超过 **512 KiB**）：

```text
<plugin-id>/
├── plugin.json                         # 必填：SchemaVersion=1 的清单声明
└── skills/
    └── <skill-id>/
        ├── SKILL.md                    # 必填：核心操作方法（建议 <= 4000 字节以便单次读完）
        └── references/                 # 可选：补充规范、样例与工艺手册
            └── *.md | *.txt | *.json | *.csv | *.yml | *.yaml
```

### 清单字段约束（见 [agent-plugins.ts](../../../packages/contracts/src/agent-plugins.ts)）

| 字段 | 规则与约束 |
| --- | --- |
| `schemaVersion` | 固定为 `1` |
| `id` | 小写字母开头、小写字母/数字/连字符，最多 64 字符；禁止 Windows 保留设备名（`con`/`prn`/`aux`/`nul`/`com0-9`/`lpt0-9`） |
| `version` | 三段语义化版本 SemVer（如 `6.2.0`），最多 40 字符 |
| `name` / `description` | 展示名称（1–80 字符）与说明（1–500 字符） |
| `scenarios` | 适用场景白名单（1–4 个）：`student-assistant`、`workspace-assistant`、`teacher-assistant`、`teacher-home-assistant` |
| `skills` | 声明的 Skill ID 列表（最多 16 个），每个 ID 都必须对应 `skills/<id>/SKILL.md` 且 YAML frontmatter `name` 与 `<id>` 一致 |
| `tools` | 申请挂载的工具键（最多 32 个，格式 `^[a-z][a-z0-9_]{0,63}$`），必须全部在宿主白名单与策略允许范围内 |
| `hooks` | 观测 Hook（最多 32 个），支持 `event`: `PreToolUse` / `PostToolUse`、`tool`: 已声明的 `tools` 成员、`handlerId`: 固定 `'record-tool-outcome'` |
| 最小非空 | `skills.length + tools.length + hooks.length > 0` |

---

## 三、核心运行机制（从安装到单轮执行）

整个插件生命周期由 **前端设置与按消息选用 → 本机存储与校验 → 按消息钉死版本 → 工具装配与强制先读门禁 → 历史泄露防护与观测 Hook** 六个环节闭环组成：

```mermaid
flowchart TD
    UI["1. 前端预览与选用\nPersonalPluginSettings / ComponentPluginSetup\nuseDraftPlugins (每条消息最多选 8 个)"]
    HTTP["2. 本机 HTTP 接口\nGET plugins · POST plugins/preview\nPOST plugins/install · POST plugins/enable"]
    STORE["3. 校验与版本归档\nvalidatePluginPackage (SHA-256 + 工具策略)\nagent-plugins/<identityDigest>/<id>@<version>.json"]
    PIN["4. 提交消息钉死版本\nprepareInputContext -> plugins.pin()\nhostContext.pluginDigests 写入 digest + version"]
    ASM["5. 按轮次装配工具与门禁\nassemblePluginTools -> 注入 plugin_skill_read\n包装业务工具: canRead() + hasReadPluginSkill()"]
    RUN["6. 模型执行与收尾\n先调 plugin_skill_read 读满 SKILL.md 全字节\n再放行工具执行 + record-tool-outcome Hook\n下轮 authorizeHistory 隔离历史原文"]

    UI --> HTTP --> STORE
    STORE -->|"消息提交时"| PIN --> ASM --> RUN
```

### 3.1 安装前静态校验与不可变版本归档（[agent-plugins.ts](../../../packages/product-runtime/src/agent-plugins.ts)）

1. **包结构与 Skill 元数据校验（`validatePluginPackage`）**：
   - 文件路径查重（大小写不敏感）、校验 `plugin.json` Schema、确认每个 `manifest.skills` 都有非空 `SKILL.md` 且仅允许 `SKILL.md` 或 `references/*.{md,txt,json,csv,yml,yaml}`。
   - 调用 `parseTeachingSkillPackage` 解析每个 Skill 的 frontmatter，强制 `skill.metadata.name === skillId`。
2. **工具白名单与战略策略检查（`contributionKeys` + `PLUGIN_TOOL_POLICIES`）**：
   - 宿主仅认 13 个受控工具键（如 `design_course_component`、`build_course_component`、`save_task_design`、`read_course_task`、`read_plugin_info` 等）。
   - 受策略约束的核心工具会进一步检查：**归属插件 ID 匹配**（防仿冒）、**适用场景白名单**（如 `save_task_design` 只能出现在 `teacher-assistant`）、**版本号兼容性**、**必带 Skill / 工具 / Hook 声明齐备**。
3. **内容指纹与双文件归档（`createAgentPluginStore`）**：
   - 所有文件按路径字典序排列计算 `canonicalDigest(files)`（64 位小写 SHA-256），安装时必须与预览阶段返回的 `expectedDigest` 一致。
   - 存储路径按主体隔离：`agent-plugins/<canonicalDigest({ environmentId, spaceId, principalId })>/`，同时写入当前激活指针 `<pluginId>.json` 与**不可变版本档案 `<pluginId>@<version>.json`**。
   - **身份冲突保护（`identity-conflict`）**：如果同一个 `<pluginId>@<version>` 曾安装过，再次安装相同版本号但内容 SHA-256 发生变化时直接拒绝，必须升级 `version` 才能安装新版。

### 3.2 HTTP 管理接口与前端选用入口

- **后端路由**（[learning-http/index.ts](../../../packages/product-runtime/src/learning-http/index.ts)）：
  - `GET plugins`：列出当前主体已安装的插件目录 entry（不含源码全文）。
  - `POST plugins/preview`：校验本地目录并计算 `digest`，返回 `PluginCatalogEntry` 预览。
  - `POST plugins/install`：核验 `digest` 后原子落盘并默认 `enabled: true`。
  - `POST plugins/enable`：按 `(pluginId, version)` 切换启用状态（`enabled: boolean`）。
  - 以上接口统一校对 `x-xj-expected-subject` 头，且 `preview/install/enable` 在只读模式下拒绝。
- **前端入口**：
  - **插件管理**：[PersonalPluginSettings.tsx](../../../apps/web/src/product/PersonalPluginSettings.tsx) 支持「选择本地目录（`webkitdirectory`）→ 预览清单与 Skill/Tool/Hook → 确认安装 → 启用/停用/搜索」。
  - **组件设计一键准备**：[ComponentPluginSetup.tsx](../../../apps/web/src/product/ComponentPluginSetup.tsx) 在检测到未安装或低于内置版本的组件插件时展示就地安装/升级按钮（详见 [课程组件设计插件说明](teacher-component-design.md)）。
  - **对话草稿按消息选用**：[useDraftPlugins](../../../apps/web/src/product/plugins.ts) 从已启用且 `scenarios` 匹配当前对话场景的插件中过滤可选列表，允许教师或学生在**每条消息**维度的草稿里自由勾选（上限 8 个，`pluginReferencesSchema`）。

### 3.3 按消息固定版本（Per-Message Pinning）

在长会话、多步工具调用或中途更新插件版本的场景下，循阶通过 [product-agent.ts](../../../packages/product-runtime/src/product-agent.ts) 保证**单条消息从头到尾遵循完全相同的插件快照**：

1. **消息入队钉死**：用户提交消息进入 `prepareInputContext` 时，宿主调用 `plugins.pin(identity, refs, session.scenario)`，读取当下已启用且场景匹配的插件，把 `{ [pluginId]: { digest, version } }` 写入不可篡改的 `hostContext.pluginDigests`，并把输入里的 `pluginRefs` 版本号对齐为实际选定版本。
2. **工具装配回溯读档**：同一 Turn（含澄清追问恢复 `resumedInput`）执行每一 Step 时，`plugins.resolve(...)` 根据 `hostContext.pluginDigests` 精确读取 `<pluginId>@<version>.json`（即使磁盘上的 `<pluginId>.json` 已被用户后续更新），再逐项校验：① `current.enabled` 仍为真；② `digest` 与 `version` 一致；③ 场景匹配。
3. **对话历史作用域隔离**：`plugins` 元数据摘要同样混入 `context()` 返回的 `historyScope` 哈希，避免插件组合切换后错误复用不匹配上下文。

### 3.4 工具按需装配与「先读完 Skill 才放行」门禁

```mermaid
sequenceDiagram
    participant Model as 大模型
    participant Wrap as assemblePluginTools 包装层
    participant Store as AgentPluginStore
    participant Tool as 宿主业务工具实现

    Model->>Wrap: 调用业务工具（如 design_course_component mode=detail）
    Wrap->>Store: store.canRead(identity, plugin)
    alt 插件已停用或版本不匹配
        Wrap-->>Model: StorageError('forbidden')
    else 仍可执行
        Wrap->>Wrap: hasReadPluginSkill 核查同 turnId+inputId 是否读满所需 SKILL.md 字节
        alt 尚未读完必读 Skill
            Wrap-->>Model: error (reason='skill-required'): 先用 plugin_skill_read 读完 Skill
            Model->>Wrap: plugin_skill_read(pluginId, skill, path='SKILL.md')
            Wrap-->>Model: 返回内容片段 + offset/byteLength/totalByteLength
        end
        Model->>Wrap: 再次调用业务工具
        Wrap->>Tool: 放行执行真实工具逻辑
        Tool-->>Wrap: 返回执行结果 + 触发 observe Hook
        Wrap-->>Model: 工具回执
    end
```

这里有三个关键工程细节：

1. **工具来源由宿主决定（`assemblePluginTools`）**：插件 manifest 只写工具键名（`manifest.tools`）；真实实现先从当前场景内置工具（`sceneTools`）查表，未内置的按需工具才交给场景自己的 `scene.pluginTools(input, unresolvedKeys)` 按当次会话动态构造（例如教师组件工作流工具）。若某个声明工具在当前场景找不到实现，会在 `context.facts.plugins` 中标记 `available: false` 与 `missingTools`，该插件不生效。
2. **按字节覆盖度强校验（`hasReadPluginSkill`）**：宿主自动向可用工具列表追加 `plugin_skill_read`（每次最多读取 **4,000 字节**，返回 `offset`、`byteLength`、`totalByteLength` 与 `source.inputId`）。当模型调用受 `PLUGIN_TOOL_POLICIES` 保护的业务工具时，`hasReadPluginSkill` 会扫描同一 `turnId` 下所有 `toolName === 'plugin_skill_read'` 且 `source.inputId === inputId` 的成功结果，把 `{ offset, end }` 区间排序合并，**必须从 `0` 连续覆盖到 `totalByteLength`（100% 读完）** 才放行；否则拦截并返回 `reason: 'skill-required'`。
3. **只读自省工具 `read_plugin_info`**：如果插件声明了 `read_plugin_info` 且宿主未单独覆盖，装配层会自动合成只读版本供模型查询“本条消息选用了哪些插件及版本号”。

教师课程会话还可通过 `activate_plugin` 按需启用内置任务设计插件。首次只披露能力摘要，启用后再读取随包 Skill 并提供 `prefill_task_design`。只有教师明确要求立即保存时才提供 `save_task_design`。预填和同页审阅本身不会保存草稿，正式发布仍由教师在发布窗口确认。

### 3.5 历史防泄露与非侵入观测 Hook

- **历史裁剪保护（`authorizeHistory` in [product-agent.ts](../../../packages/product-runtime/src/product-agent.ts)）**：
  - `plugin_skill_read` 读出的插件原文带有受限来源标记（`source.kind === 'plugin-skill'`）。
  - 在后续轮次或插件被停用后，`authorizeHistory` 会核查 `entry.turnId === input.turnId`、当前 `inputId` 及 `store.canRead()`：凡不属本轮本条消息或插件已无权读取的 `plugin_skill_read` 调用及以其为来源的派生消息，全部从模型可见历史中剔除，防止跨轮次越权泄漏受版权或约束敏感的插件文本。
- **观测 Hook（[plugin-observations.ts](../../../packages/product-runtime/src/plugin-observations.ts)）**：
  - 当前支持 `PreToolUse` / `PostToolUse` 绑定 `record-tool-outcome`。
  - `observe(event)` 外层包裹 `try/catch`，内部经由容量上限 **128 条** 的异步单写队列（`createPluginObservationQueue`）向 `process.stderr` 输出结构化 JSON 观测日志（超限统计 `plugin-tool-observations-dropped`），**永远不阻塞、也不篡改工具本身的执行与返回值**。

---

## 四、当前已内置插件一览

仓库根目录 `plugins/` 下目前随版本内置了 2 个教师侧插件：

| 插件 ID | 名称 | 当前版本 | 适用场景 | 声明 Skill | 声明工具与 Hook | 详细文档 |
| --- | --- | --- | --- | --- | --- | --- |
| **`teacher-component-design`** | 课程组件设计 | **6.2.0** | `teacher-assistant`、`teacher-home-assistant` | `course-component-design`、`component-design-review` | `design_course_component`、`build_course_component` | [课程组件设计插件说明](teacher-component-design.md) |
| **`teacher-task-design`** | 任务设计 | **1.0.0** | `teacher-assistant` | `project-lesson-design` | 工具：`read_course_task`、`read_design_material`、`save_task_design`、`preview_course_release`、`read_course_release_result`<br>Hook：`PostToolUse(save_task_design)` | [plugin.json](../../../plugins/teacher-task-design/plugin.json) · [SKILL.md](../../../plugins/teacher-task-design/skills/project-lesson-design/SKILL.md) |

---

## 五、关键源码索引

| 层次 | 职责 | 源码路径 |
| --- | --- | --- |
| **契约 Schema** | 清单、包结构、版本、Hook、目录项 Zod 定义 | [agent-plugins.ts](../../../packages/contracts/src/agent-plugins.ts) |
| **运行时存储与装配** | 包校验、工具战略策略、版本固定、Skill 读全字节门禁、`plugin_skill_read` | [agent-plugins.ts](../../../packages/product-runtime/src/agent-plugins.ts) |
| **Hook 观测队列** | 非侵入有界异步观测日志队列 | [plugin-observations.ts](../../../packages/product-runtime/src/plugin-observations.ts) |
| **Agent 调度宿主** | `pin`、场景工具按需加载、`historyScope` 隔离、`authorizeHistory` | [product-agent.ts](../../../packages/product-runtime/src/product-agent.ts) |
| **HTTP API** | `plugins`、`plugins/preview`、`plugins/install`、`plugins/enable` | [learning-http/index.ts](../../../packages/product-runtime/src/learning-http/index.ts) |
| **前端接入** | 目录导入、Catalog 缓存、草稿按消息选用、个人插件管理与组件设计器安装升级 UI | [plugins.ts](../../../apps/web/src/product/plugins.ts) · [PersonalPluginSettings.tsx](../../../apps/web/src/product/PersonalPluginSettings.tsx) · [ComponentPluginSetup.tsx](../../../apps/web/src/product/ComponentPluginSetup.tsx) |
| **自动化测试** | 插件存储/门禁/历史隔离与 v6 契约回归测试 | [agent-plugins.test.mjs](../../../packages/product-runtime/test/agent-plugins.test.mjs) · [agent-plugins-v6.test.mjs](../../../packages/product-runtime/test/agent-plugins-v6.test.mjs) |
