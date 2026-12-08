# WP10：课程组件设计流程规范与设计器整合实施方案

日期：2026-12-08（Asia/Shanghai）。状态：**WP10 Phase 1–3 实现、契约与工程门禁、四轨离线评测、PostgreSQL 18 运行时测试及桌面 Chrome 端到端验收（`teacherComponentLibrary.spec.ts` 与 `courseComponentDesign.spec.mjs`）均已于 `trae/course-component-plugin-test` 通过。**

前置与上位依据：[产品定位](../../../PRODUCT.md)、[领域术语](../../../CONTEXT.md)、[设计系统](../../../DESIGN.md)、[ADR 0001（教师库本机化与发布）](../../adr/0001-local-teacher-library-and-publication.md)、[WP03（课程组件宿主与公共执行）](wp03-course-components-and-execution.md)、[WP03（依赖准备与独立自检）](wp03-component-preparation.md)、[课程组件与生成内容契约](../references/2026-10-26-course-tool-host-proposal.md)、[实施总览](../student-agent-implementation-overview.md)。

---

## 一、定位、基线整合策略与已确认决议

### 1.1 三个核心对象的严格边界

| 对象 | 面向主体 | 运行载体与职责 | 与其余二者的关系 |
| --- | --- | --- | --- |
| **课程组件（Course Component）** | 学生动手实践为主，教师装配复用 | 运行在工作区宿主（opaque-origin iframe + `hostApiVersion=1`）及受控执行器（浏览器 Worker / 宿主内置原生适配器）中的**不可变版本化能力单元**。 | 可由教学产物提取沉淀；可声明**零个或多个工作区 Agent 只读观察与受控操作**；不承载任何具体学生状态。 |
| **教学产物（Teaching Artifact，WP09）** | 单次学习活动中的师生 | 活动中临时生成的交互卡片/页面（见 [teaching-artifacts](../../../packages/contracts/src/teaching-artifacts.ts)），经隔离检查启用，仅归属当前活动。 | 是课程组件的轻量前哨：Phase 2 支持将活动中验证有效的产物清洗剥离实例数据后提取为课程组件草稿。 |
| **Agent 插件 / Skill** | 对话 Agent（LLM） | 声明式工作流与方法指导包（见 [agent-plugins](../../../packages/contracts/src/agent-plugins.ts)），给模型提供流程规范与工具装配策略。 | **本方案的「组件创作 Agent」本身采用插件/Skill 规范约束其分阶段引导行为**（[teacher-component-design](../../../plugins/teacher-component-design/plugin.json)），但产出的成品是「课程组件」而非 Agent 插件。 |

### 1.2 唯一代码基线与 9 块既有资产处置原则

本规范以 `trae/course-component-plugin-test` 分支现有实现为唯一演进基线，**保留全部既有用验证和已交付骨架，禁止平行另造**：

