# 课程组件设计插件说明（`teacher-component-design` `v6.3.3`）

> 本文系统介绍循阶内置插件 `teacher-component-design` 的**职责定位、包结构、版本演进、安装与升级机制、工作流状态机、双层沙箱视觉工艺及多轨发布门禁**，帮助产品、教研与开发快速掌握「插件如何驱动 Agent 设计出合格且美观的课程组件」。
>
> 若需先了解循阶插件系统的底层规则，请先阅读 [插件体系与运行机制](plugin.md)。

---

## 一、定位与核心价值

### 1.1 它解决什么问题？

在没有专用插件与工作流约束时，通用对话大模型生成教学交互页常见问题有三类：
1. **重造轮子**：未盘点本机组件库已有资产，动辄从零写一份新组件；
2. **契约与状态混乱**：把只读材料与学生作品混入持久状态、缺少工作区 Agent 可读投影或语义引用声明，无法跨课程稳定复用；
3. **视觉与交互粗糙**：“黑按钮满屏”、`<textarea>` 被压成单行、不兼容深色模式、手机窄屏横向溢出、缺少键盘路径或「作答即穿帮」。

**`teacher-component-design` 插件**的作用，正是把循阶的**教学设计收敛流程、前端 `DESIGN.md` 视觉工艺、[WP10 四大契约规范](../../student-agent-implementation/specs/wp10-course-component-design.md) 以及双层真机门禁**装配成一套可版本化演进的引导体系：

- **同时覆盖两个教师入口**：既可用于课程内的 **教师助手（`teacher-assistant`）**，也可用于跨课程的 **教师主页助手（`teacher-home-assistant`）**；
- **产出的是「可复用课程组件」**：最终输出通过真机验收的 `formatVersion: 4`（或 `1`）不可变组件包并自动存入本机教师组件库草稿，而不是仅停留在对话框里的一次性 HTML；
- **双模态协同**：左侧对话由插件驱动的 Agent 逐阶段收口，右侧设计器同步支持契约表单或开发者源码微调（[ComponentDesigner.tsx](../../../apps/web/src/teacher-space/ComponentDesigner.tsx)）。

---

## 二、插件包构成与文件字节预算

当前内置清单位于 [plugins/teacher-component-design/plugin.json](../../../plugins/teacher-component-design/plugin.json)：

| 字段 | 值 | 说明 |
| --- | --- | --- |
| `id` | `teacher-component-design` | 插件唯一标识 |
| `version` | `6.3.3` | 当前内置版本（详见下节能力演进） |
| `scenarios` | `teacher-assistant`、`teacher-home-assistant` | 同时适配课程助手与教师主页助手 |
| `skills` | `course-component-design`、`component-design-review` | 设计流程主 Skill + 审查与验收 Skill |
| `tools` | `design_course_component`、`build_course_component` | 盘点/规划/细化工具 + 构建/修复/真机验收工具 |

### 目录结构与文件分工

```text
plugins/teacher-component-design/
├── plugin.json                                                      (537 B)
└── skills/
    ├── course-component-design/                                     # 主流程：盘点 -> 方案 -> 细化 -> 制作/修复
    │   ├── SKILL.md                                                 (3,948 B <= 4,000 B，单次读完即解锁工具)
    │   └── references/
    │       ├── design-examples.md                                   (2,561 B：跨课程组件设计与契约实例)
    │       ├── visual-craft.md                                      (v6.2.0 新增，循阶视觉工艺与反模板规范)
    │       ├── graphics-and-data.md                                 (11,305 B：图形、图表与动画的绘制工艺与沙箱落点)
    │       ├── data-charts.md                                       (3,981 B：图表选型、可读性铁律与 ECharts 适配)
    │       └── interaction-craft.md                                 (2,177 B：拖拽替代、控件语义、焦点与图标可达性)
    └── component-design-review/                                     # 审查规范：视觉底线、键盘路径与浏览器步骤写法
        ├── SKILL.md                                                 (3,936 B <= 4,000 B，单次读完即解锁工具)
        └── references/
            ├── design-methods.md                                    (5,617 B：常见交互陷阱、可逆操作与几何对照自查)
            └── connections.md                                       (680 B：连线/接线类实验组件的端口与对照要点)
```

