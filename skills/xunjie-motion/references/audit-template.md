# 审查输出模板（纯文本降级）

默认用 [audit-report.md](audit-report.md) 生成交互审查页；只有环境不能打开 HTML、或用户明确要 Markdown 时，才用本模板。

## 一、盘点（3–5 句）

写清现有做法，不评价：

- 动效实现：CSS transition/animation、FLIP、`@starting-style`、View Transitions、第三方库（有/无）。
- 常用时长与曲线，四档之外的值出现在哪里。
- `prefers-reduced-motion` 覆盖范围。
- 桌面与窄屏的触发差异，是否有 hover 位移、resize 动画。
- 哪些状态切换是整棵子树换人。

## 二、候选清单（最多 10 条）

按「使用频率 × 迷失感 × 改动成本」从高到低编号。每条用下面的块，不要压成一张宽表——字段多，表格会读不清。

```markdown
### 1. 审阅行 → 提交详情（模式 a）

- 位置 / 平台：教师空间 · 作业审阅，桌面点击行；窄屏为整页推入
- 现状：选中后右栏整块换成详情，行内头像消失；详情标题从左侧淡入，无来源
- 承接元素：行内 32px 头像 → 详情标题左侧头像；行标题 → 详情标题
- 运动路径：头像从行内矩形 FLIP 到详情位（240ms，S 曲线，origin top-left）；
  标题从 -6px 归位（240ms）；事实条与正文 150ms 淡入，延迟 140ms；
  未选中行降到 58%
- 收益 / 成本：高 / 中（改 `TeacherSpace.tsx` + `teacher-space.css`，需处理滚动复位）
- 代码范围 / 风险：`rowHandoff`、`useLayoutEffect` 测量时机、列表滚动后 rect 偏移；
  详情可能是空态/骨架，需等真实节点出现再交接
```

编号后只写标题与模式字母；字段顺序固定，方便逐条比较。

末尾固定一句：

> 回复编号，我按号逐条改；未选中的不动。每条开始前我会先列文件和风险。

## 三、单条交付

```markdown
## T1 审阅行 → 提交详情

**改动文件**
- `apps/web/src/teacher-space/TeacherSpace.tsx`
- `apps/web/src/teacher-space/teacher-space.css`

**实现**
- 点击行时记录 32px 头像矩形；`useLayoutEffect` 在详情挂载后 FLIP 回原位（240ms，S）
- 详情标题 `translateX(-6px)` 进场；事实条/正文 150ms + 140ms 延迟淡入
- 其余行降到 58%；`scrollTop` 复位改到 `useLayoutEffect`，避免先闪一帧

**验收**
- 首末帧：通过（静止态与改动前一致）
- 长标题 / 空提交 / 滚动后选中：通过
- 动画中切换上一份/下一份：通过（`navStep` 方向 ±6px）
- 减少动效：通过（全局降级，无位移）
- 工程检查：`web:typecheck`、相关单测、`build -w @xunjie/web`
- 浏览器：Chrome 57417，双向进入/返回已目检；窄屏未测（本次不涉及）

**遗留**
- 审阅数据为空时只能验组件测试，真实数据待学校身份就绪
```

验收项按 `SKILL.md` 的清单逐条写「通过 / 未测 / 不涉及」，不要只写「已完成」。未执行就写未执行。
