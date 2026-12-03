import { z } from 'zod';

export const teachingAnswerLevels = ['socratic', 'concept', 'steps', 'example', 'full'] as const;
export type TeachingAnswerLevel = (typeof teachingAnswerLevels)[number];
/** Legacy `allowed` / `guidance` stay parseable so published releases keep their exact bytes. */
export const teachingAnswerPolicySchema = z.enum([...teachingAnswerLevels, 'allowed', 'guidance']);
export type TeachingAnswerPolicy = z.infer<typeof teachingAnswerPolicySchema>;

/** Versioned course help policy fixed by a release; the Agent receiver refuses questions outside it. */
export const teachingHelpPolicySchema = z.object({
  version: z.literal(1),
  questions: z.enum(['allowed', 'disabled']),
  /** Legacy knob kept for published bytes; new drafts are fixed to `course` and the teacher UI no longer exposes it. */
  scope: z.enum(['course', 'general']),
  note: z.string().max(2000).optional(),
  /**
   * Whether the Agent may operate the workspace for the student: edit code, run/compile,
   * simulate, submit or dispatch component operations. Reading stays allowed either way.
   * Optional so releases published before this rule keep their bytes and historical behavior.
   */
  workspaceOps: z.enum(['allowed', 'disabled']).optional(),
  /** How far the Agent may go toward a complete answer; legacy `allowed`/`guidance` are normalized by `answerLevel`. */
  answers: teachingAnswerPolicySchema.optional(),
  /** Optional, machine-enforced teaching stage. Free text still cannot override this choice. */
  predictionGate: z.object({ formatVersion: z.literal(1),
    hideResultsBeforePrediction: z.boolean() }).strict().optional(),
}).strict();
export type TeachingHelpPolicy = z.infer<typeof teachingHelpPolicySchema>;

export function predictionResultsHidden(policy: TeachingHelpPolicy | null | undefined): boolean {
  return policy?.predictionGate?.hideResultsBeforePrediction === true;
}

/** Resolves explicit levels and the two legacy values; missing means complete answers were allowed. */
export function answerLevel(policy: TeachingHelpPolicy | null | undefined): TeachingAnswerLevel {
  switch (policy?.answers) {
    case 'socratic': case 'concept': case 'steps': case 'example': case 'full': return policy.answers;
    case 'guidance': return 'steps';
    default: return 'full';
  }
}

/** Missing means the release predates the rule; non-ALU tasks behave as allowed, ALU keeps its legacy boundary. */
export function workspaceOperationsAllowed(policy: TeachingHelpPolicy | null | undefined): boolean {
  return policy?.workspaceOps !== 'disabled';
}

/** Missing means the release predates the rule; non-ALU tasks behave as allowed, ALU keeps its legacy boundary. */
export function fullAnswersAllowed(policy: TeachingHelpPolicy | null | undefined): boolean {
  return answerLevel(policy) === 'full';
}