> **工程设计巧思**：`plugin_skill_read` 单次读取上限为 **4,000 字节**。两份核心 `SKILL.md` 均刻意控制在 ~3.8 KiB（严格 `< 4,000 B`），使模型**仅需 1 次工具调用**即可满足“读满全字节”放行门禁，再按需按路径异步读取更详尽的 `references/*.md`，兼顾首轮延迟与工艺完备性。

---

## 三、版本演进与宿主能力开关（`v1` → `v6.3.3`）

宿主通过 [course-component-design.ts](../../../packages/contracts/src/course-component-design.ts) 与 [component-plugin-tools.ts](../../../packages/agents/src/teacher-assistant/component-plugin-tools.ts) 中的语义版本探测函数决定装配哪些能力：

| 版本段 | 关键判断函数 | 解锁的核心能力 |
| --- | --- | --- |
| `v1–v3` | — | 早期声明式表单规范与独立连线工具 `build_connection_component`（v3 保留） |
| `v4.0 / v4.1+` | `supportsCourseComponentRevisions`（`>= 4.1`） | 作者自写 HTML/CSS/JS（`markup`/`css`/`script`）与定点增量修订工作流 |
| `v5.0+` | `supportsCourseComponentPlanning`（`>= 5.0`） | 分阶段工作流：`design_course_component`（`ask`/`confirm`/`detail`/`read`）前置门控 `build_course_component` |
| `v5.1+` | `supportsComponentDesignAudit`（`>= 5.1`） | 增加 `coverage`、`presentation`（开场视觉审查）、`retireScenarios`、`newTargetIds` 与失败稿局部修复 `mode=repair` |
| `v5.1.1+` | `requiresComponentReturnReview`（`>= 5.1.1`） | 增加 `returnPaths`（校验所有承诺的可逆动作如收起/撤回/复位是否双向有效） |
| `v6.0+` | `supportsComponentContracts`（`>= 6.0`） | 增加 `mode=inventory` 存量盘点、`mode=workspaceSource` 源码读取、**`formatVersion: 4` 四大契约**、`validateForPublication` 实屏外观门禁与自动存入组件库草稿 |
| **`v6.3.0`** | 实屏审稿 | detail 先绘制开场打样，再按核心情景采集操作中与结果图。支持视觉的固定模型收到图片，文字模型收到布局与验收反馈。 |
| **`v6.3.1`** | 分段续接与实屏复查 | 同轮按设计接续分段。草稿检查与发布检查分开，发布前重放已保存的交互情景，检查控件内文字是否越界。 |
| **`v6.3.3`** | 修订与审稿 | 同轮同方案沿用最新稿，保护教师手动修改。审稿同时查看桌面与 320 px 实屏，制作中显示已接收的参数字符数。 |
| **`v6.3.2`** | 缩短制作等待 | 插件技能读完后开放新建工具，细化预审失败可用 `retryId` 只替换有误的字段。制作沿用已确认的验收情景，两种宽度在独立浏览器中并行验收。 |
| **`v6.2.0`** | 视觉底座 | 升级双层沙箱视觉底座（6 类按钮角色 + `.xj-*` 布局/表面原语 + 多行文本域修复 + 宿主浅/深色 `themeMode` 同步），新增 `visual-craft.md` 与 `ComponentPluginSetup` 旧版更新引导 |

---

## 四、安装、版本检测与按需门禁策略

### 4.1 前端一键安装与旧版更新引导（[ComponentPluginSetup.tsx](../../../apps/web/src/product/ComponentPluginSetup.tsx)）

在新建或编辑课程组件的教师对话区（[ProductAgent.tsx](../../../apps/web/src/product/ProductAgent.tsx) 第 848 行）：
1. 前端通过 Vite `import.meta.glob('.../plugins/teacher-component-design/{plugin.json,skills/**/*.md}', { query: '?raw' })` 把仓库内置最新插件包打入应用资产，并记录 `BUNDLED_COMPONENT_PLUGIN_VERSION`（当前 `6.3.3`）。
2. 当 `!componentPlugin`（未安装）或 `isBundledComponentPluginOutdated(componentPlugin.version)`（如本机仍为 `6.1.0`）时，渲染 `<ComponentPluginSetup>` 横幅：
   - 未安装或版本不兼容：显示 **「安装并启用」**；
   - 已安装但版本低于 `6.3.3`：按启用状态分别提示 **「更新到 6.3.3」** / **「更新并启用」**，并附注新版能力说明。
