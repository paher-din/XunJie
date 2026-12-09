---
name: component-design-review
description: 为当前作品设计可见行为断言与视觉审查，用真实浏览器验证生成的页面并修订。
---

# 组件制作审查

初态、学生尝试、常见误解、反馈与改正须在成品中可区分；作答前保留挑战，修改后清除过期反馈。布局、视觉层次、对比度和键盘操作都要按真实用法核对；延迟判定须验证「发生移动」与「提交后判定」两个事实。通读题干与选项确保区分明确，反馈涉及的定位与重看须可在原材中找到并写进验收，窄屏按最长真实材料核对。

## 视觉与工艺审查底线

- **克制层次与中性纸面**：材料占视觉焦点，采用 `--paper`、`--sunken`、`--hover-bg`、`--chip-bg` 区分表面，用 1px hairline（`--line` / `--line-strong`）分隔，禁止 `.xj-surface` 内再套一张带框卡片。主色调仅使用 `--accent` / `--accent-deep` / `--accent-soft` / `--accent-line`，状态反馈使用亮底深字语义变量（`--status-*-bg/fg`、`--tint-*-bg/fg/line`、`--tag-*-bg/fg/line`），禁止硬编码色值，同时适配宿主浅色与深色模式。
- **按钮与文字角色**：`.primary`（默认按钮）每页至多 1–2 个用于主动作；选项列表用 `.choice`，模式切换用 `.xj-seg > .seg`，筛选用 `.chip`，次要动作选 `.outline` / `.ghost`，状态切换通过 `aria-pressed="true"` 表达。仅 `h1–h3` 用衬线标题，数值与表内数字用 `.xj-mono` / `.is-num`，字号严守 `11/12/13/15/17/20/22/28/34` 九级阶梯，禁止覆写官方控件圆角、边框、配色与字族。
- **反模板噪声**：只保留一次标题说明（禁止英文眉标 kicker、装饰序号 `01/02`、Emoji 图标、渐变字、宽于 1px 的彩色左竖线或大面积投影）。正文对比度 ≥4.5:1，起步控件 ≥32×32px、语义名称与 Tab 焦点齐全，760px / 360px / 320px 零横向溢出，图表与端口共用基准。[设计方法](references/design-methods.md)
- **交互与动效审查**：反馈提交后浮现、修改即清过期；复位/关闭焦点回触发键；选项组方向键可操作、拖拽有键盘替代；状态变化不引起布局跳动、数值等宽不抖；动效走 150/240/350/500ms 与 S/B 曲线、幅度减半，减少动效下直接落位且保留状态差异；正式控件过渡保持底座原样。键盘路径用 `press` 实测，修改后断言过期反馈 `hidden`。

## 浏览器步骤

在 `detail` 写清操作与预期；跨宽成立的几何约束可共用断言，仅单宽成立则设共有锚点。`checks` 每项含 `name` 和 `steps`，各情景在 760px 和 320px 独立从头运行。`target` 和 `to` 写稳定唯一的 HTML id（字母开头，不带 `#`）：

- `{action:"drag",target:"…",to:"…"}` 拖拽并用 `inside`/`text` 验证落点、占位或互换变化。
- `{action:"click",target:"…"}`、`{action:"press",target:"…",key:"Enter"}`、`{action:"fill",target:"…",value:"…"}`（press 支持 Space、Tab、Escape、方向键、Home、End）。
- `{action:"text",target:"…",contains:"…"}`、`{action:"inside",target:"…",to:"…"}`、`{action:"hidden",target:"…"}`。
- `{action:"enabled",target:"…",value:false}`、`checked`（布尔值）和 `value`；勿点击隐藏或禁用控件。
- 每种 `requiredActions` 须在步骤中实测，拖放题至少在两种宽度分别验证结果改变。
- `{action:"aligned",target:"…",to:"…",axis:"x"}`（`x`/`y`/`either`，中心差 ≤1 CSS px）。

每个情景以可观察断言收尾；移动对象保留稳定 id。声明了 `semanticReferences` 与 `agentInterface` 时，同时复核 `listPath`/`stateViews` 路径准确落在 `stateShape` 内、不混入技术 ID、暴露操作声明 `prohibitsWorkMutation: true` 并写清 `nonClaims`。
