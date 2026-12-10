import { describe, expect, it } from 'vitest'
import type { TeacherDesignPrefill } from '@xunjie/contracts/teacher-agent'
import { applyDesignReview, buildDesignReview, incorporateDesignPrefill } from './design-review'
import { emptyDraftFields, type TeacherDraftFields } from './task-design'

const suggestion = (before: TeacherDraftFields, fields: TeacherDraftFields): TeacherDesignPrefill => ({
  status: 'prefilled', prefillId: '00000000-0000-4000-8000-000000000001',
  courseId: '00000000-0000-4000-8000-000000000002', before, fields,
})
const item = (id: string, text: string) => ({ itemId: id, text })

describe('逐处审阅', () => {
  it('重套未保存编辑时保留课堂活动，并识别对活动位置的并发修改', () => {
    const activity = { key: 'alu', title: '进位实验', placement: 'step' as const,
      componentId: '00000000-0000-4000-8000-000000000003', version: 1, sha256: 'a'.repeat(64) }
    const before = { ...emptyDraftFields(), activityTools: [activity] }
    const manual = suggestion(before, { ...before, activityTools: [{ ...activity, title: '观察进位实验' }] })
    const latest = { ...before, summary: 'Agent 更新的任务内容' }
    const review = buildDesignReview(manual, latest)
    expect(review.activityTools.changes[0]?.conflict).toBe(false)
    const merged = applyDesignReview(latest, review, new Set(review.activityTools.changes.map(change => change.id))).fields
    expect(merged).toMatchObject({ summary: latest.summary, activityTools: manual.fields.activityTools })
    const overlap = buildDesignReview(manual, { ...latest, activityTools: [{ ...activity, title: '另一端的实验名称' }] })
    expect(overlap.activityTools.changes[0]?.conflict).toBe(true)
  })

  it('保留一段并保存后，其他段仍在新基准上可独立处理', () => {
    const before = { ...emptyDraftFields(), summary: '旧开头\n共同内容\n旧结尾' }
    const proposal = suggestion(before, { ...before, summary: '新开头\n共同内容\n新结尾' })
    const review = buildDesignReview(proposal, before)
    const [first, last] = review.summary.changes
    expect(first?.id).toBeDefined()
    expect(last?.id).toBeDefined()
    const latest = applyDesignReview(before, review, new Set([first!.id])).fields
    expect(latest.summary).toBe('新开头\n共同内容\n旧结尾')
    const rebased = buildDesignReview(proposal, latest)
    expect(rebased.summary.changes[0]).toMatchObject({ id: first!.id, satisfied: true })
    expect(rebased.summary.changes[1]).toMatchObject({ id: last!.id, conflict: false })
    expect(applyDesignReview(latest, rebased, new Set([last!.id])).fields.summary).toBe(proposal.fields.summary)
  })

  it('保留教师重叠编辑，同时应用不重叠的改动', () => {
    const before = { ...emptyDraftFields(), requirements: '旧步骤\n共有\n旧评价' }
    const current = { ...before, requirements: '教师步骤\n共有\n旧评价' }
    const proposal = suggestion(before, { ...before, requirements: '建议步骤\n共有\n建议评价' })
    const review = buildDesignReview(proposal, current)
    const result = applyDesignReview(current, review, new Set(review.requirements.changes.map(change => change.id)))
    expect(review.requirements.changes.map(change => change.conflict)).toEqual([true, false])
    expect(result.fields.requirements).toBe('教师步骤\n共有\n建议评价')
    expect(result.applied).toHaveLength(1)
  })

  it('连续添加的清单项可逐条保留，后选的顺序仍与建议一致', () => {
    const original = [item('a', '已有')]
    const proposed = [...original, item('b', '生成的第一条'), item('c', '生成的第二条')]
    const before = { ...emptyDraftFields(), checklist: original }
    const proposal = suggestion(before, { ...before, checklist: proposed })
    const review = buildDesignReview(proposal, before)
    const firstSave = applyDesignReview(before, review, new Set(['checklist:c'])).fields
    expect(firstSave.checklist.map(row => row.itemId)).toEqual(['a', 'c'])
    const final = applyDesignReview(firstSave, buildDesignReview(proposal, firstSave), new Set(['checklist:b'])).fields
    expect(final.checklist).toEqual(proposed)
  })
})

describe('续改同一处建议', () => {
  it('只替换批注所指向的片段，保留已选内容和同字段的其他建议', () => {
    const before = { ...emptyDraftFields(), summary: '旧说明', requirements: '旧要求\n共有\n旧交付' }
    const first = suggestion(before, { ...before, summary: '新说明', requirements: '新要求\n共有\n新交付' })
    const second = suggestion(before, { ...before, requirements: '修改后的要求\n共有\n不覆盖此处' })
    const original = buildDesignReview(first, before)
    const id = original.requirements.changes[0]!.id
    const kept = original.summary.changes[0]!.id
    const feedback = { prefillId: first.prefillId, changeId: id, field: 'requirements' as const,
      label: '任务要求 · 第 1 处改动', before: '旧要求', after: '新要求' }
    const result = incorporateDesignPrefill(first, second, { [kept]: { decision: 'accept' } }, feedback)
    expect(result?.prefillId).toBe(first.prefillId)
    expect(result?.fields).toMatchObject({ summary: '新说明', requirements: '修改后的要求\n共有\n新交付' })
    expect(incorporateDesignPrefill(first, second, { [id]: { decision: 'reject' } }, feedback)).toBeUndefined()
    const teacherEdited = { ...before, requirements: '老师的要求\n共有\n旧交付' }
    expect(buildDesignReview(result!, teacherEdited).requirements.changes[0]?.conflict).toBe(true)
  })
})

it('preserves owner conflict markers and keeps a partially incompatible follow-up separately openable', () => {
  const original = { ...emptyDraftFields(), requirements: '旧要求', summary: '原内容' }
  const first = suggestion(original, { ...original, requirements: '第一次要求' })
  const blocked = { ...first, conflicts: ['requirements'] }
  const review = buildDesignReview(blocked, original)
  expect(review.requirements.changes[0]?.conflict).toBe(true)
  expect(applyDesignReview(original, review, new Set([review.requirements.changes[0]!.id])).fields).toEqual(original)
  const latest = suggestion(original, { ...original, requirements: '第二次要求', summary: '第二次修改内容' })
  expect(incorporateDesignPrefill(first, latest, {})).toBeUndefined()
})