3. 点击后在后台依次调用 `plugins/preview` → `plugins/install` → `plugins/enable`，全程无需手动找文件夹。

### 4.2 工具级先读 Skill 策略（[agent-plugins.ts](../../../packages/product-runtime/src/agent-plugins.ts)）

不同阶段调用工具前，宿主 `PLUGIN_TOOL_POLICIES` 强制检查不同的 Skill 阅读覆盖率：

| 工具名 | 调用模式（`mode`） | 必须先用 `plugin_skill_read` 读完的 Skill | 设计目的 |
| --- | --- | --- | --- |
| `design_course_component` | `inventory` / `read`（`v5.1+`） | **无（允许直查）** | 新建首轮可直接盘点组件库或读取选中阶段，减少无谓阻塞 |
| `design_course_component` | `ask` / `confirm` / `workspaceSource` | `course-component-design` | 确保对话提问方式与方案收口符合规范 |
| `design_course_component` | `detail` | `course-component-design` + `component-design-review` | 编写验收情景与视觉方向前必须掌握全部审查红线 |
| `build_course_component` | `read`（`v5.1+`） | **无（允许直查）** | 局部修改前可直接分段读旧稿源码 |
| `build_course_component` | 创建 / `edit` / `repair` | `course-component-design` + `component-design-review` | 生成和提交真实 HTML/CSS/JS 前必须双重对齐设计规范与验收底线 |

---

## 五、端到端工作流与门禁状态机

在 `v6.2.0` 下，插件与宿主工具共同构成一个带**前置盘点、静态预审、Chrome 真机验证与印台实屏校验**的完整闭环（源码见 [component-workflow.ts](../../../packages/agents/src/teacher-assistant/component-workflow.ts)）：

```mermaid
flowchart TD
    START["教师发起需求\n(新建共创 或 设计器「修改这版」)"] --> ROUTE{"新建还是修改?"}

    ROUTE -->|"新建"| INV["Step 0: design_course_component\nmode = inventory 盘点组件库\n优先复用 / 派生 / 改 Skill"]
    ROUTE -->|"已有组件微调"| WS["mode = workspaceSource\n读取 design / markup / css / script / html\n(校验 entrySha256 + version 防陈旧)"]

    INV -->|"需新建"| ASK["Step 1: mode = ask -> confirm\n聚焦 1 个关键取舍追问\n三向确认生成 planId"]
    WS --> DETAIL

    ASK -->|"选择「按此方案细化」"| DETAIL["Step 2: mode = detail\n锁定 layout + checks + coverage +\npresentation + returnPaths + v4 契约\npreflight & preflightContracts 静态预审 -> designId"]
    ASK -->|"选择「确认方案，先停在这里」"| PAUSE(["交付方案摘要并暂停\n可后续点「继续此方案」恢复"])

    DETAIL --> BUILD["Step 3: build_course_component\n渲染进双层沙箱壳\n(document.mjs + authored.mjs + authored-styles.mjs)"]
    BUILD --> CHROME["第一重门禁: Playwright Chrome 真机\n(verifyAuthoredComponent · 760px & 320px)\n起手控件 >=32x32 / Tab 可达 / 对比度 >=4.5:1\n零溢出 / 真实操作变化 / 拖放 & 可逆证据"]

    CHROME -->|"通过并完成组件包静态校验"| SAVE["存入组件库草稿\n返回可预览交互卡片"]
    CHROME -->|"未通过: 返回 draftId + 诊断"| REPAIR["build_course_component\nmode = repair 局部 edits 修复"] --> CHROME
    SAVE -->|"教师请求发布"| SEAL["完整发布验收\n浅深双色 x 760/320/360px 控件外观与字阶\n+ prepare 准备自检 + simulateComponentAgentRun"]
    SEAL -->|"全部通过"| PUBLISHED["发布不可变组件版本"]
    SEAL -->|"未通过"| SAVE
```

