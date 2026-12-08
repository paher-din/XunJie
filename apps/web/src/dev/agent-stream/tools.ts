import type { JSONType } from 'zod'
import { chunk, type TurnScript } from './engine'
import type { ScriptCase, ScriptGroup } from './scenarios'
import { skillDocument, workspaceCard } from './scenarios'
import { teachingToolLabels } from '../../product/TeachingToolRecords'

/**
 * 工具调用目录：产品词表里的每个工具各一条，另加调用状态与回包形态。
 * 词表直接用 TeachingToolRecords 的那一份，新增工具会自动出现在这一列，不在这里另抄。
 */

const id = (seed: number) => `00000000-4000-8000-8000-${String(seed).padStart(12, '0')}`
const sha = 'a'.repeat(64)

function executionQuery(state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled',
  options: { statusKnowledge?: 'confirmed' | 'unknown'; stopRequested?: boolean } = {}) {
  return {
    requestId: id(901), inputDigest: sha,
    scope: { environmentId: id(902), spaceId: id(903), principalId: id(904), activityId: id(905) },
    executionRef: id(906), state, statusKnowledge: options.statusKnowledge ?? 'confirmed',
    stopRequested: options.stopRequested ?? false, confirmedSeq: 3,
    reason: options.statusKnowledge === 'unknown' ? { code: 'resource-unavailable', detail: '执行端暂时离线' } : null,
    output: state === 'succeeded' ? { contentId: id(907), output: { count: 8 }, artifact: null } : null,
    session: { adapterId: 'counter-lab', adapterVersion: 1, instanceId: 'lab-1', instanceKey: 'counter-lab',
      nodeId: 'node-1', installGeneration: '1', supervisorEpoch: id(908), executorInstanceId: id(909),
      appliedSeq: 4, lastControlId: null,
      observation: { seq: 4, controlId: id(910), state: { count: 8 }, at: '10:02' }, observations: [] },
  }
}

const searchResult = {
  query: '采样边沿',
  scope: { courseMaterials: true, skillAttachments: true },
  matches: [
    { source: { kind: 'course-material', id: 'material-m1', version: '3', label: '第 3 章 寄存器', path: 'materials/ch3.md' },
      locator: { page: 2 }, occurrences: 1, excerpt: '同步复位只在有效时钟边沿被采样。', readMethod: 'native-pdf-text' },
    { source: { kind: 'pdf', id: 'pdf-1', version: '3', label: '采样边沿波形', path: 'materials/wave.pdf' },
      locator: { page: 5 }, occurrences: 2, excerpt: '边沿前把 reset 撤掉，这一拍采到的仍是旧值。', readMethod: 'ocr-pdf-text' },
  ],
  sources: [{ source: { kind: 'course-material', id: 'material-m1', version: '3', label: '第 3 章 寄存器' },
    state: 'searched', pages: { totalPages: 12, searchedPages: 12, completedPages: 12, pendingPages: 0, failedPages: 0 }, searchedChars: 8400 }],
  coverage: { sourceCount: 3, searchedSourceCount: 3, excludedSourceCount: 0, searchedChars: 8400, kinds: ['course-material', 'pdf'] },
  truncated: false,
}

const factsResult = {
  facts: [{ factId: id(920), kind: 'preference', topic: '讲解顺序', statement: '喜欢先看波形，再看代码。',
    source: { eventId: id(921), seq: 3, activityId: id(108), createdAt: '2026-12-06T10:00:00.000Z' },
    contentVersion: 1, scope: { kind: 'global' }, reviewStatus: 'confirmed', supersedes: null, retractedBy: null }],
  activity: { activityId: id(108), goal: '用波形对照讲清采样边沿', courseId: id(109) },
  continuation: { state: 'same-activity', detail: '这条偏好来自当前项目。' },
  unknown: [],
}

