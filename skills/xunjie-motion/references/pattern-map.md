# 模式 → 循阶落点

扫描时先按行为归类，再找承接元素。文件与选择器是入口，不是唯一实现；行号会漂移，读代码确认。

## a. 页面导航

**识别信号**：列表行 → 详情页；课程卡 → 课程工作台；任务卡 → 任务详情；返回按钮；标题在滚动中收进顶栏。

**承接元素**：行标题（同一行字）、行内缩略图/头像、返回按钮上的一行小字。

**循阶落点**：

- `apps/web/src/components/AppShell.tsx`：`.page-enter` 的入场与 `location.key` 重挂；返回时焦点与滚动恢复。
- `apps/web/src/pages/AgentPage.tsx`：会话切换、消息区、输入框。
- `apps/web/src/teacher-space/TeacherSpace.tsx`：课程/任务切换、标签页。
- `apps/web/src/product/ProductHome.tsx`、`ProductAgent.tsx`：产品首页与对话页。

**已有手法**：`page-enter` + `enterRise` 级联；`.chat-view-fade`；`location.key` 重挂与 REPLACE 豁免。

**风险**：路由重挂会把输入框、滚动、焦点全部重来；标题如果分属两个组件，需要先确认能否共用同一节点。

## b. 卡片展开

**识别信号**：任务卡/草稿卡 → 编辑器；课程卡 → 工作台；资料卡 → 预览；卡片下拉关闭。

**承接元素**：卡片外框与标题行；卡内图片/封面；卡片圆角。

**循阶落点**：

- `apps/web/src/teacher-space/TaskDesignPane.tsx`：`.t-project-row` → `.t-designer`；`designHandoff` / `backHandoff` 的 FLIP。
- `apps/web/src/teacher-space/teacher-space.css`：`.t-designer.is-handoff`、`.t-designer-body > *` 错峰。
- `apps/web/src/product/ProductHome.tsx`：课程卡、任务卡；`product.css` 对应卡片类。
- `apps/web/src/product/ActivityPage.tsx`：资料/成果卡 → 预览或侧栏。

**已有手法**：`getBoundingClientRect()` + `useLayoutEffect` + 内联 `transform`，动画结束后清样式；字段 `animation-delay` 错峰。

**风险**：详情可能是骨架态，不能等数据才长；编辑器里有受控 textarea、Monaco、iframe，缩放整块会让文字发虚；返回时列表可能已重排，需要等滚动恢复后再量卡片。

## c. 迷你条展开

**识别信号**：输入气泡 → 问答卡；迷你播放器/上传胶囊 → 面板；浮动入口 → 输入卡；通知条 → 详情。

**承接元素**：底边锚点、圆角、主按钮、标题；输入行与问题标题是同一张卡的两个形态。

**循阶落点**：

- `apps/web/src/product/SessionQuestion.tsx`：`.session-question-box`；`useClosingQuestion` 的保留旧卡。
- `apps/web/src/product/student-questions.css`：`session-question-grow` / `session-question-shrink`、选项错峰。
- `apps/web/src/product/ProductPromptInput.tsx`、`ProductAgent.tsx`、`ActivityPage.tsx`：输入框与问答卡的切换点。
- `packages/ui/src/chat/ConversationSections.tsx`：`.chat-composer`。

**已有手法**：`clip-path: inset(...)` 从底边 54px 长开/收回；`is-closing` 保留 240ms；选项 25ms 错峰。

**风险**：卡片有 `min(68vh, 620px)` 上限与内部滚动；窄侧栏下长问题会占满屏；作答后组件立刻卸载会硬切，必须保留旧卡到收回结束；`clip-path` 会裁掉阴影，动画结束要撤掉裁剪。

## d. 搜索与筛选

**识别信号**：搜索框上移、页标题退场、取消按钮滑入；输入时结果重排；命令面板/技能面板展开。

**承接元素**：搜索框本体、结果项、筛选 pill。

**循阶落点**：

- `apps/web/src/teacher-space/TeacherSpace.tsx`：`.t-review-search`、`.t-review-tools`、筛选 pill。
- `apps/web/src/product/ProductPromptInput.tsx`：`@` / `/` 命令面板、技能检索。
- `apps/web/src/product/ProductHome.tsx`：课程/任务筛选。
- `packages/ui/src/styles/app.css`：输入框命令面板的 `@starting-style` 与 slot。

**已有手法**：结果列表淡入（现为 160ms，改造时收敛到 150ms）；面板 `transform` 滑出、不压扁内容。

