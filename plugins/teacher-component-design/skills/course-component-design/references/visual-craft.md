# 课程组件视觉与交互工艺

本页已列出组件所需的循阶设计规范，只读插件包内列出的参考文件。宿主已通过 `@layer foundation` 注入视觉底座、栅格原语、亮/深双主题变量与控件样式——**不要重造按钮和卡片，不要写死色值或阶梯外字号**。自定义 CSS 只用在学科交互区与自定义表面（拖拽卡、放置槽、反馈包装、数值读数、自选行）；正式控件（`button`/`input`/`textarea`/`select`/`h1–h3`）的几何、配色、字族与过渡保持底座原样，门禁逐值比对。

## 从材料到可审查的画面

先确定学生从画面要作出的判断。选能呈现关系的视角和比例，固定图形轮廓、线宽层次、背景与数据色的用途。建筑、器件、证据卡可使用不同视觉语言；阅读活动的主体可以是排印精良的原文。每项独立设计，无需建立题型模板。

用 detail.proof 打样首屏，以成品尺度画出真实材料和第一步。隐藏标签后，物体还能靠形状、位置或尺度辨认吗？按钮是否挤占材料？保留可复用的图形和布局，再补齐完整交互。图形底图、变化的数据、命中与选中区域分层；目标提示只在可操作时显现。

用核心情景比较开场、操作中的关键转折与结果。比较时保持视角、比例尺与色标一致。操作后验证数据本身，例如用 drawn 断言 SVG 数据线、text 核对同一地点同一时刻的具体读数。审查实屏上的标签避让、焦点与反馈，按问题定点修订。文字路线只报告可测事实，不能声称看过截图。

## 1. 气质与排印

- **中性纸面 + 一套强调蓝**：`--paper` 承载阅读与操作，`--sunken` 内嵌、`--raised` 浮层、`--hover-bg` 悬停、`--chip-bg` 次级填充；1px hairline（`--line`/`--line-strong`）分区。强调蓝（`--accent`/`--accent-deep`/`--accent-soft`/`--accent-line`）只出现在选中、焦点与聚焦指示，不铺大面积底。
- **文字四级**：`--ink` 正文/标题；`--ink-soft` 次级正文/等宽取值；`--muted` 辅助说明/元信息/空态文案（≥4.5:1）；`--faint` 只给纯装饰墨色，**不承载信息**。12–13px 链接/强调小字用 `--accent-deep`（6.3:1）非 `--accent`（4.0:1）；危险小字用 `--danger-deep`。
- **字族**：`h1–h3` 自动用「霞鹜文楷」衬线；正文/选项/按钮/标签用系统无衬线；数值/公式/统计数字/读数用等宽（`.xj-mono`/`.xj-metric-value`/`.is-num`）。**不要给任意文本另设 `font-family`**——等宽必须走这三个类，否则门禁按正文字族判失败；文楷不铺正文或大数字。
- **9 级字号阶梯** `11/12/13/15/17/20/22/28/34px`：推荐 15 正文、13 辅助、12 元信息、11 徽标、17 二级标题、28 页标题/大读数；**禁 14/16/18 或未吸附 rem 小数**。字重只用 **400/500/600**，行高收 **1.5/1.7/1.9**，字距 **-0.4/0/1/1.5px**。字号字重即层级上限。
- **双主题**：禁 `#fff`/`#000`/`rgba(...)` 硬编码进控件或文本背景，页面自动响应 `data-theme`；自定义 CSS 至少显式引用一次 `--canvas`/`--ink`/`--primary`，否则门禁给主题警告。图形、图表与动画另读 [图形与数据工艺](graphics-and-data.md)（工具路径 `references/graphics-and-data.md`）。

## 2. 按钮角色与选用（严禁满屏黑按钮）

所有 `<button>` 自动接入底座样式，但必须按语义赋 class（未加 class 变黑底 `.primary`）：

| 角色 class | 适用场景 | 用量与选中态 |
| --- | --- | --- |
| 默认 / `.primary` | 最终提交或核心执行（「提交判读」「验证结论」） | 整页至多 1–2 枚；不做选项/分类/列表卡 |
| `.outline` | 次要动作（「重置」「清除选择」「导出」） | 切换态加 `aria-pressed="true"` 转浅蓝 |
| `.ghost` | 安静工具动作（「收起」「上一步」「行内移除」） | 无边框、`--muted` 字，悬停显 `--chip-bg` |
| `.chip` | 筛选、知识点切换、标签开关（6px、12px） | `aria-pressed="true"` 表已启用 |
| `.choice` | 选择题、判读项、待选观点卡（最常用） | 左对齐、自动换行、最小高 40px；`aria-pressed`/`aria-selected` 表选中 |
| `.xj-seg > .seg` | 2–4 个互斥模式切换 | 滑轨配白色浮起滑块；当前项 `aria-pressed="true"` |

