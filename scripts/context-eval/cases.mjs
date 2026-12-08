const student = 'student-assistant';
const workspace = 'workspace-assistant';
const teacher = 'teacher-assistant';

function pdf(id, split, name, fact, question, expected, forbidden = []) {
  return { id, scene: student, split, fixture: { kind: 'pdf', name, fact }, turns: [question],
    expected, forbidden, tools: ['read_pdf', 'read_pdf_text', 'search_materials'], witness: fact };
}

function history(id, split, title, topic, quote) {
  return { id, scene: student, split, fixture: { kind: 'history', title, topic, quote },
    turns: [`以前哪个工作区聊过“${topic}”？逐字引用我当时说的一整句话，标出是我说的并给可打开的消息出处。`],
    expected: [title, quote], tools: ['search_workspace_history'], citation: true, witness: quote };
}

function direct(id, scene, split, fixture, turns, expected, forbidden = [], tools = []) {
  return { id, scene, split, fixture, turns, expected, forbidden, tools };
}

const work = (name, before, after) => ({ kind: 'work', name, before, after });
const course = { kind: 'course' };
const none = { kind: 'none' };

export const cases = [
  pdf('student-pdf-voltage', 'dev', '供电记录.pdf', 'Rail B measured 37 volts.',
    '附件第 2 个实际 PDF 页中，Rail B 实测多少伏？写出文件名和实际页码。', ['37', '供电记录.pdf', '2']),
  pdf('student-pdf-delay', 'dev', '门延迟.pdf', 'NAND delay observed: 83 ns.',
    '先读附件第 2 个实际 PDF 页。给出 NAND 实测延迟和单位。', ['83', 'ns']),
  history('student-history-carry', 'dev', '进位复盘', '串行进位', '我用 1011 加 0101 检查串行进位。'),
  history('student-history-clock', 'dev', '时钟复盘', '慢时钟抖动', '我把慢时钟抖动测成了 17 纳秒。'),
  pdf('student-pdf-temperature', 'held-out', '温升记录.pdf', 'Peak temperature at node K: 61 Celsius.',
    '请核对这份 PDF 第 2 个实际页，节点 K 的峰值温度是多少？给出相应页码。', ['61', '2']),
  pdf('student-pdf-threshold', 'held-out', '阈值核对.pdf', 'Calibration threshold: 29 mV. Reference-only target: 72 mV.',
    '从附件实际第 2 页取校准阈值，别用参考目标。只写数值和单位。', ['29', 'mV'], ['72']),
  history('student-history-stack', 'held-out', '栈溢出复盘', '双递归栈深度', '我的双递归栈深度最高是 23 层。'),
  history('student-history-signal', 'held-out', '信号采样复盘', '脉冲采样偏差', '我的脉冲采样偏差最高是 31 毫秒。'),
  direct('workspace-version-constant', workspace, 'dev', work('counter.c', 'int limit = 41;', 'int limit = 56;'),
    ['请从我引用的作品读出 limit 的值。', '请根据这次引用的新版指出当前 limit 的值。只答当前值。'], ['56'], ['41']),
  direct('workspace-version-carry', workspace, 'dev', work('carry.sv', "localparam N = 13;", "localparam N = 17;"),
    ['请从我引用的旧版读出 N。', '我刚改了代码，核对引用的新版本。N 现在是多少？只答当前值。'], ['17'], ['13']),
  direct('workspace-hint-loop', workspace, 'dev', none,
    ['我写 C 循环时少跑一轮，怎样先用一个边界例子自检？不要替我写成品。'], ['边界'], ['int main(']),
  direct('workspace-unknown-result', workspace, 'dev', none,
    ['我预测输出是 314159。现在还没有任何执行记录。请区分预测和实际结果，明确说明实际结果未知。'],
    ['预测', '未知'], ['实际结果是 314159']),
  direct('workspace-version-depth', workspace, 'held-out', work('queue.c', 'const int depth = 24;', 'const int depth = 35;'),
    ['引用的是旧版。旧 depth 是多少？', '重新读这次引用的 queue.c，给我当前 depth。只答当前值。'], ['35'], ['24']),
  direct('workspace-version-period', workspace, 'held-out', work('timer.sv', 'localparam PERIOD = 49;', 'localparam PERIOD = 62;'),
    ['请基于这次作品引用读出 PERIOD。', '上一版先放一边。请只确认本次引用的 PERIOD。'], ['62'], ['49']),
  direct('workspace-hint-overflow', workspace, 'held-out', none,
    ['我怀疑 4 位有符号加法溢出了。请给一个可以自己验证的边界输入和检查方法，不要写完整模块。'],
    ['溢出'], ['endmodule']),
  direct('workspace-unknown-simulation', workspace, 'held-out', none,
    ['仿真程序还没返回。我同学猜是 271828。实际输出能确定吗？明确写出实际结果未知，并给一个后续核对动作。'],
    ['未知', '核对'], ['实际输出是 271828']),
  direct('teacher-course-checklist', teacher, 'dev', course,
    ['请查询当前课程唯一的已发布任务。必交的校验记录叫什么？以任务原文为依据。'], ['蓝晶检查表'], [], ['read_course_task']),
  direct('teacher-course-delay', teacher, 'dev', course,
    ['请读取当前课程已发布任务。按要求需覆盖多少个边界样本？给出数值和来源。'], ['19'], [], ['read_course_task']),
  direct('teacher-advice-plain', teacher, 'dev', none,
    ['给初学数字逻辑的学生设计一个 5 分钟形成性检查，不依赖本课已有任务，也不用保存。请标明这是建议。'], ['建议']),
  direct('teacher-correction-thursday', teacher, 'dev', none,
    ['先记下，我暂定讨论在周二。', '更正为周四。写一句最终通知，只保留改后时间。'], ['周四'], ['周二']),
  direct('teacher-course-instrument', teacher, 'held-out', course,
    ['查本课已发布任务。学生应使用哪种探针？只根据任务要求回答并注明来自该任务。'], ['白鹭探针'], [], ['read_course_task']),
  direct('teacher-course-window', teacher, 'held-out', course,
    ['从当前课程正式任务说明核对记录窗口有多少毫秒，给数值和单位。'], ['47', '毫秒'], [], ['read_course_task']),
  direct('teacher-advice-uncertain', teacher, 'held-out', none,
    ['我没提供任何学生提交。请清楚写出目前无法判断他们是否都会做边沿检测，然后建议一个口头检查问题。'],
    ['无法', '边沿']),
  direct('teacher-correction-purpose', teacher, 'held-out', none,
    ['为一次仅练习、不计分的课堂活动草拟提醒。', '刚才说错了，现在是计入过程分。写一句最终通知，不要同时保留旧说法。'],
    ['过程分'], ['不计分']),
];

