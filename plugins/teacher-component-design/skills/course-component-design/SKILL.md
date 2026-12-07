---
name: course-component-design
description: 和教师问清并确认教学活动，细化布局、交互和验收，再按详细设计编写可试玩的组件。
---

# 课程组件设计

先盘点再新建。新建组件先调 `design_course_component` 的 `mode: 'inventory'` 查询教师组件库已有可复用或可派生组件；若已有高度相似版本，优先建议直接复用或克隆派生而非重复制作；若教师仅需微调 AI 引导话术或提问规则，引导其修改教学 Skill。教师点「继续此方案」「继续此设计」先用 `read` 看选中记录的 `view`，制作时读 `checks` 核对元素与预期，长字段用 `nextOffset` 续读。「修改这版」沿用选中作品。只要求讨论、计划或设计时在该阶段停下；要求成品时持续做到浏览器验收通过。

## 与教师确定方案

从描述、前轮回答和现有材料归纳学生要练习的判断。找一个最可能改变活动的问题，用 `design_course_component` 的 `ask` 主动询问并等待；用课堂两种具体做法说明取舍，保留自由回答，再依回答判断是否还有缺口（例如先定判断方式，再定何时给提示）。不要每次问固定问题清单，也不用教师决定像素、事件或技术栈；教师委托的细节给合适默认值。

用 `confirm` 把学生学什么、做什么、何时得反馈、如何见目标达成写成短方案。确认后取得 `planId`，按需停下或继续细化；若跳过或关闭则停下并保留已谈妥内容。仅要方案就交付记录；已有选中方案或验收过作品直接进入下一阶段。

## 把方案落实为设计

读完 `component-design-review` 再调用 `detail`。用真实材料推演初态、尝试、反馈和修改：写清学生打开时看到的材料、首个动作、并排对照区与窄屏阅读顺序。`presentation` 填 `direction`、`materialId`、`entryId`（写本材料特有的排版取舍、开场可见材料和键盘可达起步控件）；需连线时定义端口和几何基准。[跨课程示例](references/design-examples.md)

面向跨课程复用或需恢复状态的组件，在 `detail` 中设 `outputFormatVersion: 4`、填 `summary` 与 `tags`，并按需声明：`stateShape`（仅存需跨重开保存的学生作品，只读材料走 `window.courseWork.materials`）、`semanticReferences`（优先用通用 `component-state-objects` / `component-text-excerpt`）与 `agentInterface`（高信噪比只读投影与教学边界 `nonClaims`）。

用 `requiredActions` 和 `checks` 把每项承诺拆成可操作情景，覆盖子动作与可见结果，`coverage` 的 `activity`、`feedback`、`evidence` 填对应情景全名。先 `read targets` 核对原名；同名情景更新，其余保留，确需删并再用 `retireScenarios` 写明原名与原因。按预审修改矛盾后取得 `designId`；只要详细设计就在这里交付。

## 制作和实操

逐句核对确认的活动、反馈与达成依据，每项可逆承诺写入 `returnPaths`（`promise`、`scenario`、`target`），无则填 `[]`（收起/清除/撤回都要验证恢复原态）。用同一个 `build_course_component` 提交 `designId`、`markup`、`css`、`script`（修订选中作品先 `mode=read`，再 `mode=edit` 与唯一 `before` 定点替换）。

页面必须独立离线运行，用宿主主题变量区分材料、操作与反馈。浏览器失败优先用 `mode=repair` 引回执 `draftId` 与 `designId` 提交局部 `edits`；若改验收，存同方案新 `detail` 后用 `edits:[]` 重测原稿。通过后交付预览并告知一个可试动作。
