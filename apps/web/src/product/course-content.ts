import type { CourseActivityBinding } from '@xunjie/contracts/courses'

export type CourseInstructionsContent = Pick<CourseActivityBinding, 'objectives' | 'requirements' | 'taskContent' | 'checklist'>

/** An explicitly empty checklist is intentional; only old releases fall back to objectives. */
export function courseChecklist(content: Pick<CourseInstructionsContent, 'objectives' | 'checklist'>) {
  return content.checklist ?? content.objectives.map((text, index) => ({ itemId: `objective-${index}`, text }))
}
