import type { JSONType } from 'zod'
import { chunk, type ScenarioId, type TurnScript } from './engine'
import type { AgentConversation } from '@xunjie/contracts/agent-service'

/**
 * 三个 agent 场景的模拟剧本。共用同一套生命周期（等待 → 思考 → 工具 → 流式 → 落定），
 * 各自只保留该场景真实会出现的差异：学生主页的创建提问与项目卡、工作区的教学工具记录、
 * 教师课程的任务读取与设计保存。
 *
 * 目录按「用户在对话页上会看到什么」分类，不按剧本长短分类：
 * 回合进行中（停住看） → 轨迹 → 落定 → 终止 → 提问 → 输入侧 → 会话级 → 本场景专属。
 * 失败不列死剧本，由分族表在预览页里生成，见 SESSION_FAILURE_FAMILIES。
 */
export const workspaceCard = (title: string, goal: string) => ({
  activityId: '00000000-4000-8000-8000-0000000000a1',
  title, goal,
  target: { environmentId: '00000000-4000-8000-8000-0000000000b1', serviceId: '00000000-4000-8000-8000-0000000000b2', version: 1 as const },
})

const markdown = `先把你现在卡住的地方说清楚：**你是在写预期，还是在改代码？** 这两件事混着做，就分不清哪一步出的错。

## 先固定预期

把下面这张表填满，再动代码。

| 输入 | 你期望的输出 | 实际输出 |
| --- | --- | --- |
| 空文本 | 0 | ？ |
| 重复词 | 2 | ？ |

## 再看代码

\`\`\`verilog
always @(posedge clk) begin
  if (reset) count <= 0;
  else count <= count + 1;
end
\`\`\`

同步复位只在有效时钟边沿被采样。如果 \`reset\` 在边沿前没有稳定下来，这一拍读到的是旧值，计数器就会停在半路。

1. 确认 \`reset\` 在边沿前已经稳定。
2. 用空输入跑一次，看计数器是否归零。
3. 再用重复词跑一次，对照第一张表。

三步都对上了，再谈别的。`

const longMarkdown = Array.from({ length: 4 }, (_, i) => `## 第 ${i + 1} 段\n\n${markdown}`).join('\n\n---\n\n')

const teacherMarkdown = `这份任务的目标是让学生自己发现「采样边沿」这件事，而不是直接告诉他们结论。

## 建议的教学顺序

1. **先给现象**：让他们跑一次 \`reset\` 一直为高的仿真，看到计数器停在半路。
2. **再给对照**：把 \`reset\` 挪到边沿后撤掉，让他们自己比较两轮波形。
3. **最后才命名**：在他们已经观察到差异之后，才说「这叫同步复位」。

## 任务草稿里要补的字段

- 学习目标：能解释同步复位与异步复位的差别，并说出各自适用的场景。
- 评价方式：看学生能否用波形截图支撑自己的结论，而不是只看代码是否通过。
- 常见误区：把 \`reset\` 当成普通输入，随手拉高拉低。

依据来自本课已发布的任务与讲义，具体出处见下面的引用。`

type ToolStep = Extract<TurnScript['steps'][number], { kind: 'tool' }>
interface ToolCall { name: string; args: ToolStep['args']; summary: string; data?: JSONType }

/** 一个场景共用的素材与工具词：通用剧本靠它变成这一场景真实会出现的样子。 */
export interface Recipe {
  body: string
  long: string
  read: ToolCall
  list: ToolCall
  citation: string
}

/** 会话级状态：跟场景无关，只影响投影的初始形状。 */
export interface LabSetup {
  history?: number
  scale?: 'short' | 'long'
  readOnly?: boolean
  failLoad?: boolean
}

export interface ScriptCase { name: string; note: string; setup?: LabSetup; script?: TurnScript
  /** 图片附件：ready 走本机预览仓（缩略图），missing 是同一形状但仓里没有（退化成名字）。 */
  images?: 'ready' | 'missing' }
export interface ScriptGroup { label: string; hint: string; cases: ScriptCase[] }

export const skillDocument = {
  skillId: '00000000-4000-8000-8000-0000000000d1', source: '循阶 · 课程技能包', path: 'SKILL.md' as const, version: 3,
  packageVersion: '1.4.0', packageDigest: 'a'.repeat(64), encoding: 'utf8' as const, mediaType: 'text/markdown',
  byteLength: 812, totalByteLength: 812, complete: true, digest: 'b'.repeat(64), originalDigest: 'b'.repeat(64), offset: 0,
  content: '---\nname: reset-timing\ndescription: 用波形对照讲清同步复位与异步复位的采样时机\n---\n\n# reset-timing\n\n先让学生看到现象，再谈命名。',
}

