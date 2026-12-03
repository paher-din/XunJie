import type { ActionInput } from '@xunjie/contracts/action-intents';
import type { createLearningData } from '@xunjie/learning-space/learning-data';

export function draftMaterialSelection(draft: ActionInput['draft']) {
  return { pdfReferences: draft.references.filter(ref => ref.source.kind === 'pdf'),
    personalReferences: draft.references.filter(ref => ref.source.kind === 'personal-material'),
    ...(draft.skills ? { skillReferences: draft.skills } : {}) };
}

type Data = ReturnType<typeof createLearningData>;
/** The Agent reads the actual learning owner; it owns neither a duplicate workspace nor a data coordinator. */
export type TeachingToolData = {
  open: Data['open'];
  executionRecords?: Pick<Data['executionRecords'], 'read'>;
  works: Pick<Data['works'], 'content' | 'inspectVersion'>;
  drafts: Pick<Data['drafts'], 'verifyReferences'>;
  pdf: Pick<Data['pdf'], 'read' | 'reading' | 'find'>;
  materials: Pick<Data['materials'], 'readRange'>;
  search: Pick<Data['search'], 'search'>;
  artifacts: Pick<Data['artifacts'], 'publish' | 'list' | 'read' | 'receipt' | 'revision'>;
  executions: Pick<Data['executions'], 'read' | 'artifact' | 'controlReceipt'> & {
    agent: Pick<Data['executions']['agent'], 'dispatch' | 'control' | 'original' | 'read' | 'status' | 'cleanupStatus' | 'cleanup'>;
  };
};
