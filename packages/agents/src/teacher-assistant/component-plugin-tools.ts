import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import type { AgentTool, ScenarioInput } from '@xunjie/agent-runtime';
import { pluginReferencesSchema } from '@xunjie/contracts/agent-plugins';
import {
  requiresComponentReturnReview,
  supportsComponentContracts,
  supportsComponentDesignAudit,
  supportsCourseComponentPlanning,
  supportsCourseComponentRevisions,
} from '@xunjie/contracts/course-component-design';
import { teacherComponentWorkspaceSchema } from '@xunjie/contracts/teacher-agent';
import type {
  TeacherComponentDetail,
  TeacherComponentLibraryList,
} from '@xunjie/contracts/teacher-component-library';
import type { ReadComponentCall } from './component-revision.js';
import { readComponentStage } from './component-specification.js';
import {
  buildAuthoredComponentTool,
  buildConnectionComponentTool,
  buildCourseComponentTool,
  createAuthoredComponentTool,
  legacyCourseComponentTool,
  reviseAuthoredComponentTool,
} from './component-tool.js';
import { createComponentWorkflow, type ComponentWorkflowExtra } from './component-workflow.js';
import type { TeachingImageModels } from '../capabilities/documents/tools-images.js';

export const COMPONENT_WORKSPACE_SYSTEM_RULE =
  '\n教师正在课程组件设计器中。已绑定确认方案时直接细化，已绑定详细设计时直接制作。全新需求先询问并确认方案。仅编辑已有组件且提供 workspaceSource 时才读取当前设计与源码，保留未要求变更的操作。' +
  '先确认教学方案。教师指定的判定规则、单位和计算口径原样保留在 plan.constraints，若要换算法须先问教师。' +
  '再按需用一次短计算核对关键样例，在 design.materials 保存公式、参数和样例值。' +
  '已有 calculationId 时，用 design_course_component 的 mode=read、field=calculation、id=该编号 读回本轮脚本与结果，不要从验收值反推或重复拟合。' +
  (process.platform === 'win32' ? '本机是 Windows PowerShell，Python 输出中文或数学符号用 python -X utf8。' : '');

export interface TeacherComponentLibraryPort {
  latestDetail?: NonNullable<ComponentWorkflowExtra['latestDetail']>;
  latestPart?: NonNullable<ComponentWorkflowExtra['latestPart']>;
  latestBuild?: NonNullable<ComponentWorkflowExtra['latestBuild']>;
  latestStage?(inputId: string): Promise<{ stageId: string; draft?: NonNullable<ComponentWorkflowExtra['resumeDraft']> } | undefined>;
  read?(componentId: string): Promise<TeacherComponentDetail>;
  list(query?: string): Promise<TeacherComponentLibraryList>;
  saveDraft?: NonNullable<ComponentWorkflowExtra['onSavedComponent']>;
}

const componentInputSchema = z.object({
  componentWorkspace: teacherComponentWorkspaceSchema.optional(),
  componentRevisionId: z.uuid().optional(),
  componentStageId: z.uuid().optional(),
  pluginRefs: pluginReferencesSchema.optional(),
});