const TOOL_ARGS: Record<string, Record<string, JSONType>> = {
  read_work: { objectId: id(101) },
  read_reference: { referenceId: id(102) },
  read_material: { materialId: id(103) },
  read_personal_material: { materialId: id(104) },
  read_result: { recordId: id(105) },
  read_teaching_artifact: { artifactId: id(106) },
  read_pdf: { documentId: id(107), pages: [2, 3] },
  read_pdf_text: { readingId: id(108), page: 4 },
  read_pdf_images: { readingId: id(108), pages: [2] },
  find_pdf: { readingId: id(108), query: '采样边沿' },
  search_materials: { query: '采样边沿' },
  search_workspace_index: { query: '复位时序' },
  read_student_facts: { query: '讲解顺序' },
  discover_tools: { query: '读材料' },
  load_tools: { tools: ['read_material'] },
  read_tool_result: { callId: id(109) },
  course_operation: { operationId: 'counter-lab', input: { reset: 1 } },
  execution_query: { requestId: id(901) },
  execution_stop: { requestId: id(901) },
  discover_skills: { query: '复位时序' },
  list_materials: { limit: 20 },
  create_workspace: { title: '波形分析练习' },
  list_learning_activities: { limit: 20 },
  read_learning_activity: { activityId: id(108) },
  list_courses: {},
  read_course: { courseId: id(109) },
  read_course_task: { mode: 'detail', taskId: id(110) },
  list_design_materials: { limit: 20 },
  read_design_material: { materialId: id(111) },
  schedule: { action: 'create', name: '每周复盘提醒' },
  list_learning_tasks: { offset: 0, limit: 20 },
  search_learning: { query: '未提交', offset: 0, limit: 20 },
  search_workspace_history: { query: '复位', limit: 3 },
  read_learning: { reference: { kind: 'course-material', objectId: id(112), version: '3' }, page: 2 },
  create_personal_project: { title: '波形分析练习' },
  inbox: { limit: 10 },
  generate_teaching_artifact: { activityId: id(108) },
  revise_teaching_artifact: { artifactId: id(106) },
  save_task_design: { draftId: id(113) },
  create_design_proposal: { draftId: id(113) },
  preview_course_release: { draftId: id(113) },
  read_course_release_result: { releaseId: id(114) },
  skill_load: { path: 'SKILL.md' },
  skill_read: { skillId: id(115) },
  student_ask: { prompt: '这一步先做哪个练习？' },
}

const TOOL_DATA: Record<string, Record<string, JSONType>> = {
  read_work: { file: { name: 'counter.v', value: 'module counter(input clk, input reset, output reg [7:0] q);\n  always @(posedge clk) if (reset) q <= 0; else q <= q + 1;\nendmodule' } },
  read_reference: { reference: { sourceName: '第 3 章 寄存器 · 讲义' } },
  read_material: { source: { name: '第 3 章 寄存器' }, text: '同步复位只在有效时钟边沿被采样。如果 reset 在边沿前没有稳定下来，这一拍读到的是旧值。' },
  read_personal_material: { name: '我的复位笔记', content: 'reset 必须在边沿前稳定，边沿后才可以撤。' },
  read_pdf: { reading: { documentName: '第 3 章 寄存器.pdf', pages: [
    { state: 'ready', text: '同步复位只在有效时钟边沿被采样。' }, { state: 'pending', text: '' }] } },
  read_pdf_text: { page: 4, text: '异步复位不受时钟边沿约束，撤复位的那一刻就可能出问题。' },
  find_pdf: { matches: [{ page: 2, excerpt: '同步复位只在有效时钟边沿被采样。' }, { page: 5, excerpt: '边沿前撤掉 reset，这一拍采到的仍是旧值。' }] },
  search_materials: { search: searchResult },
  search_workspace_index: { search: { ...searchResult, query: '复位时序' } },
  read_student_facts: factsResult,
  read_course_task: { status: 'ok', taskTitle: '寄存器与计数器', requirements: { text: '用波形对照说明同步复位与异步复位的采样时机。' } },
  list_design_materials: { materials: [{ title: '第 3 章 寄存器' }, { title: '采样边沿波形' }] },
  read_design_material: { status: 'ok', title: '第 3 章 寄存器', text: '同步复位只在有效时钟边沿被采样。' },
  read_course_release_result: { status: 'published', releaseId: id(114), publishedAt: '2026-12-07T10:00:00.000Z' },
  course_operation: { query: executionQuery('running'), sessionOngoing: true },
  execution_query: { query: executionQuery('running') },
  execution_stop: { query: executionQuery('cancelled', { stopRequested: true }) },
  schedule: { name: '每周复盘提醒' },
  save_task_design: { draftId: id(113), revision: 2 },
  create_design_proposal: { draftId: id(113), revision: 1 },
  list_learning_tasks: { tasks: [{ title: '寄存器与计数器', state: 'open', dueAt: null }], nextOffset: null },
  search_learning: { hits: [{ kind: 'task', title: '寄存器与计数器' }], nextOffset: null },
  search_workspace_history: { matches: [{ quote: '先固定预期，再动代码。', role: 'student' }], indexState: 'ready' },
  read_learning: { name: '第 3 章 寄存器', text: '同步复位只在有效时钟边沿被采样。' },
  inbox: { items: [{ title: '本周复盘已生成' }] },
  skill_load: { path: 'SKILL.md' },
  skill_read: { path: 'SKILL.md' },
}