| 既有资产 | 代码位置 | 处置原则 |
| --- | --- | --- |
| **1. 五段式创作工作流与插件** | [plugin.json](../../../plugins/teacher-component-design/plugin.json)（v5.1.1）、[component-workflow.ts](../../../packages/agents/src/teacher-assistant/component-workflow.ts)、[component-specification.ts](../../../packages/agents/src/teacher-assistant/component-specification.ts)、[component-revision.ts](../../../packages/agents/src/teacher-assistant/component-revision.ts) | **核心保留**：保留 `ask → confirm → detail → build → repair/edit` 门控状态机，扩展 Step 0 存量盘点及契约字段，逐步将草稿从“对话工具回放”实体化到跨课程本机组件库。 |
| **2. 静态预审与双宽度真机验收** | [component-preflight.ts](../../../packages/agents/src/teacher-assistant/component-preflight.ts)、[component-browser.ts](../../../packages/agents/src/teacher-assistant/component-browser.ts)、[component-contrast.ts](../../../packages/agents/src/teacher-assistant/component-contrast.ts) | **核心保留**：继续在 760px / 320px 下用 Playwright Chrome 真机校验溢出、起步控件 32×32px 命中区、Tab 键盘可达、4.5:1 对比度、真实拖拽与可逆往返，并扩充新契约一致性的预检规则。 |
| **3. 双层沙箱协议壳** | [document.mjs](../../../packages/ui/src/course-component/document.mjs)、[authored.mjs](../../../packages/ui/src/course-component/authored.mjs) | **直接作为唯一官方客户端壳**：外层协议壳对接 WP03 `hostApiVersion=1`、`expectedContentId` 串行写队列、主题同步与 `readOnly` 冻结；内层 `srcdoc` 页继续用 `window.courseWork`，并增量补齐语义引用与只读材料/配置透传。**不耦合 WP09 [sdk.ts](../../../apps/web/src/teaching-artifacts/sdk.ts)**。 |
| **4. 对话卡片、任务编排与学生多活动宿主** | [CourseComponentResult.tsx](../../../apps/web/src/product/CourseComponentResult.tsx)、[DraftActivities.tsx](../../../apps/web/src/teacher-space/DraftActivities.tsx)、[LessonActivities.tsx](../../../packages/ui/src/workspace/LessonActivities.tsx) | **保留并升格**：保留 `step` / `companion` 编排、「学生视角试玩」与保活渲染；对话卡片新增「存入组件库 / 在设计器打开」，`DraftActivities` 从「选择已有任务/导入包」升级为直接消费「教师组件库」。 |
| **5. 课程执行设计与部署准备** | [execution-design.ts](../../../packages/learning-space/src/courses/execution-design.ts)、[execution-plan.ts](../../../packages/contracts/src/execution-plan.ts) | **直接复用**：任务装配运行方案及发布前准备继续走 `compileExecutionDesign → prepareCourseDeployment → registerRelease`；扩充 `formatVersion: 4` 分支与结构化错误诊断。 |
| **6. 学校侧不可变组件登记与报告** | [courses/components.ts](../../../packages/learning-space/src/courses/components.ts) | **保留为学校已发布组件层**：本机教师组件库草稿不上传学校；确认发布时将选定不可变版本分片登记至学校，并补充 `formatVersion: 4` 支持。 |
| **7. 工作区宿主与确定性准备/自检** | [ComponentView.tsx](../../../apps/web/src/component-host/ComponentView.tsx)、[bridge.ts](../../../apps/web/src/component-host/bridge.ts)、[preparation.ts](../../../apps/web/src/component-preparation/preparation.ts)、[self-test.ts](../../../apps/web/src/component-preparation/self-test.ts) | **直接复用**：设计器预览挂载同一 `ComponentView`，扩充本机草稿/组件库只读数据源适配，不另写第二套预览 iframe。 |
| **8. 既有回归测试资产** | [component-workflow.test.mjs](../../../packages/agents/test/component-workflow.test.mjs)、[course-component-plugin.test.mjs](../../../packages/agents/test/course-component-plugin.test.mjs)、[teacher-selected-components.runtime.test.mjs](../../../packages/product-runtime/test/teacher-selected-components.runtime.test.mjs)、[courseComponentDesign.spec.mjs](../../../apps/web/e2e/courseComponentDesign.spec.mjs)、[course-execution-design.runtime.test.mjs](../../../apps/server/tests/course-execution-design.runtime.test.mjs) | **保留并扩充**：零回归通过现有断言，并随各 Phase 增量补齐新契约与端到端用例。 |
| **9. 旧版教师蓝图入口** | [LiveDesignPage.tsx](../../../apps/web/src/teacher/LiveDesignPage.tsx)、[app.ts](../../../apps/server/server/design/app.ts) | **保持隔离**：留守旧 `LegacyApp` 路径，不向其接入新业务，亦不误删旧回归依赖。 |

### 1.3 已确认的核心架构决议与能力分级（C1–C4）

1. **清单演进方式**：在 [components.ts](../../../packages/contracts/src/components.ts) 中新增正交统一的 **`formatVersion: 4`** 分支，既有 `formatVersion 1/2/3` 字段与摘要计算**保持字节不变**。
2. **客户端壳协议**：继续演进独立的 [authored.mjs](../../../packages/ui/src/course-component/authored.mjs) + [document.mjs](../../../packages/ui/src/course-component/document.mjs) 双层沙箱壳，随组件版本静态固化进 `entry`，彻底与 WP09 隔离。
3. **教师空间接入位置**：在 [TeacherSpace.tsx](../../../apps/web/src/teacher-space/TeacherSpace.tsx) 一级导航新增跨课程 **「组件库」** 视图（内含双模式可视化设计器），并在课程 **「任务设计」**（[TaskDesignPane.tsx](../../../apps/web/src/teacher-space/TaskDesignPane.tsx) + [DraftActivities.tsx](../../../apps/web/src/teacher-space/DraftActivities.tsx)）内嵌组件库选装、配置/运行方案与就地跳转入口。
4. **分层支持与分期能力范围（C1–C4）**：

| 能力等级 | 技术形态（对应既有契约） | 教师模式支持 | 开发者模式支持 | 交付分期 |
| --- | --- | --- | --- | --- |
| **C1：无执行交互视图** | 隔离 HTML/CSS/JS + 受限 `stateShape` + 语义引用 + Agent 只读投影（如材料标注 v1/v4、共创交互卡片） | **从零对话共创/修订**、表单配置、预览入库；Phase 2 增加从 WP09 提取 | 完整源码/契约编辑、包导入导出、自检与预览 | **Phase 1（首期核心）** |
| **C2：带锁定浏览器依赖视图** | 锁定 SHA-256 发行脚本（如 `mark.js`）+ 浏览器准备 + 声明式自检 | Phase 1 装配复用；**Phase 2 支持从平台白名单库勾选依赖并自动生成自检** | **Phase 1 支持包导入、结构化诊断、真机准备自检与预览**；Phase 2 支持在线编辑 | **Phase 1（导入/预览）→ Phase 2（在线创作）** |
| **C3：受限浏览器计算 / 工具链运行时** | 无 import 单线性内存 WASM 作业，或宿主预装适配器 + 锁定工具链资源（如 ALU Icarus/WASM） | 装配复用、配置课程参数与运行方案、教师预览 | **Phase 1 支持包导入校验、配置/预算/夹具核对与真实预览**；**Phase 2 支持声明 `agentInterface` 与受控验证操作** | **Phase 1（导入/装配/预览）→ Phase 2（Agent 暴露契约）** |
| **C4：宿主内置原生持续会话 / 远端节点** | 仅引用产品预装 `adapterId` + `CourseExecutionPlan` 远端路径（如状态累加器） | 装配复用、声明本地优先与远端回退条件（学生不选节点） | **Phase 1 支持导入校验与会话控制/预算核对**；**Phase 3 补齐跨机诊断聚合与评测集** | **Phase 1（导入/校验）→ Phase 3（跨机与评测）** |