### 各阶段核心机制要点

1. **Step 0 存量盘点与工作区源码读取**
   - **`mode=inventory`**：查询本机教师组件库（返回 `componentId`、`title`、`summary`、`tags`、`capabilityLevel`、`status`、`latestVersion`、`usageCount`），发现贴近组件优先引导复用或派生草稿。
   - **`mode=workspaceSource`**（编辑态挂载 `componentWorkspace` 时启用，系统注入 `COMPONENT_WORKSPACE_SYSTEM_RULE`）：按 `section`（`design`/`markup`/`css`/`script`/`html`）每次切片 `6000` 字符读取正在修改的组件，若期间组件库已被更新（`entrySha256` 或 `version` 不一致）会立即拒绝陈旧修改并提示重新进入。

2. **Step 1 短方案确认（`ask` / `confirm`）**
   - `ask` 通过 `ctx.ask` 呈现 1 个影响教学设计的选择（最多 3 个快捷选项，同时保留自由文本与跳过），避免问卷轰炸。
   - `confirm` 用教师语言概括「学习目标、学生操作、反馈时机、怎样验收」，给出 **「确认方案，先停在这里 / 按此方案细化 / 我想调整方案」** 三个选项；选择暂停会保留 `planId`，后续点「继续此方案」恢复而不会越步执行。

3. **Step 2 详细设计与双层静态预审（`detail` -> `preflight` + `preflightContracts`）**
   - **教学与浏览器约束（[component-preflight.ts](../../../packages/agents/src/teacher-assistant/component-preflight.ts)）**：检查 `coverage` 全覆盖、`materialId !== entryId` 且 `#entryId` 真实参与操作、禁用/隐藏状态下不可误操作、拖放动作紧随落点验证、`returnPaths` 出现“原态 → 离开原态 → 再操作回到原态”的完整往返证据；修改旧组件时通过 `read targets` 核对已有元素 ID 并要求移除旧情景必须写明 `retireScenarios`。
   - **`formatVersion: 4` 四大契约一致性**：同步校验 `stateShape`（仅存需跨重开恢复的学生作品，只读材料走 `window.courseWork.materials`）、`semanticReferences`（如 `state-objects` 的 `listPath` 与展示字段是否全部落在 `stateShape` 内）、以及 `agentInterface`（只读状态投影 `stateViews`、观察视图与操作边界声明）。

4. **Step 3 草稿实操与静态校验；完整发布验收在教师发布时运行**
   - **第一重（[component-browser.ts](../../../packages/agents/src/teacher-assistant/component-browser.ts)）**：启动离线无网真机 Chromium（`channel: 'chrome'`），分别在 `760px`（桌面学习区）和 `320px`（手机窄屏）上实测：
     - 开场 `#materialId` 与 `#entryId` 唯一可见、未越界；
     - 起步控件有明确 ARIA 角色与可访问名称，从页面按 `Tab` 键可达，中心点可命中且热区 **≥ 32 × 32 CSS px**；
     - 主要材料文字与背景对比度 **≥ 4.5:1**（[component-contrast.ts](../../../packages/agents/src/teacher-assistant/component-contrast.ts)）；
     - 所有情景零报错、零 `alert/confirm` 对话框、横向溢出 `<= 1px`，且操作后确实引起可见变化。
   - **发布时（[component-presentation.ts](../../../packages/learning-space/src/courses/component-presentation.ts)）**：执行发布前印台全检 `validateForPublication`，涵盖：
     - 当声明 `agentInterface` 时自动运行 `simulateComponentAgentRun` 试跑检查声明视图/操作一致性及课程预测门禁脱敏策略；
     - 非 v1 包在隐形浏览器页运行 `reviewPreparation` 准备自检；
     - 在 **浅色（light）+ 深色（dark）双主题 × `760 / 320 / 360px` 三宽** 下加载同一组件，与独立可信底座基准页逐项比对计算样式——要求文本字号严守 `11/12/13/15/17/20/22/28/34` 九级阶梯，禁止覆写官方控件或输入域的圆角/边框/颜色/阴影/字族/高度，并校验 `h1–h3`、`.xj-mono` 以及 6 类按钮角色默认/悬停/激活态一致。
   - **失败自愈（`mode=repair`）**：若草稿实操或组件包静态校验失败，宿主把失败原稿与错误诊断关联在 `draftId` 返回给模型；下一轮用 `mode=repair` 传入少数精准 `edits`（`before`/`after` 局部替换），在保留原稿的基础上快速收敛，避免推倒重写丢功能。

