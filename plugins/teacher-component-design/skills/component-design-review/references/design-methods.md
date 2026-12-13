# 设计方法与验收依据

供编写和审查课程组件时按问题选用。循阶负责工具调用、主题、沙箱和离线成品生成。下列项目为设计方法和测试模式的一手来源。

| 遇到的问题 | 可借鉴的具体做法 | 在循阶的落点 |
| --- | --- | --- |
| 怎样把教师说的想法变成可以制作的约定 | Claude Code 的 create-plugin 先发现需求、确认组成，再按组成细问行为；DeepSeek Harness 的创造模式在实现时查宿主能力、安装并运行检查。 | 教师确认学习目标、活动和反馈。Agent 把它落实为材料、宽窄布局和浏览器情景，再用同一份情景实测生成的作品。已确认的方案从细化继续。[Claude Code 插件创建流程](https://github.com/anthropics/claude-code/blob/main/plugins/plugin-dev/commands/create-plugin.md) · [DeepSeek Harness](https://www.deepseek.com/zh/harness/) |
| “做个组件”缺少课堂目标 | PhET 从学习目标和学生困难入手，通过原型和学生访谈反复修改。Google Stitch 的 enhance-prompt 细化模糊需求，design-md 提取设计系统。 | 先写学习目标、学生动作和对照样例，再选活动类型。视觉按 course-component-design 的 references/visual-craft.md 执行。工程用例能验行为，学习效果需要课堂观察。[PhET](https://phet.colorado.edu/en/research) · [Stitch Skills](https://github.com/google-labs-code/stitch-skills) |
| 一个大提示词难以持续审查 | Anthropic 的设计插件按任务安排设计评审、设计系统、无障碍与开发交付；交付包含状态、尺寸和边界。 | 一个教师入口，分开教学设计和成品审查。只有制作时读完两者。遇到端口布局问题可查[连线与端口](connections.md)。[Anthropic Design](https://github.com/anthropics/knowledge-work-plugins/tree/main/design) |
| 遇到未预置的活动 | DeepSeek Harness 支持按需求创作；Design Studio 让作者编写成品、在真实尺寸下检查并修订。 | Agent 编写材料、布局、状态和事件，用通用制作入口运行这一版页面。主题与浏览器隔离由宿主提供。[DeepSeek Harness](https://www.deepseek.com/zh/harness/) · [Design Studio](https://github.com/OrderG-X/dsh-design-studio/blob/main/skills/ui-design/SKILL.md) |
| 标签、灯和实际数据线对不上 | DigitalJS 的连接明确源、目的、端口名和相同位宽。React Flow 为同一节点的多个连接点指定 ID 和方位。 | 制作时验证方向、类型、位宽、位序、单位与样本时刻。显示层各行共享列轨道，切换解释保持位值。只有画连接图时才需要图布局引擎。[DigitalJS](https://github.com/tilk/digitaljs#input-format) · [React Flow](https://reactflow.dev/learn/customization/handles) |
| 截图看似合格，实际不能操作 | Storybook 把交互写成可重复执行的故事；WAI-ARIA APG 明确单选组的键盘行为。 | 用已有 Chrome / Playwright 执行成品。工程验收选择 320px 和桌面两种宽度，位列中心偏差至多 1 CSS px，正文对比度 4.5:1，控件至少 32px。32px 和列容差为循阶的产品约束。[Storybook](https://storybook.js.org/docs/writing-tests/interaction-testing) · [APG 单选](https://www.w3.org/WAI/ARIA/apg/patterns/radio/) · [WCAG 文本对比度](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) |
| 图形、图表或动画画不准、被裁切 | 可视化手册按技术分派绘图方式：统一等比映射、锚点派生标注、rAF 累加演示时间与有界采样、备用内容默认可见。 | 沙箱禁外部资源，常规图表手写 SVG，图表库只走锁定摘要的 dependencies；映射、标注、生命周期与容错见 `course-component-design` 的 `references/graphics-and-data.md`。 |

先描述学生有什么材料、能采取什么动作、会得到什么反馈。例如图像测量要标定坐标和单位，论证标注要保留引文位置与版本。为当前作品编写合适的页面行为和正反验收情景。

## 从确认方案到可试玩成品

1. 对照教师原话，把活动、反馈时机、可见证据各自指到具体的情景。复合要求逐项推演，教师希望学生自评时就验示例、自查及修改路径。Storybook 用 play 在渲染后的实例上操作和断言，这种写法可以直接用于循阶的 checks。[Storybook 交互测试](https://storybook.js.org/docs/writing-tests/interaction-testing)
2. 用实际的摘要、图、轨道或数据表形成构图。先确定眼睛应当落在哪里、下一步手要做什么，再用宿主字阶、对齐与间距组织材料。把视觉选择记录到 presentation.direction；材料和入口用稳定 ID 同时交给制作与审查。[Anthropic Frontend Design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md)
3. 写代码前检查情景里的前置条件。控件处于禁用状态时，直接断言该状态；先产生能启用它的事件再尝试点击。修改旧作先查已有元素名，保留仍然适用的验收。浏览器失败后局部修稿，沿用固定情景复测。[Playwright 操作条件](https://playwright.dev/docs/actionability)
4. 实际渲染初态、反馈与窄屏，检查材料的阅读顺序、主次与内容变化后的拥挤。浏览器可量测操作与几何，教师可在同一预览判断视觉与教学是否合适；课堂成效需学生使用证据。[Storybook 视觉测试](https://storybook.js.org/docs/writing-tests/visual-testing) · [GOV.UK 组件收录标准](https://design-system.service.gov.uk/community/contribution-criteria/)