export async function createTeacherComponentPluginTools(
  input: ScenarioInput,
  keys: ReadonlySet<string>,
  options?: {
    readComponentCall?: ReadComponentCall | undefined;
    models?: TeachingImageModels | undefined;
    componentLibrary?: TeacherComponentLibraryPort | undefined;
  },
): Promise<AgentTool[]> {
  const origin = input.originInput ?? input.resumedInput;
  const refs = componentInputSchema.parse(origin?.context ?? {});
  const tools: AgentTool[] = [];
  const component = refs.pluginRefs?.find(ref => ref.pluginId === 'teacher-component-design');
  if (!options || !component) return tools;

  const major = Number(component.version.split('.')[0]);
  if (supportsCourseComponentPlanning(component.version)) {
    if (options.readComponentCall) {
      const resumedStage = input.resumedInput && !input.originInput
        ? await options.componentLibrary?.latestStage?.(input.resumedInput.inputId) : undefined;
      // A teacher can also explicitly select a saved design after a model
      // stopped short of delivering. Only recover its own last unfinished build.
      let resumeDraft = resumedStage?.draft;
      if (!resumedStage && refs.componentStageId && options.componentLibrary?.latestStage) {
        const stage = await readComponentStage(refs.componentStageId, options.readComponentCall).catch(() => null);
        if (stage?.originId && stage.view.stage === 'detail') {
          const prior = await options.componentLibrary.latestStage(stage.originId);
          if (prior?.stageId === refs.componentStageId && !prior.draft?.saved) resumeDraft = prior.draft;
        }
      }
      const latestBuild = options.componentLibrary?.latestBuild;
      const workflow = await createComponentWorkflow(
        options.readComponentCall,
        resumedStage ? undefined : refs.componentRevisionId,
        resumedStage?.stageId ?? refs.componentStageId,
        origin?.inputId,
        supportsComponentDesignAudit(component.version),
        requiresComponentReturnReview(component.version),
        {
          contractAudit: supportsComponentContracts(component.version),
          visualProof: major > 6 || (major === 6 && Number(component.version.split('.')[1]) >= 3),
          ...(options.componentLibrary?.latestDetail ? { latestDetail: options.componentLibrary.latestDetail } : {}),
          ...(options.componentLibrary?.latestPart ? { latestPart: options.componentLibrary.latestPart } : {}),
          ...(latestBuild ? { latestBuild: (turnId, designId) =>
            latestBuild(turnId, designId, resumedStage ? input.resumedInput?.inputId : undefined) } : {}),
          ...(options.models ? { models: options.models } : {}),
          ...(resumeDraft ? { resumeDraft } : {}),
          ...(refs.componentWorkspace?.mode === 'edit' && options.componentLibrary?.read
            ? {
                workspaceSource: async (section: 'design' | 'markup' | 'css' | 'script' | 'html') => {
                  const workspace = refs.componentWorkspace;
                  if (workspace?.mode !== 'edit') throw new StorageError('missing');
                  const detail = await options.componentLibrary!.read!(workspace.componentId);
                  const bundle = detail.draft?.bundle ?? detail.latestBundle;
                  if (
                    !bundle ||
                    bundle.manifest.entry.sha256 !== workspace.entrySha256 ||
                    bundle.manifest.version !== workspace.version
                  ) {
                    throw new Error('组件版本已更新，请教师从设计器重新发起修改。');
                  }
                  const source = detail.draft?.authoredSource;
                  if (section === 'design') {
                    return JSON.stringify({
                      title: detail.item.title,
                      summary: detail.item.summary,
                      design: detail.draft?.metadata,
                      manifest: bundle.manifest,
                      sourceAvailable: !!source,
                    });
                  }
                  if (section === 'html') return Buffer.from(bundle.contentBase64, 'base64').toString('utf8');
                  return source?.[section] ?? '此组件仅提供成品，请读取 html。';
                },
              }
            : {}),
          listLibraryComponents: query => options.componentLibrary?.list(query) ?? Promise.resolve({ items: [] }),
          ...(options.componentLibrary?.saveDraft ? { onSavedComponent: options.componentLibrary.saveDraft } : {}),
        },
      );
      tools.push(...workflow.filter(tool => keys.has(tool.definition.name)));
    }
  } else if (keys.has('build_course_component')) {
    if (supportsCourseComponentRevisions(component.version)) {
      if (!refs.componentRevisionId) tools.push(createAuthoredComponentTool(true));
      else if (options.readComponentCall) {
        tools.push(reviseAuthoredComponentTool(refs.componentRevisionId, options.readComponentCall));
      }
    } else {
      tools.push(
        major === 4
          ? buildAuthoredComponentTool
          : major === 3
            ? buildCourseComponentTool
            : legacyCourseComponentTool,
      );
    }
  }
  if (major === 3 && keys.has('build_connection_component')) tools.push(buildConnectionComponentTool);
  return tools;
}