5. **安全与教学铁律**：
   * 平台做确定性校验/构建/自检/权限裁决；Agent 做理解/生成/修订/解释；教师做教学判断/确认/发布。
   * 组件清单**绝不携带任意本机 Shell 命令、路径或自定义执行适配器代码**；视图运行于 opaque-origin 隔离 iframe，禁用 `fetch`/cookie/宿主存储与任意 URL 代理。
   * **教师私有材料与私有评测绝不打入学生组件包**。
   * 工作区 Agent 能力严格服从 **平台红线 > 课程 [helpPolicy](../../../packages/contracts/src/course-help.ts) 与 `CourseExecutionPlan` > 组件 `agentInterface`** 的交集裁决。

---

## 二、课程组件设计 6 阶段流程规范

借鉴成熟 Agent 插件体系的**分阶段门控、渐进升级、强制试跑门禁与正反例评测**思想，结合循阶现有的五段式创作工具链与确定性准备/自检框架，确立以下 6 阶段端到端规范：

```mermaid
flowchart TD
    I1["入口 A：组件库或对话从零共创 (Phase 1)"] --> S1
    I2["入口 B：开发者导入 C1~C4 组件包 (Phase 1)"] --> S4
    I3["入口 C：从 WP09 教学产物提取清洗 (Phase 2)"] --> S1

    S1["阶段 1：盘点组件库与需求定界\n查重或克隆派生 · 判定 C1~C4 · ask 追问 → confirm 锁定短方案"]
    S2["阶段 2：四大契约与详细设计 (detail + preflight)\n布局与交互 · stateShape · semanticReferences · agentInterface · checks/coverage/presentation/returnPaths"]
    S3["阶段 3：双模态实现与资源锁定\n左栏 build_course_component + 右栏表单/源码/资源编辑 · 草稿存本机组件库"]
    S4["阶段 4：双层静态校验 (ComponentValidationReport)\nL1 阻断错误 (Schema/SHA-256/隔离安全/引用与操作一致性) + L2 质量与主题建议"]
    S5["阶段 5：三轨隔离验证 (必经门禁)\n1 Chrome 760/320px 实测 + repair · 2 WP03 准备自检与预览 · 3 Agent 联动试跑"]
    S6["阶段 6：固化不可变版本、任务装配与选择性同步\n入跨课程组件库 → 任务选装(step/companion + 运行方案) → compile/prepare/publish → 新版选择性同步"]

    S1 --> S2 --> S3 --> S4
    S4 -->|"存在 L1 阻断错误"| S3
    S4 -->|"通过 L1"| S5
    S5 -->|"失败后 mode=repair 局部修补"| S3
    S5 -->|"验证通过且教师确认"| S6
```

### 2.1 阶段 1：盘点、定界与形态选型
* **Step 0 存量盘点前置**：在 `design_course_component` 中增设只读盘点入口（并在 `course-component-design` Skill 开头强制引导），新建前先检索当前教师组件库与平台内建组件；发现相似能力优先建议**直接复用或基于某可用版本派生草稿（Fork）**。
* **形态分流**：仅需调整 Agent 提示话术或引导流程时，引导改用 Skill / Agent 插件而非造课程组件；需跨任务复用、可靠状态持久化、非文本引用或受控计算时，明确 C1–C4 形态及教学证据目标、所需开放材料与私有材料边界。
* **聚焦确认**：沿用 [component-workflow.ts](../../../packages/agents/src/teacher-assistant/component-workflow.ts) 的 `ask` 聚焦追问与 `confirm` 三向短方案确认（「确认方案，先停在这里 / 按此方案细化 / 我想调整方案」）。

### 2.2 阶段 2：四大核心契约与详细设计（`detail + preflight`）
在生成或修订视图代码前，锁定四份契约并由 [component-preflight.ts](../../../packages/agents/src/teacher-assistant/component-preflight.ts) 完成一致性预检：
1. **显式状态契约（`stateShape` & `initialState`）**：仅保存需跨重开恢复的业务作品与显式交互选择（≤6 层、≤32 属性）；DOM 焦点、浮层、进程句柄不入状态。
2. **能力与运行契约（`requiredCapabilities` + 依赖/执行/预算）**：遵循最小权限；无执行组件严禁声明 `execution.submit`；有执行组件必须声明 `job` 或 `session`、预算上限与自检夹具。
3. **非文本语义引用契约（`semanticReferences`）**：声明学生可选取加入提问草稿的对象、路径及确定性副本模板（详见 §3.2）。
4. **工作区 Agent 暴露契约（`agentInterface`）**：声明高信噪比只读投影、受控验证操作及教学非声明边界（详见 §3.3）。
5. **原有界面与行为门控保留**：继续校验 `design`（材料、桌面/窄屏布局、交互）、`requiredActions`、`checks`（≤6 个情景，必须操作后出现可见变化）、`coverage`、`presentation`（`direction`、`materialId`、`entryId`）及 `returnPaths`（可逆承诺双向往返证据）。

