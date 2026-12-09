# 图形来源与许可

所有 SVG 随应用本地分发。资源冻结日期：2026-10-10；取自本次已确认评审稿的本地资产，不在运行时访问 Iconify。

## Solar

- 作者：480 Design。
- 原项目：https://github.com/480-Design/Solar-Icon-Set
- 本次 SVG 分发来源：Iconify Solar 集合，本次评审的本地快照。
- 个人资料语义复核补入 `star-linear`、`graph-up-linear`、`folder-with-files-linear` 与 `chat-square-line-linear`，直接取自 [Iconify 的 Solar 数据](https://github.com/iconify/icon-sets/blob/master/json/solar.json)，路径未修改；资产摘要随 `provenance.json` 归档。
- 许可：[Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/)。[完整条款](https://creativecommons.org/licenses/by/4.0/legalcode)。
- `clock-circle-bold.svg` 为 2026-12-07 导航「定时任务」选中态补绘的实心变体：沿用 `clock-circle-linear` 的 24px 画布与圆环轮廓，整圆填实，时针与分针以背景镂空，保持与首页、Agent 对话选中态一致的黑色填充；`clock-circle-linear.svg` 未改。
- 其余 Solar 图形未修改路径；显示尺寸、颜色与实例化时的内部 ID 调整由组件控制。

## Kubai Icons

- 作者：Kubai087 与 Kubai Icons contributors。
- 原项目：https://github.com/kubai087/kubai-icons
- 许可：[MIT License](https://github.com/kubai087/kubai-icons/blob/main/LICENSE-ICONS)；`icons-line/` 目录同样以 MIT 分发。
- `course-agent-linear.svg` 取自 Kubai line `whiteboard`；仅补动画 class 与 `pathLength`，图形路径未改。
- `task-design-linear.svg` 取自 Kubai line `layout-template`；仅补动画 class，图形路径未改。
- `student-review-linear.svg` 取自 Kubai line `user-pen`；仅补动画 class，图形路径未改。
- `library-linear.svg` 取自 Kubai line `library`；仅补动画 class，图形路径未改。
- `clock-linear.svg` 取自 Kubai line `clock`；图形路径未改，保留时针、分针图层供提交时刻旋转。
- `layers-linear.svg` 取自 Kubai line `layers`；图形路径未改。
- `layers-bold.svg` 为「组件库」导航选中态：取自 Kubai line `layers` 的 fill 变体，只把顶部闭合菱形填实，下面两层 chevron 保持 1.5px 线稿；`layers-linear.svg` 未改。
- `target-linear.svg` 取自 Kubai line `target`；图形路径未改。
- `submission-paperclip-linear.svg` 取自 Kubai line `paperclip`；图形路径未改，用于作业审阅提交概况与附件区。
- `send-linear.svg` 取自 Kubai line `send`；图形路径未改，保留 `data-l` 图层用于「发送反馈」的发送动画。动画还原自 Kubai `packages/core/src/line-motion.js` 的 `keys` 效果（MIT）。
- `feedback-message-linear.svg` 取自 Kubai line `message-square-text`；图形路径未改，用于「教师反馈」标题。
- `student-quote-linear.svg` 取自 Kubai line `quote`；图形路径未改，用于「学生说明」标题。
- `drag-handle-linear.svg` 取自 Kubai line `grip-vertical`；六个圆点分两列、每列三点（竖握），圆点位置与半径未改，只把每个圆写成独立 path，用于学习清单的拖动排序柄。
- `readiness-todo-linear.svg` 取自 Kubai line `clipboard-list`；`readiness-ready-linear.svg` 取自 Kubai line `clipboard-check`。两者路径未改，用于任务发布准备的未完成／已就绪两态。
- `release-record-linear.svg`、`release-audience-linear.svg`、`release-deadline-linear.svg`、`release-course-linear.svg` 分别取自 Kubai line `receipt`、`users`、`alarm-clock`、`graduation-cap`；路径未改，用于发布记录、发放范围、截止时间与所属课程。
- `publish-gate-linear.svg` 取自 Kubai line `lock-keyhole`；路径未改，用于发布准备未完成时的闸口提示。
- `badge-info-linear.svg` 取自 Kubai line `badge-info`；路径未改，仅将描边与填充改为 currentColor，用于设置页「关于」入口。
- `hash-linear.svg` 取自 Kubai line `hash`；路径未改，仅将描边改为 currentColor 并合并为 1.5px 单组描边，用于设置页「IM 通道」入口。
- `bell-linear.svg` 取自 Kubai line `bell`；路径未改，用于教师端「收件箱」导航。`bell-bold.svg` 为同库 line 的 fill 变体：铃身与铃舌填实、横杆保持线稿，用于该入口的选中态。
- `sprout-linear.svg` 取自 Kubai line `sprout`；路径与 1.5px 描边未改，仅将描边改为 currentColor，并把 viewBox 收紧到 `1.5 1.5 21 21`，让小尺寸与 Solar 图标视觉等大。`sprout-bold.svg` 为同一轮廓的项目补绘实心变体：两片叶的闭合轮廓填实，茎改为 2.6px 圆头条，用于导航选中态的黑色填充。两者共同承担 Agent 对话、Agent 个性化、对话来源、输入框与学习助手标识。
- `guide-compass-linear.svg` 取自 Kubai line `compass`；仅补动画 class，图形路径未改。悬停时指针绕中心阻尼摆动后归北，动画参考 Kubai `fx` 的 wiggle（MIT），用于设置页「使用引导」入口。
- `inbox-release-duotone.svg`、`inbox-updated-duotone.svg`、`inbox-feedback-duotone.svg`、`inbox-submitted-duotone.svg`、`inbox-tray-duotone.svg` 依次取自 Kubai duotone `clipboard-plus`、`rotate-cw`、`notebook-pen`、`clipboard-check`、`inbox`；沿用 16px 双色网格。主副色改为 `currentColor`、副色 32% 透明度，保留 `data-l` 图层并补 hover 动效 class，用于收件箱通知类型与空态；图形路径未改。

## OpenMoji

- 作者：HfG Schwäbisch Gmünd 与 OpenMoji contributors。
- 原项目：https://openmoji.org/ · https://github.com/hfg-gmuend/openmoji
- 本次 SVG 分发来源：Iconify OpenMoji 集合，本次评审的本地快照。
- 许可：[Creative Commons Attribution-ShareAlike 4.0 International](https://creativecommons.org/licenses/by-sa/4.0/)。[完整条款](https://creativecommons.org/licenses/by-sa/4.0/legalcode)。
- 原 SVG 路径保留；未解锁状态由 CSS 降饱和显示。徽章外框、等级数字与文字是独立界面元素。后续修改 OpenMoji 图形时，记录改动并沿用 CC BY-SA 4.0。

## 项目专属图形

`minus-circle-linear.svg` 为停用状态绘制的圆圈减号，沿用 24px 画布、1.5px 线宽和圆润端点，归属与许可同本节其他项目图形。

`skill-linear.svg` 为技能列表绘制的拼图轮廓，沿用 24px 画布、1.5px 线宽和圆润转角，归属与许可同本节其他项目图形。

`provider-custom-linear.svg` 为自定义供应商补绘的项目图形：插头与加号表示添加自己的模型服务连接，沿用 24px 画布、1.5px 线宽及圆润端点与转角，归属与许可同本节其他项目图形。

`eye-linear.svg` 为密钥显隐按钮补绘的项目图形，沿用 24px 画布、1.5px 线宽及圆润端点，归属与许可同本节其他项目图形。

`learning-space`、`virtual-board`、`digital-waveform`、`load-board`、`insert-prompt`、`unpin` 是本项目确认的自绘图形；随项目代码按 Apache-2.0 授权，见根目录 [LICENSE](../../../../LICENSE)。品牌 Logo、芽形象和应用图标不在此列，见根目录 [TRADEMARKS.md](../../../../TRADEMARKS.md)。

`analogy` 为个人资料复核时新增的项目自绘图形，用圆形与菱形的对应关系表达类比解释；沿用 24px 画布、1.5px 线宽及圆润端点与转角，归属与许可同上述项目专属图形。

`sun` 为 2026-10-11 深色模式「外观」入口时新增的项目自绘图形：本地图标快照没有太阳图形（Iconify 检索在本机不可达），按 Solar Linear 同风格补绘——中心圆加八向短芒，与 Solar 的 `moon` 配对表达浅色 / 深色；归属与许可同上。

`model` 为 2026-10-11「模型」图标重设计时新增的项目自绘图形：等轴测立方体表示模型这一产物 / 模块，顶面菱形加两条立面棱线；沿用 24px 画布、1.5px 线宽及圆润端点与转角，归属与许可同上。

`upload-minimalistic` 为资料库上传入口补绘的 Solar 衍生图形：保留 `download-minimalistic` 的底部托盘轮廓与 24px 画布、1.5px 线宽，箭头翻转为向上，与下载导出形成方向配对；按 CC BY 4.0 标注。

`inbox` 为 2026-12-03 收件箱一级入口新增的项目自绘图形：方盒轮廓内收出一道托盘折线，沿用 24px 画布与 1.5px 圆头描边；选中态 `inbox-bold` 用同一轮廓加粗到 2.2px。此处不做实心填充是一次有意的例外：收件箱靠「盒体 + 托盘线」识别，全填充在 20px 下会糊成一块、内置的白色托盘缝又读成电池或卡片，加粗描边才能同时保住图形特征与选中重量。归属与许可同本节其他项目图形。## 文件图标系统（2026-12-02）

- `file-text`、`file-pdf`、`file-word`、`file-slides`、`file-sheet`、`file-image`、`file-video`、`file-audio`、`file-archive`、`file-markdown`、`file-code`、`file-html`、`file-unknown`、`file-multi`、`material-text` 沿用 Solar `file-text-bold-duotone` 的 24px 页壳轮廓（圆角 7.0、折角 6.5），内部类型标志为学习空间项目自绘。按 CC BY 4.0 继续标注，作者记为 480 Design / 学习空间项目。
- `link` 为项目自绘的三段圆角链环；`library` 继续沿用 Kubai `library`，图形路径未改。
- 24px 画布、页壳 20 × 20、描边 1.5；无折角类型（archive / unknown / multi / material-text）不套折角与范围框。

## 既有品牌资源

`brand-deepseek-native.svg` 与 `brand-mimo-native.svg` 从本仓库原有 `app/public/models/` 原样迁入。来源与授权沿用原有资产记录，本轮未重新核验；不以通用图标库的许可覆盖品牌图形或商标。看板明确标为「既有品牌资源」。

`brand-github-native.svg` 原样取自 [GitHub Octicons 的 mark-github-16](https://github.com/primer/octicons/blob/68ec2de8d0ddfcbb7497da01d0b7d98eb5593020/icons/mark-github-16.svg)，以单色用于 GitHub 导入入口；图形本身未修改，填色随主题变化。Octicons 仓库采用 MIT 许可，GitHub 标识及商标仍依 [GitHub 品牌指南](https://brand.github.com/foundations/logo)使用；完整许可见组件包的 `THIRD_PARTY_NOTICES.md`。

图标看板逐项显示来源、作者、许可和修改说明；此文件随应用源码保留，后续正式分发时一并放入第三方资源说明。

`workbench` 为教师端侧栏「工作台」补绘的项目图形：四个圆角方格表示课程与任务的工作区；线性版沿用 24px 画布与 1.5px 线宽，粗体版以实心方格对应选中态，归属与许可同上述项目专属图形。
