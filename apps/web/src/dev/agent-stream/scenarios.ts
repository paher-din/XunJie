import { chunk, type ScenarioId, type TurnScript } from './engine'

/**
 * 三个 agent 场景的模拟剧本。共用同一套生命周期（等待 → 思考 → 工具 → 流式 → 落定），
 * 各自只保留该场景真实会出现的差异：学生主页的创建提问与项目卡、工作区的教学工具记录、
 * 教师课程的任务读取与设计保存。
 */
const workspaceCard = (title: string, goal: string) => ({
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

export const SCENARIOS: Record<ScenarioId, { label: string; hint: string; scripts: { name: string; script: TurnScript }[] }> = {
  student: {
    label: '学生主页 Agent',
    hint: '知识问答、获准学习信息查询、明确同意后创建个人项目',
    scripts: [
      {
        name: '标准回合：思考 → 工具 → 流式 → 落定',
        script: {
          text: '同步复位和异步复位有什么区别？',
          steps: [
            { kind: 'think', ms: 1400, text: '这是概念题，不需要读材料。先确认学生问的是复位采样时机，不是复位信号本身。' },
            { kind: 'say', chunks: chunk(markdown), gapMs: 55 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
      {
        name: '多工具回合：先读资料再回答',
        script: {
          text: '帮我查一下我这门课还有哪些任务没交。',
          steps: [
            { kind: 'think', ms: 900, text: '要用学习查询工具先定位，再按范围读取。' },
            { kind: 'tool', ms: 700, name: 'list_learning_tasks', args: { status: 'open' }, summary: '找到 1 个开放任务' },
            { kind: 'tool', ms: 900, name: 'search_learning', args: { query: '未提交' }, summary: '命中 1 条学习记录' },
            { kind: 'say', chunks: chunk('你这门课还有 1 个任务没提交：**寄存器与计数器**。\n\n它目前是开放状态，可以在工作区继续做。提交是独立动作，保存和运行都不等于提交。'), gapMs: 50 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
      {
        name: '创建项目：提问 → 同意 → 项目卡',
        script: {
          text: '我想自己做一个关于波形分析的练习项目。',
          steps: [
            { kind: 'think', ms: 1100, text: '学生表达了目标，需要先征求本次明确同意，再创建。' },
            { kind: 'question', prompt: '要按这个目标创建个人学习项目「波形分析练习」吗？', options: [{ id: 'confirm', label: '同意创建' }, { id: 'decline', label: '暂不创建' }] },
            { kind: 'tool', ms: 800, name: 'create_personal_project', args: { title: '波形分析练习' }, summary: '个人项目已创建' },
            { kind: 'workspace', workspace: workspaceCard('波形分析练习', '用三个波形案例练熟采样边沿与复位时机') },
            { kind: 'say', chunks: chunk('项目已经建好，工作区在下面这张卡片里。\n\n我按你的目标拆了三个阶段：从认识波形开始，再到对照采样边沿，最后自己设计一个复位时序。'), gapMs: 50 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
      {
        name: '长回复：流式与滚动跟随',
        script: {
          text: '把刚才那套排查思路完整写一遍，我要存档。',
          steps: [
            { kind: 'think', ms: 800, text: '要完整复述，按段落组织。' },
            { kind: 'say', chunks: chunk(longMarkdown), gapMs: 45 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
      {
        name: '被叫停：停在半截',
        script: {
          text: '给我讲讲时序分析。',
          steps: [
            { kind: 'think', ms: 700, text: '先讲建立时间与保持时间。' },
            { kind: 'say', chunks: chunk(markdown), gapMs: 45 },
            { kind: 'end', outcome: 'stopped', reason: 'user-stopped' },
          ],
        },
      },
      {
        name: '失败：连接中断',
        script: {
          text: '帮我把这份材料读完。',
          steps: [
            { kind: 'think', ms: 900, text: '要读材料，先确认范围。' },
            { kind: 'tool', ms: 1200, name: 'read_document', args: { page: 1 }, summary: '读取失败：连接中断', failed: true },
            { kind: 'say', chunks: chunk('我先读了第一页，'), gapMs: 45 },
            { kind: 'end', outcome: 'failed', reason: 'network' },
          ],
        },
      },
      {
        name: '排队：本轮结束后再发',
        script: {
          text: '先讲讲复位。',
          queued: '再讲讲建立时间。',
          steps: [
            { kind: 'think', ms: 800, text: '先讲复位。' },
            { kind: 'say', chunks: chunk('同步复位只在有效边沿被采样；异步复位不看时钟。**排队的那条**会在本轮结束后按顺序发出。'), gapMs: 50 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
    ],
  },
  workspace: {
    label: '工作区 Agent',
    hint: '围绕当前作业的辅导、教学工具记录、生成产物与引用',
    scripts: [
      {
        name: '标准辅导回合',
        script: {
          text: '我的计数器在 reset 为高时没有归零。',
          steps: [
            { kind: 'think', ms: 1300, text: '学生说的是现象，先确认采样边沿，再判断是不是复位时机的问题。' },
            { kind: 'tool', ms: 900, name: 'read_activity', args: { activityId: 'alu' }, summary: '已读取作业「寄存器与计数器」' },
            { kind: 'say', chunks: chunk('先别改代码。你观察到的现象说明 \`reset\` 在有效边沿之前没有稳定下来。\n\n把你现在的波形和这张表对照一下：\n\n| 信号 | 边沿前 | 边沿后 |\n| --- | --- | --- |\n| reset | 1 | 0 |\n| q | 旧值 | 新值 |\n\n对照完再告诉我，你是在边沿前还是边沿后拉高的。'), gapMs: 50 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
      {
        name: '带引用的回答',
        script: {
          text: '这个要求是老师在哪份材料里说的？',
          steps: [
            { kind: 'think', ms: 900, text: '要给出处，用引用保留来源。' },
            { kind: 'tool', ms: 800, name: 'read_course_material', args: { materialId: 'm1' }, summary: '已读取「第 3 章 寄存器」' },
            { kind: 'say', chunks: chunk('这条要求出自第 3 章「寄存器」那一节，原文说的是：同步复位只在有效时钟边沿被采样。'), gapMs: 50 },
            { kind: 'cite', label: '第 3 章 寄存器', claim: '同步复位只在有效时钟边沿被采样', offset: 6 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
      {
        name: '长回复：流式与滚动跟随',
        script: {
          text: '把这三个阶段的排查步骤都写出来。',
          steps: [
            { kind: 'think', ms: 800, text: '按阶段组织。' },
            { kind: 'say', chunks: chunk(longMarkdown), gapMs: 45 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
      {
        name: '被叫停：停在半截',
        script: {
          text: '直接给我答案。',
          steps: [
            { kind: 'think', ms: 600, text: '学生要答案，但目标是让他自己发现。' },
            { kind: 'say', chunks: chunk(markdown), gapMs: 45 },
            { kind: 'end', outcome: 'stopped', reason: 'user-stopped' },
          ],
        },
      },
    ],
  },
  teacher: {
    label: '教师课程 Agent',
    hint: '课程任务读取、任务设计保存与发布预览',
    scripts: [
      {
        name: '标准回合：读任务再建议',
        script: {
          text: '这个任务学生总是卡在复位时机上，怎么改教学顺序？',
          steps: [
            { kind: 'think', ms: 1200, text: '先读本课已发布任务，确认现有目标与评价方式，再给建议。' },
            { kind: 'tool', ms: 900, name: 'read_course_task', args: { mode: 'list' }, summary: '已读取已发布任务「寄存器与计数器」' },
            { kind: 'say', chunks: chunk(teacherMarkdown), gapMs: 50 },
            { kind: 'cite', label: '寄存器与计数器', claim: '已发布任务的目标与评价方式', offset: 4 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
      {
        name: '保存设计：工具回执与设计链接',
        script: {
          text: '按刚才的顺序把任务草稿改一下。',
          steps: [
            { kind: 'think', ms: 1000, text: '教师明确要求修改，先确认目标字段，再保存。' },
            { kind: 'tool', ms: 1100, name: 'save_task_design', args: { draftId: '00000000-4000-8000-8000-0000000000c1' }, summary: '草稿已保存（第 2 版）' },
            { kind: 'say', chunks: chunk('已经按刚才的顺序改好草稿，改了三处：\n\n- 学习目标补上「能解释同步复位与异步复位的差别」。\n- 评价方式改成看波形截图是否支撑结论。\n- 常见误区里加了「把 reset 当成普通输入」。\n\n草稿还没有发布，你可以在设计窗口里核对后再决定。'), gapMs: 50 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
      {
        name: '长回复：流式与滚动跟随',
        script: {
          text: '把这个任务的教学设计完整写一遍。',
          steps: [
            { kind: 'think', ms: 800, text: '完整复述设计。' },
            { kind: 'say', chunks: chunk(Array.from({ length: 3 }, () => teacherMarkdown).join('\n\n---\n\n')), gapMs: 45 },
            { kind: 'end', outcome: 'settled' },
          ],
        },
      },
      {
        name: '失败：模型不可用',
        script: {
          text: '帮我看看这份材料。',
          steps: [
            { kind: 'think', ms: 800, text: '先读材料。' },
            { kind: 'end', outcome: 'failed', reason: 'teacher-model-unavailable' },
          ],
        },
      },
    ],
  },
}
