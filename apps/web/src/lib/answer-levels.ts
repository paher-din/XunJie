import type { SelectChoice } from '@xunjie/ui/foundation'
import type { TeachingAnswerLevel } from '@xunjie/contracts/course-help'

export const answerLevelChoices: SelectChoice[] = [
  { value: 'socratic', label: '反问引导', description: '只反问和追问，不给结论、步骤或答案。' },
  { value: 'concept', label: '概念提示', description: '只解释概念和原理，不给步骤或答案。' },
  { value: 'steps', label: '步骤级提示', description: '给分步思路和操作指导，不写完整答案。' },
  { value: 'example', label: '局部示例', description: '可给关键片段或例子，其余由学生完成。' },
  { value: 'full', label: '完整答案', description: '可直接给完整答案或可提交的实现。' },
]

export function isAnswerLevel(value: string): value is TeachingAnswerLevel {
  return answerLevelChoices.some(choice => choice.value === value)
}

export function answerLevelText(level: TeachingAnswerLevel): string {
  return answerLevelChoices.find(choice => choice.value === level)?.label ?? '完整答案'
}