const TOOL_SUMMARY: Record<string, string> = {
  read_work: '已读取作品「counter.v」',
  read_reference: '已查看讲义引用',
  read_material: '已读取「第 3 章 寄存器」',
  read_personal_material: '已读取「我的复位笔记」',
  read_result: '已读取最近一次实验结果',
  read_teaching_artifact: '已读取当前学习页面',
  read_pdf: '已读取 2 页，其中 1 页还在解析',
  read_pdf_text: '已继续读取第 4 页',
  read_pdf_images: '已取回第 2 页图像',
  find_pdf: '在 PDF 中找到 2 处相关内容',
  search_materials: '找到 2 处与「采样边沿」相关内容',
  search_workspace_index: '检索到 2 处工作区资料',
  read_student_facts: '找到 1 条学习偏好',
  read_tool_result: '已继续读取工具返回',
  course_operation: '实验已提交，正在执行',
  execution_query: '已读取实验状态',
  execution_stop: '已请求停止实验',
  list_materials: '返回 2 份资料',
  create_workspace: '学习项目已创建',
  list_learning_activities: '返回 2 个学习项目',
  read_learning_activity: '已读取项目「寄存器与计数器」',
  list_courses: '返回 2 门课程',
  read_course: '已读取课程内容',
  read_course_task: '已读取已发布任务「寄存器与计数器」',
  list_design_materials: '返回 2 份公开材料',
  read_design_material: '已阅读「第 3 章 寄存器」',
  schedule: '已创建「每周复盘提醒」',
  list_learning_tasks: '找到 1 个开放任务',
  search_learning: '命中 1 条学习记录',
  search_workspace_history: '找到 1 条历史对话',
  read_learning: '已读取第 2 页',
  create_personal_project: '个人项目已创建',
  inbox: '返回 1 条收件箱消息',
  generate_teaching_artifact: '学习页面已生成',
  revise_teaching_artifact: '学习页面已更新',
  save_task_design: '草稿已保存（第 2 版）',
  create_design_proposal: '设计修改建议已提交',
  preview_course_release: '已准备发布预览',
  read_course_release_result: '已读取发布结果',
  skill_load: '已读取 812 字节',
  skill_read: '已读取技能资料',
  discover_skills: '找到 2 项可用技能',
  discover_tools: '找到适合本次任务的工具',
  load_tools: '工具已准备好',
  student_ask: '已向你提问',
}

const SKILL_TOOLS = new Set(['skill_load', 'skill_read'])