---

## 六、双层沙箱壳与 `v6.2.0` 视觉工艺底座

插件在 [visual-craft.md](../../../plugins/teacher-component-design/skills/course-component-design/references/visual-craft.md) 中教导模型遵循循阶 [DESIGN.md](../../../DESIGN.md) 的视觉规范，而实际运行容器由底层 `@xunjie/ui/course-component` 保障安全与外观一致：

```text
ComponentView / 独立导出 HTML
└── 外层协议壳 (document.mjs · opaque-origin iframe)
    ├── 注入 CSP (default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline')
    ├── 对接 hostApiVersion=1: workspace.read / workspace.change (expectedContentId 串行写锁)
    ├── 桥接宿主 appearance (浅/深 themeMode + CSS 变量)、titleFont、materials、configuration、readOnly
    ├── 支持 reference.select / reference.locate 与 preparationProtocolVersion=1 准备探测
    └── 内层沙箱 (authored.mjs -> sandbox="allow-scripts" 子 iframe srcdoc)
        ├── @layer foundation 注入 tokens + controls.css + authoredStyles (authored-styles.mjs)
        ├── installControls() 自动识别表单/按钮，保留 .outline/.ghost/.chip/.choice/.seg，其余补 .primary
        └── window.courseWork (materials / configuration / onRestore / save / selectReference / onLocate)
```

### `v6.2.0` 重点升级的底座与设计约束

| 维度 | `v6.2.0` 提供的正式能力 | 严禁的反模式（门禁直接拦截） |
| --- | --- | --- |
| **主题与表面** | 自动跟随宿主 `light`/`dark` 切换；内置 `--paper`、`--sunken`、`--hover-bg`、`--chip-bg`、`--line`、`--accent` 与亮底深字语义 `--status-*`/`--tint-*`/`--tag-*` | 硬编码十六进制 UI 颜色、在深色模式出现刺眼白块或字底同色、`.xj-surface` 内层嵌套带框卡片 |
| **按钮层级** | 6 种官方按钮角色：`.primary`（每页仅限 1–2 个最终主动作）、`.outline`（次动作/复位）、`.ghost`（轻辅助）、`.chip`（`6px` 筛选标签）、`.xj-seg > .seg`（分段切换）、`.choice`（多行选项卡），激活均使用 `aria-pressed="true"` 等标准状态属性 | 满屏全黑 `.primary` 按钮、自行重写按钮 `border-radius`/`box-shadow`/`font-family` 或把 `<textarea>` 强设单行高 |
| **排版与布局** | `.xj-header` / `.xj-lead` / `.xj-split` / `.xj-surface` / `.xj-inset` / `.xj-prose` / `.xj-callout` / `.xj-badge` / `.xj-table` / `.xj-metric` / `.xj-mono` | 使用 `14px`/`16px` 等阶梯外字号、混用英文眉标 kicker、装饰序号 `01/02`、Emoji 图标、渐变文字、宽于 `1px` 彩条 |
| **动效与稳定** | 仅允许在自定义学科交互区使用 `150/240/350/500ms` 与 `--ease-s` / `--ease-b`，配合 `prefers-reduced-motion: reduce` 直接落位 | 篡改官方按钮或输入域的 `@layer foundation` `transition` 曲线、状态切换引起宽度高度抖动 |

---

## 七、常见问题与快速排障