**状态规则**：切换类按钮一律同步 `aria-pressed="true"|"false"`（或 `aria-selected`），不写内联样式改背景/边框；禁用写 `disabled`。`<textarea>`/`<select>`/`<input>` 自动继承 `.st-input`（文本域 ≥88px、可纵向拉伸、焦点内嵌蓝色柔光）。

**自定义可选行/卡（非 button）**：悬停底必须等于选中底——中性选中取 `--chip-bg`，强调选中取 `--accent-soft`，不在两级灰之间取第三种「半选中」脏色；按下用 `--chip-active`；`background-color`/`border-color`/`box-shadow` 走 150ms `var(--ease-s)` 过渡并写 `filter:none` 摘掉全局压暗。选中除颜色外还要有描边或字重并行通道。

## 3. 原语与节奏纪律

优先在 `markup` 直接组合内置类，仅学科专属图形区写少量自定义 CSS：

- `.xj-header > h1 + .xj-lead`：页头 + 一句任务引导（不加英文眉标、不堆徽标墙）。
- `.xj-split`：双栏工作台（桌面 1.35fr:1fr，≤680px 单栏，子元素自动 `min-width:0`）。
- `.xj-stack`（16px）/`.xj-stack-sm`（10px）/`.xj-toolbar`（换行水平组）/`.xj-meta`（12px 等宽元信息）。
- `.xj-surface`：白底主区（hairline + `--panel-shadow` + 12px 圆角 + 20px 内边距），承载材料/实验主区/判读面板；`.xj-inset`：`--sunken` 内嵌（8px 圆角），承载摘录/对照/公式。**禁止 surface 内再套 surface**。
- `.xj-prose`（限宽 68ch、行高 1.75，支持 `blockquote`/`<mark>`）；`<hr class="xj-divider">`/`.xj-divider--dashed`。
- `.xj-badge` 配 `--info/--ok/--warn/--danger`（状态）；`.xj-tag--blue/--teal/--green/--amber/--rose/--violet`（分类，低彩度、不作强调）；均亮底深字、6px 圆角、带中文标签。
- `.xj-callout` 配 `--info/--ok/--warn/--danger`：反馈条，1px 同色相边框，**不画粗左竖线**。
- `.xj-table-wrap > table.xj-table`（数字列 `td.is-num` 右对齐等宽）；`.xj-metric > .xj-metric-label + .xj-metric-value`（28px 等宽大读数）。

**间距/圆角/分层**：间距走偶数阶梯，主力 6/8/10/12/16/20/24/32，**组间距 > 组内距**（分区 24–32、分组 16、组内 8–12、控件间 6–8），靠间距分组而非到处画线。圆角嵌套「内层 = 外层 − 4」（面板 12 > 控件 8 > 标签 6）。分层只用 l2（1px hairline + `--panel-shadow`）；确需浮起取 `--shadow-tip/menu/float` 一档，不叠重阴影、不堆毛玻璃。

## 4. 构图、层次与状态

- **一个视觉焦点**：材料或实验主区是重心，其余更安静；眼睛先落材料，手随后找到那枚唯一主动作。并排对照用两块 `.xj-inset`，不用两张抢眼白卡。
- **对齐与密度**：共享左缘、统一沟槽、数字右对齐等宽；长表进 `.xj-table-wrap`；自定义栅格/卡片一律 `min-width:0; overflow-wrap:anywhere`。不挤信息，也不留无意义空白。
- **空态/加载/错误是一等设计**：空态给一句 `--muted` 说明 + 一个动作（自绘线稿用 `--art-line/--art-face/--art-side/--art-sunk`），不留空白面板；加载用 `--sunken`/`--chip-bg` 骨架块，不堆旋转圈；错误就地写在操作位（`--danger-deep` 字 + 字段 `--danger-glow`），不用 toast 替代上下文。
- **切换不重挂**：页签/模式切换是「同一块面板换内容」，保活只 `hidden`（`[hidden]{display:none!important}`），保留滚动位置与已写输入，不重播入场、不重置草稿。

