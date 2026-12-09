import { expect, it } from 'vitest'
import { studentProfileDisplay } from './student-profile-display'

it('shows just the overview and partitions a mixed-level course profile into chapters', () => {
  const profile = '# 课程学习总览\r\n\r\n先预测再验证 [本机001/L008]。\r\n\r\n仍需在新任务中观察。\r\n\r\n'
    + '## 逻辑推理\r\n\r\n解释了进位。\r\n\r\n### 观察范围\r\n\r\n四位加法。\r\n\r\n'
    + '## 验证能力\r\n\r\n```text\r\n# 实验输出\r\n```\r\n\r\n结果符合预期。'
  const { overview, chapters } = studentProfileDisplay(profile)
  expect(overview).toBe('先预测再验证。\n\n仍需在新任务中观察。')
  expect(chapters.map(item => item.title)).toEqual(['逻辑推理', '验证能力'])
  expect(chapters[0]?.markdown).toContain('### 观察范围')
  expect(chapters[1]?.markdown).toContain('# 实验输出')
  expect(profile).toContain('[本机001/L008]')
})

it('hides course-prefixed, grouped and standalone evidence while keeping ordinary Markdown', () => {
  const { overview, chapters } = studentProfileDisplay('## 学生平台画像总览\n\n'
    + '自行判断 [数字逻辑与部件设计 本机001/L008；程序设计 002/L003–L005]，保留 `M/S` 和 [观察范围]。\n\n'
    + '## 代码实现\n\n完成检查［003/L019—L021］【本机004/L020、L023–L025】。见[说明](https://example.test)。')
  expect(overview).toBe('自行判断，保留 `M/S` 和 [观察范围]。')
  expect(chapters).toEqual([{ title: '代码实现', markdown: '完成检查。见[说明](https://example.test)。' }])
})

it('keeps all legacy text accessible when no overview heading was generated', () => {
  expect(studentProfileDisplay('曾独立完成 [001/L003]。\n\n后续仍值得观察。')).toEqual({
    overview: '曾独立完成。',
    chapters: [{ title: '查看完整画像', markdown: '曾独立完成。\n\n后续仍值得观察。' }],
  })
  expect(studentProfileDisplay('已有一个可验证的判断。')).toEqual({ overview: '已有一个可验证的判断。', chapters: [] })
})

it('omits legacy audit notes without dropping substantive limits or advice', () => {
  const profile = '# 学生平台画像总览\n\n'
    + '在明确要求下做出了可运行的作品。范围限于这一门课的一次任务：尚无证据表明他在其他语言中同样能独立搭出骨架；同一任务中多次修改标识符，不宜用来判断概念理解。\n\n'
    + '能解释已观察到的结果。换到边界条件时，具体推导有偏差。此外，本批提交本机002 没有新增日志条目，所有判断仍只延续本机001 的观察范围，跨情境迁移的证据尚未产生。\n\n'
    + '## 待补的观察（仅作证据范围说明）\n\n本批无新增条目。\n\n'
    + '## 代码实现\n\n实现已可运行，仍需修正一处规则。此后约 40 次编辑集中在拼写修补，属编译期试错，不构成新的概念证据。上述判断均来自这一门课的一次任务；本批提交本机002 无新增条目，证据范围未扩大。\n\n'
    + '## 反例使用\n\n主动发起检查并读到失败结论。用异常结果定位问题的过程尚未完成。\n\n'
    + '## 下一步\n\n用一个边界输入检查推导。'
  expect(studentProfileDisplay(profile)).toEqual({
    overview: '在明确要求下做出了可运行的作品。\n\n能解释已观察到的结果。换到边界条件时，具体推导有偏差。',
    chapters: [{ title: '代码实现', markdown: '实现已可运行，仍需修正一处规则。' },
      { title: '反例使用', markdown: '主动发起检查，检查结果为失败。用异常结果定位问题的过程尚未完成。' },
      { title: '下一步', markdown: '用一个边界输入检查推导。' }],
  })
  expect(profile).toContain('尚无证据表明')
})
