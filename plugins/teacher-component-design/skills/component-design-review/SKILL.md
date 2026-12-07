---
name: component-design-review
description: 为当前作品设计可见行为断言，用真实浏览器验证生成的页面并修订。
---

# 组件制作审查

初态、学生尝试、常见误解、反馈与改正须在成品中可区分；作答前保留挑战，修改后清除过期反馈。布局、对比度和键盘操作都要按真实用法核对；延迟判定须验证「发生移动」与「提交后判定」两个事实。通读题干与选项确保区分明确，反馈涉及的定位与重看须可在原材中找到并写进验收，窄屏按最长真实材料核对。

让材料占视觉焦点，弱化次要动作，窄屏按阅读顺序堆叠。以 `--canvas`、`--ink`、`--muted`、`--line`、`--accent-deep` 为底，正文对比度≥4.5:1，起步控件≥32×32px、语义名称与 Tab 焦点齐全，去无关徽章、只保留一次标题说明，图表与端口共用基准。[设计方法](references/design-methods.md)

## 浏览器步骤

在 `detail` 写清操作与预期；跨宽成立的几何约束可共用断言，仅单宽成立则设共有锚点。`checks` 每项含 `name` 和 `steps`，各情景在 760px 和 320px 独立从头运行。`target` 和 `to` 写稳定唯一的 HTML id（字母开头，不带 `#`）：

- `{action:"drag",target:"…",to:"…"}` 拖拽并用 `inside`/`text` 验证落点、占位或互换变化。
- `{action:"click",target:"…"}`、`{action:"press",target:"…",key:"Enter"}`、`{action:"fill",target:"…",value:"…"}`（press 支持 Space、Tab、Escape、方向键、Home、End）。
- `{action:"text",target:"…",contains:"…"}`、`{action:"inside",target:"…",to:"…"}`、`{action:"hidden",target:"…"}`。
- `{action:"enabled",target:"…",value:false}`、`checked`（布尔值）和 `value`；勿点击隐藏或禁用控件。
- 每种 `requiredActions` 须在步骤中实测，拖放题至少在两种宽度分别验证结果改变。
- `{action:"aligned",target:"…",to:"…",axis:"x"}`（`x`/`y`/`either`，中心差 ≤1 CSS px）。

每个情景以可观察断言收尾；移动对象保留稳定 id。声明了 `semanticReferences` 与 `agentInterface` 时，同时复核 `listPath`/`stateViews` 路径准确落在 `stateShape` 内、不混入技术 ID、暴露操作声明 `prohibitsWorkMutation: true` 并写清 `nonClaims`。
