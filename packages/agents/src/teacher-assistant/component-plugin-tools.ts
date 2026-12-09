import { z } from 'zod';
import { StorageError } from '@xunjie/storage';
import type { AgentTool, ScenarioInput } from '@xunjie/agent-runtime';
import type { ComponentImport } from '@xunjie/contracts/components';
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
  TeacherComponentAuthoredSource,
  TeacherComponentDetail,
  TeacherComponentDraftMetadata,
  TeacherComponentLibraryList,
} from '@xunjie/contracts/teacher-component-library';
import type { ReadComponentCall } from './component-revision.js';
import {
  buildAuthoredComponentTool,
  buildConnectionComponentTool,
  buildCourseComponentTool,
  createAuthoredComponentTool,
  legacyCourseComponentTool,
  reviseAuthoredComponentTool,
} from './component-tool.js';
import { createComponentWorkflow } from './component-workflow.js';

export const COMPONENT_WORKSPACE_SYSTEM_RULE =
  '\n教师正在课程组件设计器中。新建先询问教学需求并确认方案；微调先读取 workspaceSource 的 design 与当前源码，保留未要求变更的操作，制作可试玩的候选版本供教师采用。';

export interface TeacherComponentLibraryPort {
  read?(componentId: string): Promise<TeacherComponentDetail>;
  list(query?: string): Promise<TeacherComponentLibraryList>;
  saveDraft?(payload: {
    toolCallId: string;
    bundle: ComponentImport;
    summary?: string;
    tags?: string[];
    authoredSource?: TeacherComponentAuthoredSource;
    metadata?: TeacherComponentDraftMetadata;
  }): Promise<{ componentId: string; draftId: string } | undefined>;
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
      const workflow = await createComponentWorkflow(
        options.readComponentCall,
        refs.componentRevisionId,
        refs.componentStageId,
        origin?.inputId,
        supportsComponentDesignAudit(component.version),
        requiresComponentReturnReview(component.version),
        {
          contractAudit: supportsComponentContracts(component.version),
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
