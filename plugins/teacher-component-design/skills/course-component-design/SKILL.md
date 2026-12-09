---
name: course-component-design
description: 和教师问清并确认教学活动，细化布局、视觉工艺、交互和验收，再按详细设计编写可试玩的组件。
---

# 课程组件设计

先盘点再新建。新建组件先调 `design_course_component` 的 `mode: 'inventory'` 查询教师组件库已有可复用或可派生组件；若已有高度相似版本，优先建议直接复用或克隆派生；若仅需调整引导话术，引导修改教学 Skill。点「继续此方案」「继续此设计」先用 `read` 看选中 `view`，制作时读 `checks` 核对元素与预期，长字段用 `nextOffset` 续读。「修改这版」沿用选中作品。只要求讨论、计划或设计时在该阶段停下；要求成品时持续做到浏览器验收通过。

## 与教师确定方案

从描述、前轮回答和现有材料归纳学生要练习的判断。找一个最可能改变活动的问题，用 `design_course_component` 的 `ask` 询问并等待；用课堂两种具体做法说明取舍，保留自由回答，再依回答判断是否还有缺口。不问固定问题清单，也不用教师决定像素、事件或技术栈；委派的细节给合适默认值。

用 `confirm` 把学生学什么、做什么、何时得反馈、如何见目标达成写成短方案。确认后取得 `planId`，按需停下或继续细化；跳过或关闭则保留已谈妥内容。仅要方案就交付记录；已有选中方案或验收过作品直接进入下一阶段。

## 把方案落实为设计

读完 `component-design-review` 和 [视觉与交互工艺](references/visual-craft.md) 再调用 `detail`。用真实材料推演初态、尝试、反馈与修改：写清开场可见材料、首个动作、反馈时机与键盘路径、改后清态、并排对照区与窄屏阅读顺序。`presentation` 填 `direction`（视觉重心、`.xj-split`/`.xj-surface` 原语、按钮角色如 `.choice`/`.seg`/`.chip`/`.outline`/`.primary` 分工，拒绝满屏黑按钮与卡中套卡）、`materialId`、`entryId`；需连线时定义端口与几何基准。[跨课程示例](references/design-examples.md)

面向跨课程复用或需恢复状态的组件，在 `detail` 设 `outputFormatVersion: 4`、填 `summary` 与 `tags`，并按需声明 `stateShape`（仅存学生作品，只读材料走 `window.courseWork.materials`）、`semanticReferences`（优先 `component-state-objects` / `component-text-excerpt`）与 `agentInterface`（高信噪比只读投影与 `nonClaims`）。

用 `requiredActions` 和 `checks` 拆出可操作情景，`coverage` 填对应情景全名。先 `read targets` 核对原名；同名更新，其余保留，删并用 `retireScenarios` 写明原因。按预审修矛盾后取 `designId`；只要详细设计就在这里交付。

## 制作和实操

制作前按需读 [视觉与交互工艺](references/visual-craft.md)，直接组合底座注入的 `@layer foundation` 按钮与 `.xj-*` 原语：主按钮仅限 1–2 个，复位用 `.outline`，选项卡用 `.choice`，模式切换用 `.xj-seg > .seg`，筛选用 `.chip`，轻辅助用 `.ghost`，激活加 `aria-pressed="true"`；动效只加自定义交互区，走 150/240/350/500ms 与 S/B 曲线、幅度减半、减少动效直接落位；禁止改写正式控件圆角/色值/字族、用阶梯外字号或堆砌黑按钮与 Emoji。

逐句核对可逆承诺写入 `returnPaths`（无则填 `[]`），用 `build_course_component` 提交 `designId`、`markup`、`css`、`script`（修订先 `mode=read` 再 `mode=edit` 定点替换）。

页面须独立离线运行并兼容浅深双主题。浏览器失败优先 `mode=repair` 引 `draftId` 与 `designId` 提交局部 `edits`；改验收则存同方案新 `detail` 后传 `edits:[]` 重测。通过后交付预览并提示一个可试动作。