### 2.3 阶段 3：双模态实现与草稿实体化
* **左栏对话共创**：复用 `build_course_component` 与 [authored.mjs](../../../packages/ui/src/course-component/authored.mjs) 双层沙箱壳，保留 `mode: 'edit'` 与 `mode: 'repair'` 的定点最小替换与失败稿锚定机制；同时把底层存储从“只靠对话 `toolCallId` 链回放”升级为**本机教师组件库实体草稿**，支持跨会话重开编辑。
* **右栏表单与源码编辑**：教师模式提供中文契约与样例表单；开发者模式允许直接编辑 `markup/css/script`、完整 `formatVersion: 4` 清单 JSON、上传替换多资源包（C2/C3/C4）并实时计算 `SHA-256` 与字节预算。
* **Phase 2 教学产物提取**：内置确定性清洗器，从 WP09 教学产物剥离 `activityId`、`origin`、学生实例数据与 `student.respond`，将 `semanticFields` / `semanticObjects` 映射为组件 `agentInterface.stateViews` 与 `component-state-objects` 引用声明，生成干净草稿。

### 2.4 阶段 4：双层静态校验（`ComponentValidationReport`）
替代各模块零散抛出的 `StorageError('invalid')`，编辑态持续运行两级校验（详见 §3.4）：
* **L1 阻断级（不通过禁止入库固化）**：Schema 与版本分支合法性、`initialState` 匹配 `stateShape`、资源 UTF-8/二进制完整性与 `SHA-256`/路径穿越/总预算、视图代码禁止外链/网络 API/`document.cookie`/`localStorage`/`window.parent` 越权扫描、`semanticReferences` 与 `agentInterface` 字段路径/操作引用存在性及 `prohibitsWorkMutation: true` 硬校验。
* **L2 质量建议级（不阻断，但引导修订或由审查 Agent 解释）**：大段只读材料误入可变状态提醒、缺少负例自检提醒、`agentInterface` 工具描述模糊或含无用内部技术标识提醒、未适配 [DESIGN.md](../../../DESIGN.md) 主题 CSS 变量提醒。

### 2.5 阶段 5：三轨隔离验证（必经门禁）
1. **轨一：Chrome 760px / 320px 真实行为与可访问性验收**：沿用 [component-browser.ts](../../../packages/agents/src/teacher-assistant/component-browser.ts)，在 760px 与 320px 下真机校验无横向溢出、起步控件 ≥ 32×32px 可命中、Tab 键盘可达、4.5:1 对比度、真实物理鼠标拖拽落点、可逆操作双向恢复及报错自动触发 `mode: 'repair'` 闭环。
2. **轨二：WP03 确定性准备自检与教师独立预览**：复用 [self-test.ts](../../../apps/web/src/component-preparation/self-test.ts) 与独立 `previewInstanceId`（零写入真实学生库与任务草稿），验证锁定依赖/工具链加载、状态序列化与刷新重开往返一致、非法输入负例拒绝、非文本选区副本与反向定位、浅/深色与中文输入法。预览记录标明 `mode: 'preview'`，不冒充全班设备已就绪。
3. **轨三：工作区 Agent 联动试跑（Phase 2）**：在预览抽屉加载真实工作区助手装配管线，支持一键切换 `helpPolicy`（`answers`、`workspaceOps`、`predictionGate`）运行预置**正例（选中非文本对象提问）、克制反例（禁操作/预测门隐藏）与对抗边界例（报错/材料注入）**，并在 Trace 面板透明展示投影 JSON、Tool Schema、调用参数与 `initiator: 'agent'` 隔离标记。

### 2.6 阶段 6：固化不可变版本、任务装配与选择性同步
1. **固化入库**：校验与适用验证通过后，教师点击「保存为可用版本」，系统分配递增整数 `version` 并冻结所有资源摘要存入本机跨课程教师组件库；**同版本永不可改字节**，后续修改基于该版本创建下一版本草稿并提示 `stateVersion` 兼容性变化。
2. **课程任务装配与发布**：在 [TaskDesignPane.tsx](../../../apps/web/src/teacher-space/TaskDesignPane.tsx) + [DraftActivities.tsx](../../../apps/web/src/teacher-space/DraftActivities.tsx) 从组件库选入可用版本，配置 `step/companion` 编排、任务级 `configuration`、开放 `materialIds` 与 `CourseExecutionPlanV2`；发布时本机依次校验并复用 [execution-design.ts](../../../packages/learning-space/src/courses/execution-design.ts) 的 `compile → prepare` 与 [courses/components.ts](../../../packages/learning-space/src/courses/components.ts) 将选定不可变版本随发布包上送学校。
3. **升级选择性同步（Phase 2）**：组件库产生新版后，组件详情页列出所有仍绑定旧版的课程任务与兼容性检查结果，教师显式勾选要同步的任务草稿/发布更新；**正在进行中的学生活动永远保留开局时的原版组件**。