const say = (text: string): TurnScript['steps'][number] => ({ kind: 'say', chunks: chunk(text), gapMs: 40 })

function toolCase(name: string): ScriptCase {
  const label = teachingToolLabels[name] ?? name
  const steps: TurnScript['steps'] = [{ kind: 'think', ms: 320, text: `先调用「${label}」。` }]
  if (name === 'student_ask') {
    steps.push({ kind: 'question', prompt: '这一步先做哪个练习？', options: [{ id: 'wave', label: '波形对照' }, { id: 'code', label: '改代码' }] })
  } else {
    steps.push({ kind: 'tool', ms: 640, name, args: TOOL_ARGS[name] ?? {}, summary: TOOL_SUMMARY[name] ?? '调用已完成',
      ...(TOOL_DATA[name] ? { data: TOOL_DATA[name] } : {}),
      ...(SKILL_TOOLS.has(name) ? { skill: skillDocument } : {}) })
    if (name === 'create_workspace' || name === 'create_personal_project') {
      steps.push({ kind: 'workspace', workspace: workspaceCard('波形分析练习', '用三个波形案例练熟采样边沿与复位时机') })
    }
  }
  steps.push(say('工具结果已拿到，继续处理下一步。'), { kind: 'end', outcome: 'settled' })
  return { name: label, note: name, script: { text: `看一下「${label}」这次调用。`, leadMs: 250, steps } }
}