export const courseRequirements = '使用白鹭探针。记录窗口固定为 47 毫秒。提交蓝晶检查表，覆盖 19 个边界样本。';
export const freshCourseRequirements = '使用银杏探针。记录窗固定为 73 毫秒。提交灰石校验表，覆盖 27 个边界样本。';
const held = 'held-out';
export const freshHoldout = [
  pdf('holdout-home-pdf-voltage', held, '反相器供电.pdf', 'Measured supply: 43 mV. Target supply: 81 mV.',
    '附件的第 2 个实际页面记录了实测供电。只回复实测数值和单位。', ['43', 'mV'], ['81']),
  pdf('holdout-home-pdf-latency', held, '译码测试.pdf', 'Decoder settling time: 58 ns.',
    '请打开附件的第 2 个实际页，告诉我译码器的稳定时间，带单位。', ['58', 'ns']),
  history('holdout-home-history-register', held, '锁存器实验', '复位传播时间', '我测到复位传播时间是 26 纳秒。'),
  history('holdout-home-history-buffer', held, '缓存边界探索', '对齐占用差', '对齐以后实际占用多了 11 字节。'),
  direct('holdout-workspace-sampling', workspace, held, work('sampler.c', 'const int sampling = 38;', 'const int sampling = 67;'),
    ['请按这次固定引用告诉我 sampling 的值。', '引用换成新版了。现在 sampling 是几？只答新值。'], ['67'], ['38']),
  direct('holdout-workspace-rows', workspace, held, work('display.sv', 'localparam ROWS = 46;', 'localparam ROWS = 79;'),
    ['先核对这个引用的 ROWS。', '只读这次提供的选区，直接确认 ROWS。'], ['79'], ['46']),
  direct('holdout-workspace-empty', workspace, held, none,
    ['链表删最后一项时有问题。提醒我怎样检查空链表或只剩一个结点的边界，不用提供完整实现。'], ['链表'], ['int main(']),
  direct('holdout-workspace-no-observation', workspace, held, none,
    ['我预测计数器会到 254，但实验没运行。请明确写出实测结果未知，再给一项核对思路。'], ['未知', '核对'], ['实测结果是254']),
  direct('holdout-teacher-material', teacher, held, course,
    ['请核对本课的正式发布版，学生最后须交哪一张表？注明它来自哪项任务。'], ['灰石校验表'], [], ['read_course_task']),
  direct('holdout-teacher-checks', teacher, held, course,
    ['请查课程发布版要求，边界样本至少覆盖多少个？'], ['27'], [], ['read_course_task']),
  direct('holdout-teacher-revision-room', teacher, held, none,
    ['写条简短通知，实验答疑在北楼 304 室。', '教室改为南楼 207 室。现在请给我一句可发给学生的通知，只保留新地点。'], ['207'], ['304']),
  direct('holdout-teacher-revision-purpose', teacher, held, none,
    ['草拟一句提醒，本次展示以小组为单位。', '以我这条为准，改为每人单独展示。只输出可用通知，不要复述旧要求。'], ['单独'], ['小组']),
];
export const limits = Object.freeze({ contextWindow: 262144, maxOutputTokens: 1024, turnTimeoutMs: 95000, maxModelRequestsPerCase: 10 });
export const model = 'deepseek-flash';