---

## 三、核心契约演进规范（精确对齐 `packages/contracts/`）

### 3.1 `formatVersion: 4` 正交统一清单（`packages/contracts/src/components.ts`）

现有 `formatVersion: 1 | 2 | 3` 的 Schema 与摘要计算保持一字不改；新增 `componentUnifiedManifestSchema`（`formatVersion: 4`）并入 `componentAnyManifestSchema`：

* **基础核心字段（必填）**：`formatVersion: 4`、`componentId`（小写 UUID）、`version`（正整数）、`hostApiVersion: 1`、`preparationProtocolVersion: 2`、`title`（1..100）、`entry`（`text/html` 资源身份/摘要/长度 ≤ 1 MiB）、`stateVersion`、`stateShape`、`initialState`、`requiredCapabilities`（`workspace.read | workspace.change | material.highlight | execution.submit`）。
* **可选检索与元信息（`meta?`）**：`summary`（≤ 500 字）、`tags`（≤ 8 项）、`license?`、`sampleConfiguration?`、`previewPrompts?`（≤ 3 条）。
* **正交能力扩展块（按需声明，不使用即省略）**：
  * `dependencies?`：锁定浏览器脚本依赖列表（同 v2 `componentDependencySchema`）。
  * `execution?`：三选一判别联合——`{ kind: 'wasm-algorithm', algorithm, operations }` | `{ kind: 'browser-runtime', runtime }` | `{ kind: 'native-session', session }`。
  * `environment?` + `budget` + `selfTest?`：浏览器特性要求、资源与时间预算、以及统一自检步骤（覆盖基础状态读写往返/非法输入负例、依赖加载验证、runtime fixture 验证）。
  * `semanticReferences?`：非文本语义引用声明列表（§3.2）。
  * `agentInterface?`：面向工作区 Agent 的观察、工具与解读指导声明（§3.3）。

### 3.2 非文本语义引用规范与双层壳桥接

沿用 [question-drafts.ts](../../../packages/contracts/src/question-drafts.ts) 的 `semanticRangeSchema` 外壳并保持铁律：**iframe 只能提交结构化定位目标（`target`），固定副本（`copy`）始终由宿主/来源所有者从已确认的状态或执行观察中确定性派生，绝不信任 iframe 传入文本。**

1. **两类声明方式**：
   * **通用声明式适配器（零平台改码，Phase 2 接入所有者核验）**：
     * `component-state-objects`（v1，`origin: 'state'`）：声明 `listPath`（指向 `stateShape` 内对象数组）、`idField`、`titleField`、`summaryFields[]`；宿主核对对象存在后按声明字段确定性拼接 `copy`。
     * `component-text-excerpt`（v1，`origin: 'state'`）：校验选中片段确存在于已授权开放材料或固定视图文本内。
     * `component-observation-records`（v1，`origin: 'execution-result'`）：指向 `operationId` 执行结果中的记录主键与展示字段，从不可变执行记录派生 `copy`。
   * **平台注册专用适配器（开发者引用）**：`{ kind: 'registered', typeId, version, origin }`（如既有 `alu-waveform`、`alu-check-row`、`aggregation-groups`），由 L1 校验确认平台已注册。
2. **双层壳增量扩充（[document.mjs](../../../packages/ui/src/course-component/document.mjs) + [authored.mjs](../../../packages/ui/src/course-component/authored.mjs)）**：
   * 保留 `window.courseWork.onRestore(cb)` 与 `save(value)` 100% 向后兼容；
   * 外层 `connectCourseHost` 接收 `host.initialize` 中的 `materials` 与 `binding.configuration` 只读快照，并处理 `reference.locate` 与 `reference.select`；
   * 内层 `window.courseWork` 增量提供 `selectReference(input)`、`onLocate(handler)`、`materials` 与 `configuration`（只读拷贝）。
   * 状态变更或组件移除后，问题草稿已保存的 `copy` 与 `copyDigest` 保持只读可用，`reference.locate` 准确返回不可定位原因，绝不模糊猜测。

### 3.3 工作区 Agent 观察与工具暴露契约（`agentInterface` v1）

将当前 [alu-tools.ts](../../../packages/agents/src/workspace-assistant/tools/alu-tools.ts) 与 [help-policy.ts](../../../packages/agents/src/workspace-assistant/help-policy.ts) 中的特定课程能力沉淀为通用声明式契约，供工作区助手统一装配：

