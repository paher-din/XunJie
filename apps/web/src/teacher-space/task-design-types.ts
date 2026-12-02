import type { z } from 'zod'
import type { teacherDraftFieldsSchema } from '@xunjie/contracts/teacher-agent'

type DraftFields = z.infer<typeof teacherDraftFieldsSchema>
export type PublicMaterial = DraftFields['publicMaterials'][number]
export type TeacherDraftFields = DraftFields & { checklist: NonNullable<DraftFields['checklist']> }