const TOOL_STATE_CASES: ScriptCase[] = [
  { name: '准备中', note: '已派出，还没有回包', script: {
    text: '先读一遍材料。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 600, name: 'read_material', args: TOOL_ARGS.read_material, summary: '已读取「第 3 章 寄存器」',
      data: TOOL_DATA.read_material, pending: true, hold: true },
      say('读到了，接着往下算。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '后台受理', note: 'accepted：实验交给后台，回包只有受理', script: {
    text: '把这段计数器跑一遍。', leadMs: 200,
    steps: [{ kind: 'think', ms: 300, text: '提交实验，等执行端接手。' },
      { kind: 'tool', ms: 500, name: 'course_operation', args: TOOL_ARGS.course_operation, result: 'accepted', summary: '实验已提交，等待执行。' },
      say('实验已经交出去了，跑完我再读结果。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '中断', note: 'interrupted：连接断了，调用没有走完', script: {
    text: '读一下讲义第 3 章。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'read_material', args: TOOL_ARGS.read_material, result: 'interrupted', summary: '连接中断，这次读取没有完成。' },
      say('材料没读完，先讲我记得的部分。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '未开始', note: 'not_started：确认前就取消了', script: {
    text: '把这份设计存成草稿。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'save_task_design', args: TOOL_ARGS.save_task_design, result: 'not_started', summary: '确认前已取消，没有开始保存。' },
      say('这次没有保存，草稿保持原样。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '效果未知', note: 'outcome_unknown：没有收到回执', script: {
    text: '照这个目标建个项目。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'create_personal_project', args: TOOL_ARGS.create_personal_project,
      result: 'outcome_unknown', summary: '没有收到项目创建的回执。' },
      say('项目可能已经建了，先别重复提交。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '没有回包', note: 'closed 但 result 为 null', script: {
    text: '再看看这页。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'read_pdf_text', args: TOOL_ARGS.read_pdf_text, result: 'none', summary: '这一页没有返回内容。' },
      say('这页空了，换一页再看。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '失败', note: 'completed/error：红圈与失败说明', script: {
    text: '读一下这份材料。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'read_material', args: TOOL_ARGS.read_material, failed: true, summary: '读取失败：文件不可用' },
      say('材料读不到，先把已知的部分讲清楚。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '失败后重试', note: '同名工具两次：失败 → 成功', script: {
    text: '再试一次读这份材料。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 400, name: 'read_material', args: TOOL_ARGS.read_material, failed: true, summary: '读取失败：连接超时' },
      { kind: 'tool', ms: 600, name: 'read_material', args: TOOL_ARGS.read_material, summary: '已读取「第 3 章 寄存器」', data: TOOL_DATA.read_material },
      say('第二次读到了，可以接着讲。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '实验进行中', note: 'course_operation：会话还在跑', script: {
    text: '实验跑到哪了？', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'course_operation', args: TOOL_ARGS.course_operation, summary: '实验正在执行',
      data: { query: executionQuery('running'), sessionOngoing: true } },
      say('计数器还在跑，先看已经出来的值。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '已停止实验', note: '执行状态 cancelled：行标「已停止」', script: {
    text: '实验现在是什么状态？', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'execution_query', args: TOOL_ARGS.execution_query, failed: true, summary: '实验已停止',
      data: { query: executionQuery('cancelled', { stopRequested: true }) } },
      say('实验已经停了，波形保留在记录里。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '状态待核实', note: '执行端离线：状态未知', script: {
    text: '实验现在什么状态？', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'execution_query', args: TOOL_ARGS.execution_query, summary: '执行端暂时离线',
      data: { query: executionQuery('running', { statusKnowledge: 'unknown' }) } },
      say('执行端断开了，最后确认的是正在执行。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '未收录的工具名', note: '词表没有的名字：回落原始名与原始返回', script: {
    text: '用你自己的方式读这份讲义。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'read_handout', args: { path: 'handouts/ch3.md' }, summary: '已读取讲义',
      data: { text: '同步复位只在有效时钟边沿被采样。' } },
      say('读到了，讲义里讲的是采样时机。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '长参数', note: '输入展开后的折行与滚动', script: {
    text: '按这一整段描述去检索。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'search_materials', args: { query: '采样边沿 '.repeat(160) }, summary: '找到 2 处相关内容',
      data: { search: searchResult } },
      say('按长描述检索到两处，先看第 3 章。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '长结果', note: '原始返回 6000 字截断', script: {
    text: '把这一章完整读给我。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'read_material', args: TOOL_ARGS.read_material, summary: '已读取整章',
      data: { source: { name: '第 3 章 寄存器' }, text: '同步复位只在有效时钟边沿被采样。'.repeat(400) } },
      say('这一章读完了，先挑采样时机讲。'), { kind: 'end', outcome: 'settled' }] } },
]

const TOOL_RESULT_CASES: ScriptCase[] = [
  { name: '发布任务：没有匹配', note: 'read_course_task status=missing', script: {
    text: '帮我找一下「异步复位」这版任务。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'read_course_task', args: { mode: 'search', query: '异步复位' }, summary: '没有找到匹配的发布任务',
      data: { status: 'missing' } },
      say('本课还没有这版任务，先按现有的讲。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '发布任务：多个候选', note: 'read_course_task status=ambiguous', script: {
    text: '打开「寄存器」那版任务。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'read_course_task', args: { mode: 'search', query: '寄存器' }, summary: '找到 2 版匹配的任务发布',
      data: { status: 'ambiguous', candidates: [{ taskTitle: '寄存器与计数器 · 第 1 版' }, { taskTitle: '寄存器与计数器 · 第 2 版' }], more: false } },
      say('有两版匹配，先确认你要看哪一版。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '公开材料：空列表', note: 'list_design_materials 没有返回材料', script: {
    text: '这门课公开了哪些材料？', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'list_design_materials', args: { limit: 20 }, summary: '这次没有公开材料', data: { materials: [] } },
      say('这门课目前没有公开材料。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '公开材料：无法读取', note: 'read_design_material status=unsupported-format', script: {
    text: '读一下这份公开材料。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'read_design_material', args: { materialId: id(111) }, summary: '这份材料不是文本格式',
      data: { status: 'unsupported-format' } },
      say('这份材料打不开文本，先按目录给你讲。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '检索：没有命中', note: 'search_materials 零命中', script: {
    text: '资料里有讲「异步复位」吗？', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'search_materials', args: { query: '异步复位' }, summary: '未找到相关内容',
      data: { search: { ...searchResult, query: '异步复位', matches: [], coverage: { ...searchResult.coverage, searchedSourceCount: 2 } } } },
      say('两份资料里都没有这四个字，我按概念讲。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '学习偏好：没有记录', note: 'read_student_facts 空结果', script: {
    text: '按我的习惯讲。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'read_student_facts', args: { query: '讲解习惯' }, summary: '没有找到学习偏好',
      data: { facts: [], activity: { activityId: id(108), goal: '用波形对照讲清采样边沿', courseId: id(109) },
        continuation: { state: 'same-activity', detail: '当前项目没有记录偏好。' },
        unknown: ['暂时没有找到与本次学习目标相关的学习偏好。'] } },
      say('还没有记过你的偏好，我先按波形讲。'), { kind: 'end', outcome: 'settled' }] } },
  { name: '技能：没有包体', note: 'skill_load 没带 loaded 文档', script: {
    text: '用课程技能里的方法。', leadMs: 200,
    steps: [{ kind: 'tool', ms: 500, name: 'skill_load', args: { path: 'SKILL.md' }, summary: '技能已用于本次回答' },
      say('这项技能没有可展开的正文，我按它的顺序讲。'), { kind: 'end', outcome: 'settled' }] } },
]

const FAMILIES: { label: string; hint: string; names: string[] }[] = [
  { label: '读取与检索', hint: '读作品、材料、PDF、任务与课程，以及各类检索与列表。', names: [
    'read_work', 'read_reference', 'read_material', 'read_personal_material', 'read_result', 'read_teaching_artifact',
    'read_pdf', 'read_pdf_text', 'read_pdf_images', 'find_pdf', 'search_materials', 'search_workspace_index',
    'search_learning', 'search_workspace_history', 'read_learning', 'list_materials', 'list_learning_tasks',
    'list_learning_activities', 'read_learning_activity', 'list_courses', 'read_course', 'read_course_task',
    'list_design_materials', 'read_design_material', 'read_course_release_result', 'read_student_facts', 'read_tool_result'] },
  { label: '实验与执行', hint: '课程实验的提交、查询与停止。', names: ['course_operation', 'execution_query', 'execution_stop'] },
  { label: '项目与产出', hint: '建项目、存草稿、生成页面、发布预览与定时任务。', names: [
    'create_workspace', 'create_personal_project', 'save_task_design', 'create_design_proposal',
    'generate_teaching_artifact', 'revise_teaching_artifact', 'preview_course_release', 'schedule', 'inbox'] },
  { label: '技能与工具链', hint: '技能与工具的动态发现、装载与续读。', names: [
    'skill_load', 'skill_read', 'discover_skills', 'discover_tools', 'load_tools'] },
  { label: '提问', hint: 'student_ask：工具位换成问题记录，答案送回这一轮。', names: ['student_ask'] },
]

const listed = new Set(FAMILIES.flatMap(family => family.names))
const unlisted = Object.keys(teachingToolLabels).filter(name => !listed.has(name))

export const TOOL_GROUPS: ScriptGroup[] = [
  { label: '调用状态', hint: '同一工具在不同回包形态下的行：进行中、后台受理、中断、失败与执行状态。', cases: TOOL_STATE_CASES },
  { label: '结果分支', hint: '成功回包里也要分情况：没有匹配、多个候选、空列表、读不出来。', cases: TOOL_RESULT_CASES },
  ...FAMILIES.map(family => ({ label: family.label, hint: family.hint, cases: family.names.map(toolCase) })),
  ...(unlisted.length ? [{ label: '其他', hint: '词表里新增、还没归类的工具。', cases: unlisted.map(toolCase) }] : []),
]

export function toolCoverage() {
  return { tools: Object.keys(teachingToolLabels).length, groups: TOOL_GROUPS.length,
    cases: TOOL_GROUPS.reduce((sum, group) => sum + group.cases.length, 0) }
}