| 声明块 | 字段与职责 | 安全与教学边界约束 |
| --- | --- | --- |
| `stateViews[]` | `viewId`、`description`、`fields[{ path, meaning, maxChars }]`、`redactInPredictionGate?` | `path` 必须在 `stateShape` 内；只暴露高信噪比教学语义字段；`workspaceOps: 'disabled'` 时仍安全只读。 |
| `observationViews[]` | `viewId`、`operationIds[]`、`description`、`includeDiagnostics`、`respectsPredictionGate` | `operationIds` 必须是组件已声明操作；强制标明 `initiator`；启用 `predictionGate` 且学生未提交预测时仅返 `status-only`（复用 [teaching-stage.ts](../../../packages/agents/src/teaching-stage.ts)）。 |
| `exposedOperations[]` | `operationId`、`toolDescription`、`effectClass`（`read-only \| verify-fixed-work \| session-step`）、`parameterShape?`、`requiresWorkspaceOpsAllowed`、`respectsPredictionGate`、`prohibitsWorkMutation: true` | 仅映射组件已声明操作；`parameterShape` 必须收敛于原参数契约之内；`helpPolicy.workspaceOps === 'disabled'` 时隐藏需要操作权限的工具；所有派发必须通过 `CourseExecutionPlan` 核验并强制标记 `initiator: { kind: 'agent', principalId }`，绝不改写学生作品或代填预测。 |
| `agentGuidance?` | `summary`（≤ 1000 字）、`nonClaims[]`（不得据此推定清单） | 仅作为 `role: 'source-data'` 辅助参考注入，优先级严格低于平台红线与课程 `helpPolicy`。 |

### 3.4 结构化校验诊断契约（`ComponentValidationReport`）

* `valid: boolean`（仅 `errors.length === 0` 时为 `true`）
* `errors: Diagnostic[]`（L1 阻断项）与 `warnings: Diagnostic[]`（L2 质量建议）
* 每条 `Diagnostic` 结构：`{ severity, code, category ('schema' | 'security' | 'resource' | 'self-test' | 'semantic-ref' | 'agent-interface' | 'execution-plan'), location: { file?, field?, line? }, message, fixHint }`。

### 3.5 跨课程本机「教师组件库」持久化模型（遵循 ADR 0001）

扩展教师本机 `learning-data`（[teacher-workspace.ts](../../../packages/learning-space/src/learning-data/teacher-workspace.ts) 同级，按 `(environmentId, spaceId, principalId)` 隔离、跨课程共享，新增非破坏迁移），并兼容保留现有 [teacher-components.ts](../../../packages/learning-space/src/courses/teacher-components.ts) 按课程存取的旧数据：

* **`teacher_component_items`**：组件稳定条目（`component_id`、当前状态 `draft | active | archived`、来源 `authored | imported | forked | artifact-extracted`、派生来源版本、最新可用版本号）。
* **`teacher_component_drafts`**：教师可反复编辑的草稿工作区（`draft_id`、`component_id`、`base_version`、源码/资源映射、详细设计元数据 `design/checks/presentation/returnPaths`、关联 `formatVersion: 4` 草案、最近静态诊断与验收摘要）。
* **`teacher_component_versions`**：经校验与门禁通过后固化的不可变版本（`component_id + version` 唯一，同版本禁换字节，按 `SHA-256` 内容寻址复用资源字节，保留许可证与运行资源引用）。

---

## 四、产品内可视化设计器与现有 UI 整合方案

### 4.1 教师空间导航与协同入口（集成至 `TeacherSpace`）
1. **一级导航新增「组件库」**：扩展 [TeacherSpace.tsx](../../../apps/web/src/teacher-space/TeacherSpace.tsx) 的顶层视图，与「概览 / 收件箱 / 课程工作台」并列，沿用 `ProductShell` 外壳与 [DESIGN.md](../../../DESIGN.md) `#fbfaf7` 教师画布。
   * 列表态按「全部 / 草稿 / 可用版本 / 内建组件」筛选，展示能力等级标识、被课程任务引用数及「有新版可同步」提醒；顶部主动作提供 **`新建组件（对话共创）`** 与 **`导入组件包（开发者）`**（Phase 2 补齐「从教学产物提取」）。
   * 点击新建或任一组件即在同外壳内进入「组件设计器」，接入 [design-exit.ts](../../../apps/web/src/teacher-space/design-exit.ts) 离开未保护提醒。
2. **课程「任务设计」内嵌装配与就地跳转**：
   * 保留 [DraftActivities.tsx](../../../apps/web/src/teacher-space/DraftActivities.tsx) 的 `step` / `companion` 编排与「学生视角试玩（`tryActivities`）」；
   * 升级选装入口为「从教师组件库选择」，支持选装 `formatVersion 1/2/3/4` 可用版本并就地配置任务级 `configuration`、开放 `materialIds` 与 `CourseExecutionPlanV2`（接通本机 [teacher-workspace.ts](../../../packages/learning-space/src/learning-data/teacher-workspace.ts) 的真实 `componentPreparation` 校验，消除当前空数组占位）；提供「去组件库新建/微调组件」跳转并在入库后带回原任务。
3. **对话快捷卡片联动**：在 [CourseComponentResult.tsx](../../../apps/web/src/product/CourseComponentResult.tsx) 保留现有预览、导出、修改与「加入任务」，新增 **「存入组件库 / 在设计器中打开」**，打通对话即兴共创到跨课程资产沉淀的闭环。