| 现象 / 报错关键词 | 原因分析 | 处理建议 |
| --- | --- | --- |
| 工具返回 `reason: 'skill-required'`（先用 `plugin_skill_read` 读完…） | 当前对话 Turn 内未读满对应 `SKILL.md` 全字节 | 按提示对 `course-component-design` 与 `component-design-review` 各调用一次 `plugin_skill_read`（`length: 4000`）；开发新 Skill 时确保 `SKILL.md <= 4000 B` |
| 设计器显示「当前组件设计插件为 `v6.1.0`，可更新至 `v6.3.3`」 | 本机 `agent-plugins` 目录尚存旧版本快照 | 点击横幅按钮 **「更新到 6.3.3」**；若刚拉取代码并运行开发服，先重启 `npm run dev:product` 再点击更新 |
| `identity-conflict` 安装失败 | 安装目录下同一 `(pluginId, version)` 的文件哈希发生变化 | 遵循语义化版本规范升级 `plugin.json` 的 `version` 后重新预览并安装 |
| `组件版本已更新，请教师从设计器重新发起修改` | 编辑过程中组件在组件库侧发布了新版本或草稿 `sha256` 已变 | 从组件设计器面板重新点击发起修改，刷新上下文中的 `componentWorkspace` 快照 |
| 实屏检验报错「… 不在底座字号阶梯内 / 正式控件要求 …」 | 自定义 CSS 改写了字号（如 `14px`）或覆盖了 `.primary`/`.outline`/`input` 的底座样式，或窄屏溢出 `> 1px` | 删除对官方控件基础样式的覆写，改用 `11/12/13/15/17/20/22/28/34` 字阶及 `.xj-*` / `@media (max-width: 640px)` 仅调整外层布局 |

---

## 八、源码与验证资产索引

| 模块 | 关键文件 |
| --- | --- |
| **插件清单与指导** | [plugin.json](../../../plugins/teacher-component-design/plugin.json) · [course-component-design/SKILL.md](../../../plugins/teacher-component-design/skills/course-component-design/SKILL.md) · [visual-craft.md](../../../plugins/teacher-component-design/skills/course-component-design/references/visual-craft.md) · [design-examples.md](../../../plugins/teacher-component-design/skills/course-component-design/references/design-examples.md) · [component-design-review/SKILL.md](../../../plugins/teacher-component-design/skills/component-design-review/SKILL.md) · [design-methods.md](../../../plugins/teacher-component-design/skills/component-design-review/references/design-methods.md) |
| **插件装配与场景入口** | [component-plugin-tools.ts](../../../packages/agents/src/teacher-assistant/component-plugin-tools.ts) · [teacher-home-assistant/index.ts](../../../packages/agents/src/teacher-home-assistant/index.ts) · [course-component-design.ts](../../../packages/contracts/src/course-component-design.ts) |
| **工作流、预审与真机验证** | [component-workflow.ts](../../../packages/agents/src/teacher-assistant/component-workflow.ts) · [component-preflight.ts](../../../packages/agents/src/teacher-assistant/component-preflight.ts) · [component-browser.ts](../../../packages/agents/src/teacher-assistant/component-browser.ts) · [component-tool.ts](../../../packages/agents/src/teacher-assistant/component-tool.ts) · [component-presentation.ts](../../../packages/learning-space/src/courses/component-presentation.ts) |
| **双层沙箱与前端安装 UI** | [authored.mjs](../../../packages/ui/src/course-component/authored.mjs) · [authored-styles.mjs](../../../packages/ui/src/course-component/authored-styles.mjs) · [document.mjs](../../../packages/ui/src/course-component/document.mjs) · [ComponentView.tsx](../../../apps/web/src/component-host/ComponentView.tsx) · [ComponentPluginSetup.tsx](../../../apps/web/src/product/ComponentPluginSetup.tsx) |
| **自动化回归测试** | [agent-plugins-v6.test.mjs](../../../packages/product-runtime/test/agent-plugins-v6.test.mjs) · [teacher-home.test.mjs](../../../packages/agents/test/teacher-home.test.mjs) · [component-design-evals.test.mjs](../../../packages/agents/test/component-design-evals.test.mjs) · [teacher-component-library.runtime.test.mjs](../../../packages/product-runtime/test/teacher-component-library.runtime.test.mjs) · [component-library.test.tsx](../../../apps/web/src/teacher-space/component-library.test.tsx) · [courseComponentDesign.spec.mjs](../../../apps/web/e2e/courseComponentDesign.spec.mjs) |
