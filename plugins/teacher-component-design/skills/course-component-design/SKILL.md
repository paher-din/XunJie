---
name: course-component-design
description: 和教师问清并确认教学活动，细化布局、视觉工艺、交互和验收，再按详细设计编写可试玩的组件。
---

# 课程组件设计

新建先用 `design_course_component` 的 `inventory` 盘点组件，优先复用、派生相似作品。仅改引导话术可改教学 Skill。独立的资料读取可同一步发起。「继续此方案」「继续此设计」用 `read` 读选中 `view`，按需读 `checks`，用 `nextOffset` 续读。「修改这版」沿用选中作品。只要求方案或设计时在该阶段停下，要求成品则做到浏览器验收通过。

## 与教师确定方案

从描述、前轮回答和现有材料归纳学生要练习的判断。找一个最可能改变活动的问题，用 `design_course_component` 的 `ask` 询问并等待；用课堂两种具体做法说明取舍，保留自由回答，再依回答判断是否还有缺口。不问固定问题清单，也不用教师决定像素、事件或技术栈；委派的细节给合适默认值。

用 `confirm` 确认目标、操作、反馈和验收。按教师选择停下或拿 `planId` 细化。已有选中方案或作品直接进入下一阶段。等上一步回执再提交依赖它的操作。

## 把方案落实为设计

读完 `component-design-review` 和 [视觉与交互工艺](references/visual-craft.md) 再调用 `detail`；按需加读 [图形与数据工艺](references/graphics-and-data.md)、[图表选型](references/data-charts.md)、[交互与可达性](references/interaction-craft.md)。用真实材料推演初态、尝试、反馈与修改：写清开场可见材料、首个动作、反馈时机与键盘路径、改后清态、并排对照区与窄屏阅读顺序。`presentation` 填 `direction`（视觉重心、`.xj-*` 原语与按钮角色分工，拒绝满屏黑按钮与卡中套卡）、`materialId`、`entryId`；需连线时定义端口与几何基准。[跨课程示例](references/design-examples.md)

面向跨课程复用或需恢复状态的组件，在 `detail` 设 `outputFormatVersion: 4`、填 `summary` 与 `tags`，并按需声明 `stateShape`（仅存学生作品，只读材料走 `window.courseWork.materials`）、`semanticReferences`（优先 `component-state-objects` / `component-text-excerpt`）与 `agentInterface`（高信噪比只读投影与 `nonClaims`）。

用 `requiredActions` 和 `checks` 拆出可操作情景，`coverage` 填情景全名。修改旧作先 `read targets`，同名更新，删并用 `retireScenarios` 写明原因。预审失败用 `detail` 带回执 `retryId`，只重传有误的完整字段。

## 制作和实操

在 detail 用 proof.markup/css 画开场关键帧，带 materialId、entryId。方向写明视角、轮廓、层次、状态色及第一眼焦点。presentation.walkthrough.scenario 引核心情景；有中间态时 middleStep 填学生操作后对应的断言步号。看打样回执再写全页。复用打样的图形与正式控件，按底图、动态数据与操作标记分层。审稿方法见[视觉与交互工艺](references/visual-craft.md)。

可逆承诺写入 `returnPaths`（无则填 `[]`）。用 `build_course_component` 提交 `designId`、`markup`、`css`、`script`，省略 mode 和验收字段。过长才分段 `part`，最后只传 `mode=assemble`、`designId`。修订先 `read` 再 `edit`。

独立离线运行，兼容浅深主题。核对实屏和读数，有具体缺陷才改。无论验收成功或失败，均用最新回执的 `draftId` 和 `designId`，以 `mode=repair` 提交局部 `edits`，不重写整页。改验收则存同方案新 `detail` 后传 `edits:[]` 重测。无图注明视觉待复核，通过即交付可操作预览。