### 4.2 双模式可视化设计器布局
* **顶栏**：返回组件库面包屑 + 组件标题与版本状态 + **`[教师模式 | 开发者模式]`** 开关 + 主按钮「保存为可用版本」（存在 L1 阻断错误或缺少必选验收时禁用并说明原因）。
* **左栏（共创引导，复用 `component-workflow`）**：6 阶段进度条 + 对话流（复用 `ProductAgent` / `CourseComponentStage` / `ask & confirm` 卡片）+ 点击任意 L1 诊断错误直接带入上下文触发 `mode: 'repair'` 局部修复。
* **右栏（持久化工作台，三页签）**：
  * **① 预览与实测**：顶部控制条（760px 桌面 / 320px 窄屏 / 浅深色 / 重置样例 / 模拟刷新重开）；主视口挂载扩展数据源后的 [ComponentView.tsx](../../../apps/web/src/component-host/ComponentView.tsx)（统一走 WP03 隔离桥接与准备自检）；底部折叠抽屉展示 **L1/L2 校验诊断**、**Playwright 760/320px 实测报告**、**WP03 准备自检结果**及 Phase 2 **工作区 Agent 联动试跑 + Trace 抽屉**。
  * **② 能力、引用与 Agent 边界**：教师模式为中文语义表单（状态保存字段与初值、学生可引用对象、Agent 只读投影/受控操作开关、教学非声明提醒、公开样例）；开发者模式可精确编辑 `stateShape`、预算上限与默认 `CourseExecutionPlanV2` 模板。
  * **③ 文件与清单（开发者模式默认展开，教师模式折叠）**：编辑 `markup/css/script` 与完整 `formatVersion: 4` 清单 JSON、上传替换多资源（脚本依赖 / WASM / 运行包）并自动计算 `SHA-256` 与字节配额、核对许可证说明、一键导出标准目录包。

---

## 五、文件级分期改造清单

### Phase 1：跨课程教师组件库 + `formatVersion: 4` + 教师空间可视化设计器（C1 共创 + C1–C4 导入/校验/预览）

| 层级 | 文件路径（相对仓库根） | 变更类型 | 具体改造要点 |
| --- | --- | --- | --- |
| 契约层 | [components.ts](../../../packages/contracts/src/components.ts) | 修改 | 保持 v1/v2/v3 不变；新增 `formatVersion: 4` 正交清单、`semanticReferences`、`agentInterface` 与 `ComponentValidationReport`；扩展 `manifestResources` / `componentImportSchema`。 |
| 契约层 | `packages/contracts/src/teacher-component-library.ts` | **新增** | 定义本机跨课程教师组件库草稿、不可变版本、筛选查询、导入预览与导出契约，并导出到 `packages/contracts/package.json`（通过浏览器安全检查）。 |
| 契约层 | [teacher-agent.ts](../../../packages/contracts/src/teacher-agent.ts) | 修改 | 保留旧 `componentSource` 与 `activityTools` 兼容；扩展支持 `formatVersion 1/2/3/4` 与组件库版本引用、任务级 `configuration`、`materialIds` 与运行方案草稿。 |
| 双层壳 | [document.mjs](../../../packages/ui/src/course-component/document.mjs)、[authored.mjs](../../../packages/ui/src/course-component/authored.mjs) | 修改 | 保持 `window.courseWork.onRestore / save` 完全兼容；增量补齐 `materials`、`configuration` 只读透传及 `selectReference / onLocate` 桥接。 |
| 校验与存储 | `packages/learning-space/src/courses/component-validator.ts` | **新增** | 实现结构化静态校验引擎，输出 `ComponentValidationReport`（L1 Schema/摘要/路径/预算/网络隔离扫描/引用与操作一致性 + L2 质量建议）。 |
| 校验与存储 | `packages/learning-space/src/learning-data/teacher-component-library.ts` | **新增** | 新增本机 `learning-data` 非破坏迁移（`teacher_component_items / drafts / versions`），实现跨课程草稿保存、不可变版本固化、内容寻址去重、导入/导出及兼容读取旧 [teacher-components.ts](../../../packages/learning-space/src/courses/teacher-components.ts)。 |
| 校验与存储 | [components.ts](../../../packages/learning-space/src/courses/components.ts)、[execution-design.ts](../../../packages/learning-space/src/courses/execution-design.ts)、[teacher-design.ts](../../../packages/learning-space/src/courses/teacher-design.ts)、[teacher-workspace.ts](../../../packages/learning-space/src/learning-data/teacher-workspace.ts) | 修改 | 支持 `formatVersion: 4` 登记与运行方案核验；任务发布时自动随包将选定不可变组件版本分片注册到学校；补齐本机 `componentPreparation` 真实校验。 |
| 运行与插件 | [agent-plugins.ts](../../../packages/product-runtime/src/agent-plugins.ts)、[learning-http/index.ts](../../../packages/product-runtime/src/learning-http/index.ts) | 修改 | 将 `agent-plugins.ts` 中硬编码版本与 `requiredSkills` 特判收口为声明式策略表；新增教师组件库 HTTP 路由。 |
| 创作引擎 | [component-workflow.ts](../../../packages/agents/src/teacher-assistant/component-workflow.ts)、[component-preflight.ts](../../../packages/agents/src/teacher-assistant/component-preflight.ts)、[component-tool.ts](../../../packages/agents/src/teacher-assistant/component-tool.ts)、[plugin.json](../../../plugins/teacher-component-design/plugin.json) | 修改 | 增设 Step 0 盘点、草稿直落本机组件库、`detail` 扩充 `semanticReferences` 与 `agentInterface`、`preflight` 扩充契约一致性校验；升级插件至 v6.0.0 并清理未使用的早期 2.x/3.x 过渡路径。 |
| 前端宿主 | [ComponentView.tsx](../../../apps/web/src/component-host/ComponentView.tsx)、[preparation.ts](../../../apps/web/src/component-preparation/preparation.ts) | 修改 | 扩展预览数据源适配（从本机组件库草稿/版本读取 `formatVersion 1/2/3/4` 及多资源，不限单 HTML 活动包）；核实双层 `srcdoc` CSP 策略。 |
| 前端教师空间 | [TeacherSpace.tsx](../../../apps/web/src/teacher-space/TeacherSpace.tsx)、[DraftActivities.tsx](../../../apps/web/src/teacher-space/DraftActivities.tsx)、[CourseComponentResult.tsx](../../../apps/web/src/product/CourseComponentResult.tsx)、`apps/web/src/teacher-space/ComponentLibraryPane.tsx`、`apps/web/src/teacher-space/ComponentDesigner.tsx`、`apps/web/src/teacher-space/ComponentImportDialog.tsx` | 修改 / **新增** | 一级导航接入「组件库」与双模式设计器；`DraftActivities` 对接组件库并补齐配置与运行方案区块；对话卡片新增「存入组件库 / 在设计器打开」。 |

