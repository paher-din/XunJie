---
name: component-design-review
description: 为当前作品设计可见行为断言与视觉审查，用真实浏览器验证生成的页面并修订。
---

# 组件制作审查

区分初态、尝试、常见误解、反馈与改正。作答前不泄题，修改后清空旧反馈。延迟判定要分别验证移动和提交。消除选项歧义，提示能定位原文。用最长真实材料测试窄屏。

## 视觉与工艺审查底线

- **层次**：材料优先。表面用 `--paper`、`--sunken`、`--hover-bg`、`--chip-bg`，1px `--line` / `--line-strong` 分隔，`.xj-surface` 内不套框。用 `--accent` 及其色阶和 `--status-*`、`--tint-*`、`--tag-*` 语义变量，禁硬编码色值，检查浅深主题。
- **文字**：仅 `h1–h3` 用衬线标题，沿用默认尺寸（h3 为 17px）。数值用 `.xj-mono` / `.is-num`。字号限 `11/12/13/15/17/20/22/28/34`。正式控件沿用底座字族、圆角和颜色。
- **视觉**：标题说明只留一次，去掉英文眉标、装饰序号、Emoji、渐变字、粗彩边和大投影。正文对比度 ≥4.5:1，入口 ≥32×32px，有名称和焦点。760/360/320px 无横向溢出，图表与端口对齐。[设计方法](references/design-methods.md)
- **交互**：用 `press` 验证键盘路径和焦点回归，拖拽有键盘替代。改后断言旧反馈 `hidden`。动效用 150/240/350/500ms 与 S/B 曲线，减动时直接落位。图表另读 `course-component-design` 的 `references/graphics-and-data.md`。

## 浏览器步骤

打样和结果图左侧为桌面，右侧为 320 px。逐图核对主体图形、标注、控件是否可辨，检查动作前后差异。截图无法证实的功能以操作断言为准。按图指出具体位置和受影响的操作再修订。已通过的设计沿用最新稿。

把开场写入 `detail.proof`，操作和预期写入 `checks`。宿主用 Chrome 验证并回传实屏。不要用 `run_command` 启动 Chrome、Playwright 或 Puppeteer，Windows 命令沙箱无法完成浏览器验收。

在 `detail` 写清操作与预期；跨宽成立的几何约束可共用断言，仅单宽成立则设共有锚点。`checks` 每项含 `name` 和 `steps`，各情景在 760px 和 320px 独立从头运行。`target` 和 `to` 写稳定唯一的 HTML id（字母开头，不带 `#`）：

`<button>` 选 `primary`（1–2 个主动作）、`outline`、`ghost`、`choice`（选项）、`chip`（筛选）或 `.xj-seg` 内的 `seg`（用 `aria-pressed="true"` 标明激活）。不改高度、边框、字号和阴影。多行卡片要容纳名称和说明。仅自绘控件标 `data-skin="custom"`，保留语义和键盘操作。

- `{action:"drag",target:"…",to:"…"}` 拖拽并用 `inside`/`text` 验证落点、占位或互换变化。
- `{action:"click",target:"…"}`、`{action:"press",target:"…",key:"Enter"}`、`{action:"fill",target:"…",value:"…"}`（press 支持 Space、Tab、Escape、方向键、Home、End）。
- `{action:"text",target:"…",contains:"…"}`、`{action:"inside",target:"…",to:"…"}`、`{action:"hidden",target:"…"}`。
- 每种 `requiredActions` 都实测。每次拖放后立即验证落点或可见变化。检查中间态和结果图，确保控件内文字完整、相邻控件不遮挡。
- `{action:"enabled",target:"…",value:false}`、`checked`（布尔值）和 `value`。勿点击隐藏或禁用控件。
- `{action:"aligned",target:"…",to:"…",axis:"x"}`（`x`/`y`/`either`，中心差 ≤1 CSS px）。

每个情景以可观察断言收尾；移动对象保留稳定 id。声明了 `semanticReferences` 与 `agentInterface` 时，同时复核 `listPath`/`stateViews` 路径准确落在 `stateShape` 内、不混入技术 ID、暴露操作声明 `prohibitsWorkMutation: true` 并写清 `nonClaims`。