**风险**：筛选变化会把选中项移出视图；搜索框上移若改布局会推挤消息流；结果重排要 FLIP，不要给 `height` 加动画。

## e. 数据摘要展开

**识别信号**：数据卡 → 图表；进度环 → 报告；缩略图 → 相册；任务卡进度 → 详情统计。

**承接元素**：折线/柱、数字、标签、环。

**循阶落点**：

- `apps/web/src/teacher-space/TeacherSpace.tsx`：课程进展能量条、提交与反馈环、周柱。
- `apps/web/src/product/ActivityPage.tsx`：任务进度、成果统计。
- `packages/ui` 中的图表组件与 `DESIGN.md` 图表规范。

**已有手法**：能量条按状态着色；环悬停 1.025；周柱横向 1.06。

**风险**：图表重绘会丢连续感；数字与标签要原位缩放，不要换节点；图表库自带的入场动画可能和页面入场叠加，需要关闭其一。

## f. 控件打开面板

**识别信号**：更多/加号/下拉/日期字段 → 菜单或选择器；工具栏按钮 → 浮层；头像 → 账户菜单。

**承接元素**：控件自身角落、菜单项、高亮块。

**循阶落点**：

- `apps/web/src/teacher-space/TeacherSpace.tsx`：`.t-tab-menu`、`.t-review-group` 的更多菜单。
- `apps/web/src/product/ActivityPage.tsx`：工具栏、模型菜单、成果菜单。
- `packages/ui`：`DropdownMenu`、`Popover`、`Select` 等 Radix 封装。

**已有手法**：Radix 自带 `data-state` 与 `transform-origin`；项目菜单多用 240ms S。

**风险**：Radix 会卸载内容，共享元素不可用；菜单在滚动容器内要防裁切；关闭后焦点必须回触发按钮；不要给 `top/left` 加动画。

## g. 标签切换

**识别信号**：顶栏标签、分段控件、底栏、侧导航；选中态是一枚共享胶囊/底色。

**承接元素**：选择胶囊（前缘先走、后缘跟上）、标签文字、内容区。

**循阶落点**：

- `apps/web/src/teacher-space/TeacherSpace.tsx`：`.t-btab`、`data-tab-active`、标签面板。
- `apps/web/src/product/ActivityPage.tsx`：工作区标签、工具标签。
- `apps/web/src/product/ProductHome.tsx`：筛选 pill。
- `packages/ui/src/styles/app.css`：分段控件与导航选中态。

**已有手法**：标签栏最右一枚图标按钮；选中面板 `display` 切换。

**风险**：胶囊如果每项各画一个，切换时是两枚底色硬切；必须一枚共享节点移动。文字宽度变化会导致胶囊拉伸，注意测宽。内容区从选中方向进入时不要整块缩放。

## h. 布局重排

**识别信号**：宫格/列表切换、排序、插入/删除、展开/收起、发送反馈后换组、筛选后列表变化。

**承接元素**：每个列表项自身；跨行的项从行尾离开、行首进入。

**循阶落点**：

- `apps/web/src/teacher-space/TeacherSpace.tsx`：`.t-submission-row`、`data-submission-id`、`snapshotRows` / `flipTick` 的 FLIP。
- `apps/web/src/teacher-space/TaskDesignPane.tsx`：`.t-project-row` 列表、任务排序。
- `apps/web/src/product/ActivityPage.tsx`：资料/成果列表、讨论列表。
- `packages/ui`：任何 `map` 出来的列表。

**已有手法**：发送前量所有行矩形，提交后 FLIP 350ms；行 `z-index:2` 临时抬高；分组计数 240ms 翻牌。

**风险**：筛选把行移出视图时不要 FLIP，否则会飞向屏幕外；列表在滚动容器内，rect 要用视口坐标；快速连发两次反馈时旧 FLIP 未结束，新风应该接管当前帧；虚拟列表没有真实 DOM，不能逐项 FLIP。

## 扫描顺序

1. 路由与页面骨架：`apps/web/src/components/AppShell.tsx`、`apps/web/src/product/LearningApp.tsx`、`apps/web/src/teacher/TeacherApp.tsx`。
2. 每页的主状态切换：列表 ↔ 详情、列表 ↔ 编辑器、输入 ↔ 问答、面板开合。
3. 浮层与菜单：Radix 封装、焦点返回。
4. 列表重排：筛选、排序、发送后换组。
5. 微反馈：hover、press、focus、选中，确认没有布局位移。
6. 降级：`prefers-reduced-motion` 与加载指示。

每个候选都回到一句话：**用户点的那件东西，有没有一路活到下一状态？**