### Phase 2：工作区 Agent 声明式接入 + 通用语义引用 + C2 在线创作 + WP09 提取 + 跨任务同步
* [question-drafts.ts](../../../packages/contracts/src/question-drafts.ts) & [semantic-references.ts](../../../packages/learning-space/src/learning-data/semantic-references.ts)：注册通用声明式适配器（`component-state-objects`、`component-text-excerpt`、`component-observation-records`）与所有者侧确定性 `copy` 派生核验。
* `packages/agents/src/workspace-assistant/tools/component-agent-interface.ts`（**新增**，逐步收敛 [alu-tools.ts](../../../packages/agents/src/workspace-assistant/tools/alu-tools.ts)）：通用 `agentInterface` 投影器与受控执行路由器，强制 `helpPolicy` / `predictionGate` / `CourseExecutionPlan` 交集裁决。
* `packages/learning-space/src/learning-data/artifact-to-component.ts`（**新增**）：WP09 教学产物确定性清洗提取器。
* `apps/web/src/teacher-space/`：上线「工作区 Agent 联动试跑 + Trace」抽屉、C2 平台白名单依赖在线勾选、以及发新版后受影响课程任务兼容性检查与选择性同步弹窗。

### Phase 3：评测回归集与 C4 远端跨机诊断深化
* 为 `plugins/teacher-component-design` 与组件草稿配套离线回归评测用例集（跨学科正例、克制反例、防泄题红队边界例与新旧版本对比）。
* 在设计器内补齐 C4 原生/远端执行方案的跨机准备报告聚合诊断视图。

---

## 六、三轨验收矩阵（工程测试、Chrome 验收、Agent 边界分别报告）

1. **工程与契约验收**：
   * `formatVersion 1/2/3` 旧摘要硬断言零回归；`npm run check:contracts:browser` 通过；`npm run check:docs` 通过；
   * 覆盖 `component-workflow`、跨课程组件库迁移/保存/不可变版本、L1/L2 校验诊断、运行方案 `compile → prepare → registerRelease`、通用非文本引用派生与 `agentInterface` 权限交集全部单测与集成测试。
2. **桌面 Chrome 真实产品验收**：
   * 扩展 [courseComponentDesign.spec.mjs](../../../apps/web/e2e/courseComponentDesign.spec.mjs)，在桌面 Chrome 验证「组件库」一级导航、从零共创 C1（含 760/320px 实测与 `repair`）、开发者导入现有四类组件包查看诊断与预览、固化版本、在任务设计装配 `step/companion` 并「学生视角试玩」、确认发布后学生端打开/自动保存/刷新恢复/非文本引用、浅深色/窄桌面与中文输入法。
3. **工作区 Agent 边界验收（Phase 2）**：
   * 验证 `helpPolicy.questions=disabled`、`workspaceOps=disabled`、`predictionGate=on` 下 `agentInterface` 严格受限；验证伪造非文本引用 `copy` 被所有者拒绝；验证 `initiator='agent'` 观察与学生观察严格分离；工程测试、Chrome 验收与教学效果分别报告，跳过不计通过。