const scheduledSource: NonNullable<AgentConversation['inputs'][number]['source']> = {
  taskId: '00000000-4000-8000-8000-0000000000e1', name: '每周复盘提醒', runId: '00000000-4000-8000-8000-0000000000e2',
}

type Step = TurnScript['steps'][number]
const say = (text: string, gapMs = 50): Step => ({ kind: 'say', chunks: chunk(text), gapMs })
/** 工具之后的下一段模型发言：新 step、新 assistant 消息，和真实 loop 一致。 */
const round = (text: string, gapMs = 40): Step => ({ kind: 'round', chunks: chunk(text), gapMs })

/** 通用剧本：三个场景都跑同一套结构，工具与素材按 Recipe 换成这一场景的说法。 */
function commonGroups(recipe: Recipe): ScriptGroup[] {
  return [
    {
      label: '回合进行中',
      hint: '这一轮已经发出、还没结束。每条都停在半路，点「继续」往下走，看清中间态再放行。',
      cases: [
        { name: '等待首个输出', note: '还没有任何输出，只有一个等待尾', script: {
          text: '这个模块该怎么拆？', holdLead: true,
          steps: [{ kind: 'think', ms: 1200, text: '先确认问题的边界。' }, say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '思考中', note: '思考行计时中，正文还没开始', script: {
          text: '这个模块该怎么拆？',
          steps: [{ kind: 'think', ms: 2800, text: '先确认问题的边界，再决定要不要读材料。', hold: true },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '工具进行中', note: '一条工具转圈，还没回结果', script: {
          text: '帮我看一下我这门课的材料。', leadMs: 400,
          steps: [{ kind: 'think', ms: 500, text: '要用读材料的工具先定位。' },
            { kind: 'tool', ms: 1400, ...recipe.read, hold: true },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '多工具进行中', note: '第一条已完成，第二条还在转', script: {
          text: '帮我查一下还有哪些任务没交。', leadMs: 400,
          steps: [{ kind: 'think', ms: 400, text: '先列任务，再按范围读取。' },
            { kind: 'tool', ms: 500, ...recipe.list },
            { kind: 'tool', ms: 1400, ...recipe.read, hold: true },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '技能读取进行中', note: '读 SKILL.md 那一行还在进行', script: {
          text: '按课程技能里的方法带我过一遍。', leadMs: 400,
          steps: [{ kind: 'think', ms: 400, text: '先读课程技能，再按它给的顺序讲。' },
            { kind: 'tool', ms: 1400, name: 'skill_load', args: { path: 'SKILL.md' }, summary: '已读取 812 字节', skill: skillDocument, hold: true },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '正文流式中', note: '半截正文 + 流式光标，滚动跟随', script: {
          text: '把刚才那套排查思路完整写一遍。', leadMs: 300,
          steps: [{ kind: 'think', ms: 400, text: '按段落组织，先给结论。' },
            { kind: 'say', chunks: chunk(recipe.long), gapMs: 45, holdAt: 24 },
            { kind: 'end', outcome: 'settled' }] } },
      ],
    },
    {
      label: '轨迹',
      hint: '落定后的一轮：执行记录收起成一行，点开才看细节。',
      cases: [
        { name: '单工具：收起成一行', note: '落定即折叠，只留「已执行 Ns」', script: {
          text: '帮我看一下我这门课的材料。', leadMs: 400,
          steps: [{ kind: 'think', ms: 500, text: '要读材料。' },
            { kind: 'tool', ms: 700, ...recipe.read },
            say('我读了你这门课的材料。\n\n' + recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '多工具：折叠计数', note: '三条记录折成一行，点开是明细', script: {
          text: '帮我查一下还有哪些任务没交。', leadMs: 400,
          steps: [{ kind: 'think', ms: 400, text: '先列任务，再按范围读取。' },
            { kind: 'tool', ms: 500, ...recipe.list },
            { kind: 'tool', ms: 600, ...recipe.read },
            { kind: 'tool', ms: 500, ...recipe.list, summary: '已确认剩余 1 个开放任务' },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '工具失败：红圈', note: '失败圈与成功圈同尺寸，只换色与图标', script: {
          text: '帮我读一下这份材料。', leadMs: 400,
          steps: [{ kind: 'think', ms: 400, text: '先读材料，读不到就按已知内容回答。' },
            { kind: 'tool', ms: 700, ...recipe.read, summary: '读取失败：文件不可用', failed: true },
            say('这份材料我没读到，先把已知的部分讲清楚。\n\n' + recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '技能读取：单独一行', note: 'SKILL.md 有自己的行与展开', script: {
          text: '按课程技能里的方法带我过一遍。', leadMs: 400,
          steps: [{ kind: 'think', ms: 400, text: '先读课程技能。' },
            { kind: 'tool', ms: 600, name: 'skill_load', args: { path: 'SKILL.md' }, summary: '已读取 812 字节', skill: skillDocument },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '长轨迹：五条工具', note: '折叠行的高度与计数；展开后长列表', script: {
          text: '把这门课的材料都过一遍。', leadMs: 300,
          steps: [{ kind: 'think', ms: 300, text: '按章节逐份读。' },
            { kind: 'tool', ms: 400, ...recipe.list },
            { kind: 'tool', ms: 400, ...recipe.read },
            { kind: 'tool', ms: 400, ...recipe.read, summary: '已读取第 2 节' },
            { kind: 'tool', ms: 400, ...recipe.list, summary: '已确认 3 个任务' },
            { kind: 'tool', ms: 400, ...recipe.read, summary: '已读取补充材料' },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
      ],
    },
    {
      label: '落定',
      hint: '这一轮已经结束：正文、操作条、引用、多轮间距。',
      cases: [
        { name: '标准回合', note: '正文 + 操作条 + 时间戳', script: {
          text: '同步复位和异步复位有什么区别？',
          steps: [{ kind: 'think', ms: 900, text: '这是概念题，不需要读材料。' }, say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '长正文', note: '几十行正文：流式平滑与滚动跟随', script: {
          text: '把刚才那套排查思路完整写一遍，我要存档。',
          steps: [{ kind: 'think', ms: 400, text: '要完整复述，按段落组织。' }, say(recipe.long, 45), { kind: 'end', outcome: 'settled' }] } },
        { name: '带引用', note: '行内引用 + 文末依据列表', script: {
          text: '这个结论是从哪份材料来的？',
          steps: [{ kind: 'think', ms: 400, text: '要给出处，先把材料读完。' },
            { kind: 'tool', ms: 500, ...recipe.read },
            { kind: 'cite', label: recipe.citation, claim: '同步复位只在有效时钟边沿被采样', offset: 6 },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '两轮连续', note: '折叠、轮间距、悬停编辑上一条', script: {
          text: '再补一个例子。',
          steps: [{ kind: 'think', ms: 500, text: '补一个最短的例子。' }, say('最短的例子：把 `reset` 拉高一个时钟周期，再撤掉。\n\n看到计数器归零，就说明这一拍采到了复位。'), { kind: 'end', outcome: 'settled' }] } },
        { name: '一句话回答', note: '极短正文：操作条与气泡的贴合', script: {
          text: '结论是什么？',
          steps: [{ kind: 'think', ms: 400, text: '一句话说完。' }, say('先固定预期，再动代码。'), { kind: 'end', outcome: 'settled' }] } },
      ],
    },
    {
      label: '终止',
      hint: '没有正常写完：叫停的三种落点。失败剧本在下面单独一栏，按分族表生成。',
      cases: [
        { name: '叫停：半截正文', note: '正文停在一句话中间，保留已写部分', script: {
          text: '给我讲讲时序分析。',
          steps: [{ kind: 'think', ms: 400, text: '先讲建立时间与保持时间。' },
            { kind: 'say', chunks: chunk(recipe.body.slice(0, 260)), gapMs: 30 },
            { kind: 'end', outcome: 'stopped' }] } },
        { name: '叫停：空正文', note: '已经开了一条助手消息但没写出字', script: {
          text: '给我讲讲时序分析。',
          steps: [{ kind: 'think', ms: 600, text: '先讲建立时间。' }, { kind: 'say', chunks: [], gapMs: 0 }, { kind: 'end', outcome: 'stopped' }] } },
        { name: '叫停：还在等待', note: '一个字都没出就叫停，只有这一轮的空壳', script: {
          text: '给我讲讲时序分析。', leadMs: 300,
          steps: [{ kind: 'end', outcome: 'stopped' }] } },
      ],
    },
    {
      label: '提问',
      hint: 'Agent 向用户提问：选项、只给选项、纯文本、可跳过、载荷损坏。作答后这一轮继续，记录留在轨迹里。',
      cases: [
        { name: '选项 + 可补充', note: '默认落在选项上，也能自己写一句', script: {
          text: '帮我安排下一步。',
          steps: [{ kind: 'think', ms: 500, text: '先确认学生想先做哪一步。' },
            { kind: 'question', prompt: '接下来先做哪一步？', options: [{ id: 'a', label: '先把预期写死' }, { id: 'b', label: '先跑一次空输入' }] },
            { kind: 'tool', ms: 600, ...recipe.read, summary: '已记录你的选择' },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '只给选项', note: '关掉「用自己的话回答」，只能选', script: {
          text: '下一步走哪个？',
          steps: [{ kind: 'think', ms: 400, text: '两个方向互斥，问一次就够。' },
            { kind: 'question', prompt: '这一步先做哪个练习？', options: [{ id: 'wave', label: '波形对照' }, { id: 'code', label: '改代码' }], allowText: false },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '纯文本提问', note: '没有选项，只能打字', script: {
          text: '我想先说说我的想法。',
          steps: [{ kind: 'think', ms: 400, text: '让学生自己描述卡点。' },
            { kind: 'question', prompt: '你现在卡在哪一步？用一句话说说。', options: [] },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '可跳过提问', note: '多一个「跳过这次提问」', script: {
          text: '继续下一步。',
          steps: [{ kind: 'think', ms: 400, text: '这一步可以先问，也可以直接给。' },
            { kind: 'question', prompt: '要不要把这一步拆成两个小练习？', options: [{ id: 'yes', label: '拆开' }, { id: 'no', label: '不拆' }], skippable: true },
            say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '提问数据损坏', note: '载荷解析失败只显示兜底文案，这一条无法作答', script: {
          text: '继续。',
          steps: [{ kind: 'think', ms: 400, text: '这一步的提问载荷本身坏了。' },
            { kind: 'question', prompt: '这一条读不出来', options: [], malformed: true },
            { kind: 'end', outcome: 'settled' }] } },
      ],
    },
    {
      label: '输入侧',
      hint: '发出去的那一侧：排队、附件、定时任务来源。',
      cases: [
        { name: '排队一条', note: '本轮进行中又发了一条，输入坞上方显示队列', script: {
          text: '先讲复位。', queued: '再讲讲计数器怎么写。',
          steps: [{ kind: 'think', ms: 1200, text: '先讲复位，再处理排队的那条。', hold: true }, say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '附件消息', note: '发出的消息带两份附件', script: {
          text: '看一下这两份材料。', attachments: ['第 3 章 寄存器.pdf', '采样边沿波形.png'],
          steps: [{ kind: 'think', ms: 400, text: '先读附件里的第 3 章。' }, { kind: 'tool', ms: 500, ...recipe.read }, say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '图片附件：两张', note: '缩略图走本机预览仓，横竖各一张看裁切', images: 'ready', script: {
          text: '看一下这两张图。',
          steps: [{ kind: 'think', ms: 500, text: '先看手写推导，再对波形截图。' }, { kind: 'tool', ms: 500, ...recipe.read }, say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '图片附件：读不到预览', note: '同一形状但预览仓没有，只剩名字', images: 'missing', script: {
          text: '看一下这两张图。',
          steps: [{ kind: 'think', ms: 400, text: '图片还没读回来。' }, say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '定时任务发来的', note: '消息上方有一条任务来源，可点开', script: {
          text: '照着上次的复盘，把这周的进展理一遍。', source: scheduledSource,
          steps: [{ kind: 'think', ms: 500, text: '按上次的结构整理本周进展。' }, say(recipe.body), { kind: 'end', outcome: 'settled' }] } },
      ],
    },
    {
      label: '会话级',
      hint: '跟场景无关，整段对话的处境：空、长、读不到、只读。',
      cases: [
        { name: '空会话', note: '一条消息都没有时的首屏', setup: { history: 0 } },
        { name: '长历史 60 回合', note: '含「载入更早的消息」，滚到顶出现', setup: { history: 60 } },
        { name: '长历史 + 长正文', note: '60 回合 × 多段正文，滚动性能', setup: { history: 60, scale: 'long' } },
        { name: '读取失败', note: '会话拉不下来时的错误条', setup: { history: 6, failLoad: true } },
        { name: '只读', note: '归档会话：能看不能发', setup: { history: 6, readOnly: true } },
      ],
    },
  ]
}

/** 失败剧本：族 × 有没有正文。失败码从产品分族表来，这里不另抄一份。 */
export function failureScript(reason: string, withBody: boolean): TurnScript {
  return {
    text: '帮我看看这份材料。',
    steps: [
      { kind: 'think', ms: 600, text: '先读材料。' },
      ...(withBody ? [say('我先读了第一页，')] : []),
      { kind: 'end', outcome: 'failed', reason },
    ],
  }
}

const studentRecipe: Recipe = {
  body: markdown, long: longMarkdown, citation: '第 3 章 寄存器 · 讲义',
  read: { name: 'read_learning', args: { reference: { kind: 'course-material', objectId: '00000000-4000-8000-8000-0000000000f1', version: '3' }, page: 2 },
    summary: '已读取第 2 页' },
  list: { name: 'list_learning_tasks', args: { limit: 20 }, summary: '找到 1 个开放任务' },
}

const workspaceRecipe: Recipe = {
  body: markdown, long: longMarkdown, citation: '寄存器与计数器 · 作业讲评',
  read: { name: 'read_material', args: { materialId: '00000000-4000-8000-8000-0000000000f2' }, summary: '已读取「第 3 章 寄存器」',
    data: { source: { name: '第 3 章 寄存器' }, text: '同步复位只在有效时钟边沿被采样。' } },
  list: { name: 'read_learning_activity', args: { activityId: '00000000-4000-8000-8000-0000000000f3' }, summary: '已读取作业「寄存器与计数器」' },
}

const teacherRecipe: Recipe = {
  body: teacherMarkdown, long: Array.from({ length: 3 }, (_, i) => `## 第 ${i + 1} 版\n\n${teacherMarkdown}`).join('\n\n---\n\n'),
  citation: '已发布任务「寄存器与计数器」',
  read: { name: 'read_course_task', args: { mode: 'detail', taskId: '00000000-4000-8000-8000-0000000000f4' }, summary: '已读取已发布任务「寄存器与计数器」',
    data: { status: 'ok', taskTitle: '寄存器与计数器', requirements: { text: '用波形对照说明同步复位与异步复位的采样时机。' } } },
  list: { name: 'read_course_task', args: { mode: 'list', limit: 3 }, summary: '已读取 2 个已发布任务',
    data: { status: 'ok', tasks: [{ title: '寄存器与计数器' }, { title: '采样边沿' }] } },
}

export interface ScenarioDefinition { label: string; hint: string; recipe: Recipe; groups: ScriptGroup[] }

/** 长回合里的逐段发言：每段后面都跟一次工具调用，因此每段都单独落一条 assistant 消息。 */
const commentary = [
  '我先读取组件设计技能说明，并盘点本机组件库。',
  '组件库盘点结果：没有可派生的现成组件，需要新建。需求已经足够明确，我先给出短方案供你确认。',
  '方案收到。我先把设计审查方法里的跨课程字段格式核对一下，再写详细设计。',
  '设计方法参考文件读取失败，存储里没有这份文件，我按技能主文档和审查规范继续。',
  '验收规则要求撤回与重置情景先显式观察原态，我补齐这两段原始断言后重新提交。',
  '提交前的字段校验还有两处类型不匹配，我改成跨课程语义引用要求的形状再保存。',
  '草稿已经落盘，但预览渲染还没跑过，我先渲染一遍确认没有缺字段。',
  '预览通过。最后再对一次发布任务的字段顺序，然后给出完整说明。',
]

export const SCENARIOS: Record<ScenarioId, ScenarioDefinition> = {
  student: {
    label: '学生主页 Agent',
    hint: '知识问答、获准学习信息查询、明确同意后创建个人项目',
    recipe: studentRecipe,
    groups: [...commonGroups(studentRecipe), {
      label: '本场景专属',
      hint: '学生主页才有的产出与动作。',
      cases: [
        { name: '创建项目：提问 → 项目卡', note: '提问挂起这一轮，作答后落项目卡', script: {
          text: '我想自己做一个关于波形分析的练习项目。',
          steps: [{ kind: 'think', ms: 800, text: '学生表达了目标，需要先征求本次明确同意，再创建。' },
            { kind: 'question', prompt: '要按这个目标创建个人学习项目「波形分析练习」吗？', options: [{ id: 'confirm', label: '同意创建' }, { id: 'decline', label: '暂不创建' }] },
            { kind: 'tool', ms: 800, name: 'create_personal_project', args: { title: '波形分析练习' }, summary: '个人项目已创建' },
            { kind: 'workspace', workspace: workspaceCard('波形分析练习', '用三个波形案例练熟采样边沿与复位时机') },
            { kind: 'say', chunks: chunk('项目已经建好，工作区在下面这张卡片里。\n\n我按你的目标拆了三个阶段：从认识波形开始，再到对照采样边沿，最后自己设计一个复位时序。'), gapMs: 50 },
            { kind: 'end', outcome: 'settled' }] } },
        { name: '查任务：列表 → 检索', note: '两条工具，中文工具名', script: {
          text: '我这门课还有哪些没交？',
          steps: [{ kind: 'think', ms: 600, text: '先列任务，再检索学习记录。' },
            { kind: 'tool', ms: 800, ...studentRecipe.list },
            { kind: 'tool', ms: 900, name: 'search_learning', args: { query: '未提交' }, summary: '命中 1 条学习记录' },
            { kind: 'say', chunks: chunk('你这门课还有 1 个任务没提交：**寄存器与计数器**。\n\n它目前是开放状态，可以在工作区继续做。提交是独立动作，保存和运行都不等于提交。'), gapMs: 50 },
            { kind: 'end', outcome: 'settled' }] } },
      ],
    }, {
      label: '过程发言',
      hint: '工具之前的一句是执行记录里的旁白：纯文本，没有复制与时间，消息流只留最后一段正文。',
      cases: [
        { name: '工具前说明', note: '旁白排在工具之前，正文只有最后一段', script: {
          text: '先看看我还有什么没交，再给我结论。',
          steps: [{ kind: 'think', ms: 500, text: '先列任务，再回答。' },
            say('我先看一下任务列表。'),
            { kind: 'tool', ms: 700, ...studentRecipe.list },
            round('任务列表读完了。你现在只有一项开放任务，没有逾期项；具体处理方式我在下面说明。'),
            { kind: 'end', outcome: 'settled' }] } },
      ],
    }],
  },
  workspace: {
    label: '工作区 Agent',
    hint: '围绕一份作业讲解、引用作业与材料；教学工具记录带结果细节',
    recipe: workspaceRecipe,
    groups: [...commonGroups(workspaceRecipe), {
      label: '本场景专属',
      hint: '工作区的教学工具记录与引用。',
      cases: [
        { name: '辅导回合：读作业再讲', note: '工具记录里带作业名与结果', script: {
          text: '这题我卡在复位上了。',
          steps: [{ kind: 'think', ms: 700, text: '先读作业与材料，再讲。' },
            { kind: 'tool', ms: 900, ...workspaceRecipe.list },
            { kind: 'tool', ms: 900, ...workspaceRecipe.read },
            say(workspaceRecipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '引用作业讲评', note: '行内引用与文末列表同时出现', script: {
          text: '讲评里是怎么说这一点的？',
          steps: [{ kind: 'think', ms: 600, text: '先找到讲评里的原话。' },
            { kind: 'tool', ms: 800, ...workspaceRecipe.read },
            { kind: 'cite', label: '寄存器与计数器 · 作业讲评', claim: '复位在边沿前稳定，这一拍才采得到', offset: 0 },
            { kind: 'cite', label: '第 3 章 寄存器 · 讲义', claim: '同步复位只在有效时钟边沿被采样', offset: 40 },
            say('讲评里说的和你讲义里的是一件事：采样时机。\n\n' + workspaceRecipe.body), { kind: 'end', outcome: 'settled' }] } },
      ],
    }, {
      label: '过程发言',
      hint: '读作业前的一句话属于执行过程：排进轨迹、落在工具之前，正文仍只有最后一段。',
      cases: [
        { name: '读作业前说明', note: '旁白不占消息气泡，也不带复制与时间', script: {
          text: '先看我的作业，再讲复位。',
          steps: [{ kind: 'think', ms: 500, text: '先读作业，再解释。' },
            say('我先把这份作业和材料读出来。'),
            { kind: 'tool', ms: 800, ...workspaceRecipe.read },
            round(workspaceRecipe.body),
            { kind: 'end', outcome: 'settled' }] } },
      ],
    }],
  },
  teacher: {
    label: '教师课程 Agent',
    hint: '读取已发布任务、保存任务设计；不做渐进式历史，回复工具回执单独渲染',
    recipe: teacherRecipe,
    groups: [...commonGroups(teacherRecipe), {
      label: '过程发言',
      hint: '模型在工具之前说的话属于执行过程：它们插在对应工具调用之前，是纯文本，没有复制与时间；消息流里只剩最后一段正文。',
      cases: [
        { name: '工具之间：五段发言', note: '五段发言都在执行记录里，各自排在它引出的工具之前，最后才是正文', script: {
          text: '按设计规范把这个组件补齐，先盘点现有组件再给方案。',
          steps: [{ kind: 'think', ms: 600, text: '先读组件设计技能，再盘点组件库。' },
            say('我先读取组件设计技能说明，并盘点本机组件库。'),
            { kind: 'tool', ms: 700, name: 'skill_load', args: { path: 'SKILL.md' }, summary: '已读取 812 字节', skill: skillDocument },
            round('组件库盘点结果：没有匹配或可派生的现成组件，需要新建。需求已经足够明确，我先给出短方案供你确认，同时读取设计审查规范。'),
            { kind: 'tool', ms: 700, ...teacherRecipe.read },
            round('方案收到。我先把设计审查方法里的跨课程字段格式核对一下，再写详细设计。'),
            { kind: 'tool', ms: 600, ...teacherRecipe.list },
            round('设计方法参考文件读取失败，存储里没有这份文件，我按技能主文档和审查规范继续。'),
            { kind: 'tool', ms: 700, ...teacherRecipe.read, summary: '读取失败：文件不可用', failed: true },
            round('验收规则要求撤回与重置情景先显式观察原态，我补齐这两段原始断言后重新提交。'),
            { kind: 'tool', ms: 800, name: 'save_task_design', args: { draftId: '00000000-4000-8000-8000-0000000000c1' }, summary: '草稿已保存（第 2 版）' },
            round(teacherMarkdown),
            { kind: 'end', outcome: 'settled' }] } },
        { name: '长回合：八段发言', note: '八段发言全部进执行记录，消息流里只有最后一条完整正文', script: {
          text: '把这份设计从字段核对跑到预览，再给我完整说明。',
          steps: [{ kind: 'think', ms: 500, text: '逐份核对材料，最后再写说明。' },
            ...['逐份核对材料，先从第一份发布任务开始。', ...commentary.slice(1)].flatMap((line, index) => [
              index === 0 ? say(line, 30) : round(line, 30),
              { kind: 'tool', ms: 240, ...teacherRecipe.read, summary: `已核对第 ${index + 1} 项` } as Step,
            ]),
            round(teacherMarkdown, 45),
            { kind: 'end', outcome: 'settled' }] } },
      ],
    }, {
      label: '本场景专属',
      hint: '教师课程的回执与草稿链接。',
      cases: [
        { name: '保存设计：回执 + 打开草稿', note: '回复下方出现工具回执按钮', script: {
          text: '把这份设计存成草稿。',
          steps: [{ kind: 'think', ms: 700, text: '先读任务，再保存设计。' },
            { kind: 'tool', ms: 900, ...teacherRecipe.read },
            { kind: 'tool', ms: 1100, name: 'save_task_design', args: { draftId: '00000000-4000-8000-8000-0000000000c1' }, summary: '草稿已保存（第 2 版）' },
            say(teacherRecipe.body), { kind: 'end', outcome: 'settled' }] } },
        { name: '模型未就绪', note: '教师课程的模型没接上', script: {
          text: '帮我看看这份材料。',
          steps: [{ kind: 'think', ms: 500, text: '先读材料。' }, { kind: 'end', outcome: 'failed', reason: 'teacher-model-unavailable' }] } },
      ],
    }],
  },
}

/** 预览页顶部的覆盖统计。 */
export function coverage() {
  const groups = Object.values(SCENARIOS).flatMap(item => item.groups)
  const cases = groups.flatMap(group => group.cases)
  return { scenarios: Object.keys(SCENARIOS).length, groups: groups.length, cases: cases.length,
    scripts: cases.filter(item => item.script).length }
}