### 范式 A：阅读 / 史料 / 简报判读与证据溯源
```html
<header class="xj-header">
  <h1 id="title">研究简报判读</h1>
  <p class="xj-lead">先精读右侧简报段落，再判断每条推论属于事实、因果还是政策建议。</p>
</header>
<div class="xj-split">
  <section id="material-pane" class="xj-surface xj-stack" aria-label="研究材料">
    <div class="xj-toolbar"><span class="xj-badge xj-badge--info">对照实验简报</span></div>
    <article class="xj-prose"><p>……正文与可高亮句段……</p></article>
  </section>
  <section class="xj-surface xj-stack" aria-label="判读与反馈">
    <div class="xj-stack xj-stack-sm" role="group" aria-label="选择类别">
      <button id="choice-fact" class="choice" type="button" aria-pressed="false">...</button>
      <button id="choice-causal" class="choice" type="button" aria-pressed="false">...</button>
    </div>
    <label>填写依据<textarea id="reason" rows="3" placeholder="引用原文数据或句子说明理由"></textarea></label>
    <div class="xj-toolbar">
      <button id="submit-check" type="button">核对判断</button>
      <button id="reset-work" class="outline" type="button">重新判读</button>
    </div>
    <div id="feedback-box" class="xj-callout" role="status" hidden></div>
  </section>
</div>
```

### 范式 B：实验对比 / 变量推演
左栏 `.xj-surface` 放控制台（`.xj-seg > .seg` 切样本/模式，`<input type="number">`/滑块控变量）配 SVG 坐标系或 `.xj-table`；右栏两块并排 `.xj-inset` 展示「改动前/改动后」的 `.xj-metric`，`.xj-divider--dashed` 分出「观察结论」填写与 `.primary` 核对。变量改动即时反映读数，提交才给判定。

### 范式 C：分类拖拽 / 连线归纳
未放槽 `--sunken` + `1px dashed var(--line-strong)`，悬停/选中槽 `--accent-soft` + `1px solid var(--accent-line)`；卡内单行标题 + 一句短摘；拖拽目标 ≥40px 高并配键盘替代。连线与端口规则读 `component-design-review` 技能的 `references/connections.md`。

## 5. 交互与动效工艺

动效是「状态变化的反馈」，不是装饰。**时长四档 150/240/350/500ms**：微反馈 150（悬停/按压/变色）、展开 240（反馈条/气泡浮现）、布局移动 350（面板位移/让位）、入场 500（页面级渐现，组件内少用）。曲线两条：`var(--ease-s)`=`cubic-bezier(0.3,1,0.35,1)` 全站标准；`var(--ease-b)`=`cubic-bezier(0.34,1.56,0.64,1)` 仅小元素弹出（✓ 弹跳、气泡 scale+fade）。**幅度收敛 ×0.5**：位移 ≤2px、按压 scale 0.95、悬停浮起 ≤1px、弹出 scale ≤1.02；悬停都有颜色/描边并行通道。**禁循环/无限动画与 >900ms 未豁免长动画**。动效只加自定义交互区与表面，正式控件保持底座过渡。

**减少动效**：底座已在 `prefers-reduced-motion: reduce` 下把 CSS 过渡/动画压到 0.01ms；**JS 驱动的运动必须先查 `matchMedia('(prefers-reduced-motion: reduce)').matches`，为真直接落位**并保留状态差异。门禁正是在 reduce 下跑，JS 动画不跳过会干扰实屏。

可取用的模式（类名加在自定义包装/读数/交互区上，不改正式控件）：

```css
/* a) 反馈浮现：包在 .xj-callout 外的包装，240ms 自下 4px 渐现 */
.fx-reveal { animation: fx-rise 240ms var(--ease-s) both; }
@keyframes fx-rise { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
/* b) 数值脉冲：读数容器 min-width 防抖，背景一闪即收 */
.fx-pulse { animation: fx-pulse 350ms var(--ease-s); }
@keyframes fx-pulse { from { background: var(--accent-soft); } to { background: transparent; } }
/* c) 定位高亮：引用目标柔光一闪，滚动留白 */
.fx-locate { animation: fx-locate 500ms var(--ease-s); scroll-margin-top: 16px; }
@keyframes fx-locate { from { box-shadow: 0 0 0 3px var(--accent-line); } to { box-shadow: 0 0 0 3px transparent; } }
/* d) 拖拽：被拖卡浮起压住相邻，槽悬停转强调，让位走 transform */
.is-dragging { box-shadow: var(--shadow-drag); transform: scale(1.02); opacity: .92; }
.slot.is-over { background: var(--accent-soft); border-color: var(--accent-line); }
.slot, .drag-card { transition: background-color 150ms var(--ease-s), border-color 150ms var(--ease-s), transform 150ms var(--ease-s); }
```

```js
// 反馈：提交后浮现，新尝试先清过期反馈
function showFeedback(box, html, kind) {
  box.className = 'xj-callout xj-callout--' + kind + ' fx-reveal';
  box.innerHTML = html; box.hidden = false;
}
function clearFeedback(box) { box.hidden = true; box.classList.remove('fx-reveal'); }
// 数值：等宽 + 固定最小宽防跳动，更新脉冲一次
function setMetric(el, text) {
  el.textContent = text; el.classList.remove('fx-pulse');
  void el.offsetWidth; el.classList.add('fx-pulse');
}
// 定位：滚到目标并高亮
function locate(el) {
  el.scrollIntoView({ block: 'nearest' });
  el.classList.remove('fx-locate'); void el.offsetWidth; el.classList.add('fx-locate');
}
```

- **拖拽手感**：被拖卡跟手浮起（`--shadow-drag` + scale 1.02），相邻卡按落点以 150ms `var(--ease-s)` transform 让位；**松手当帧落位，不补归位动画**；Escape 撤销回原位；指针捕获丢失按松手处理。必须配键盘替代（移动按钮或方向键），结果用一条 `sr-only` 状态行播报。
- **进度**：闸口用分段刻度（段数 = 必填项数，完成一段 `scaleX` 填一段，350ms S），不做百分比/循环光；连续进度用细条 `--progress-fill` 铺 `--progress-bg`。
- **即时响应**：按压当帧给反馈（自定义行 `:active` 转 `--chip-active`）；重计算先 `requestAnimationFrame` 让一帧再揭示结果；异步动作禁用按钮并改文案（「核对中…」）而非只转圈；可先乐观标记再对账。
- **状态编排**：作答前保留挑战；提交后才出反馈；修改即清过期反馈并恢复挑战；复位还原初态并把焦点送回首个控件。延迟判定须可区分「发生移动」与「提交后判定」两个事实。

## 6. 键盘、焦点与可达性

- **选项组 = APG 单选模式**：roving tabindex（当前项 `tabindex=0` 其余 `-1`），方向键移动并选中，Home/End 到头，Space/Enter 激活；组 `role="radiogroup"`+`aria-label`，项 `role="radio"`+`aria-checked`（底座对 `aria-checked` 与 `aria-pressed` 同样式）。
- **焦点可见**：自定义可交互元素 `:focus-visible` 用 `outline:2px solid var(--focus-ring); outline-offset:2px`，**绝不 `outline:none`**；按钮保持底座 3px 焦点环；文本字段保持内嵌 accent 描边 + `--focus-glow`，**不画外置焦点环**（门禁拦截）。
- **焦点管理**：复位/关闭/取消后焦点回触发按钮；提交后焦点移到反馈条（或留在邻近提交键）；定位把焦点送到目标；浮层关闭焦点归还入口。
- **播报与语义**：反馈 `role="status"`+`aria-live="polite"`；错误 `role="alert"` 或 `aria-live="assertive"`；切换 `aria-pressed`；分组 `role="group"`+`aria-label`；禁用原因用邻近 hint 或 `title` 说明，不只灰掉。
- **对比与命中**：正文 ≥4.5:1、大字 ≥3:1；状态 = 亮底深字 + 中文标签，**不只靠颜色**；控件 ≥32×32px、拖拽目标 ≥40px、相邻命中区间 ≥8px。`760/360/320px` 三宽零横向溢出，窄屏阅读顺序材料→动作→反馈。

## 7. 微细节清单（专业质感）

- 数字 `tabular-nums` 右对齐，单位前留 `.35em`，容器 `min-width` 按 `ch` 钉住防跳动。
- 标题 `text-wrap:balance`、正文 `text-wrap:pretty`（渐进增强）；`overflow-wrap:anywhere`；按钮文字不留单字孤行。
- hairline 只 1px；对照用虚线；不画宽于 1px 的彩色左竖线。
- 长材料面板自带 `overflow-y:auto` + 吸顶小标题；定位目标 `scroll-margin-top`；滚动条走底座细滚动条。
- 深色靠「面比底亮 + hairline」立层次，阴影只补强；浅深两主题都要实看。
- 图标用内联 SVG（`stroke:currentColor`、1.5px 线宽），**不用 Emoji**；学科图形取图表 token。

## 8. 绝对避坑（发布门禁 + 审美底线）

1. **禁篡改正式控件**：不覆盖 `button`/`.outline`/`.ghost`/`.chip`/`.choice`/`.seg`/`input`/`textarea`/`select`/`h1–h3` 的 `font-family`/`border-radius`/`background-color`/`color`/`padding`/`height`/`box-shadow`——门禁逐值判失败；要不同气质直接选对应官方 class。
2. **拒 AI 模板味**：禁英文眉标、装饰序号 `01/02`、Emoji 代图标、霓虹渐变字、毛玻璃堆叠、紫色发光阴影、宽于 1px 彩色左竖线。
3. **拒挤压与溢出**：自定义栅格/卡片 `min-width:0; overflow-wrap:anywhere`；长表进 `.xj-table-wrap`；760/360/320 三宽完整可读、零横向溢出。
4. **拒失序动效与状态**：禁循环/无限动画与未豁免 >900ms；禁状态变化引起布局跳动（预留空间或折叠线以下）；禁只靠颜色表状态；禁摘焦点环；禁切换重挂丢草稿；禁 JS 动画无视减少动效。