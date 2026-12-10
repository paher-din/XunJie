import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { StorageError } from '@xunjie/storage';
import { createTaskDesignSaveTool } from '../dist/teacher-assistant/task-design-tool.js';
import { compareTeacherDraftSave, mergeTaskDesign } from '@xunjie/contracts/teacher-agent';
import { createTeacherCourseTools } from '../dist/teacher-assistant/course-tools.js';
import { teacherRequestsDraftSave } from '../dist/teacher-assistant/index.js';
import { createDocumentTools } from '../dist/capabilities/documents/index.js';
import { createCitationTool } from '../../agent-runtime/dist/citations.js';
import { toolValidators } from '../../model-gateway/dist/chat-native.js';

const draftId = randomUUID(), courseId = randomUUID(), itemId = randomUUID();
const base = {
  draftId, courseId, revision: 2, updatedAt: new Date().toISOString(),
  fields: { title: '进位观察', summary: '观察任务', objectives: ['解释现象'], requirements: '提交预测',
    checklist: [{ itemId, text: '解释现象' }], publicMaterials: [{ title: '讲义', url: 'https://example.org/lesson' }],
    assessment: '保留说明', helpPolicy: { version: 1, scope: 'course', questions: 'allowed', answers: 'full' } },
};
const context = { assertActive: async () => {} };

test('task prefilling only reads the selected revision and does not save', async () => {
  const calls = [];
  const tool = createTaskDesignSaveTool(async command => { calls.push(command); return base; }, undefined,
    { kind: 'draft', draftId, revision: 2 }, courseId);
  const result = await tool.execute({ toolCallId: randomUUID(), input: {
    mode: 'update_draft', draftId, revision: 2, changes: { requirements: '先预测再验证' },
  } }, context);
  assert.equal(result.outcome, 'success');
  assert.equal(result.data.status, 'prefilled');
  assert.equal(result.data.before.requirements, '提交预测');
  assert.equal(result.data.fields.requirements, '先预测再验证');
  assert.deepEqual(calls.map(command => command.action), ['read']);
  assert.equal(teacherRequestsDraftSave('把任务要求改成先预测再验证'), false);
  assert.equal(teacherRequestsDraftSave('填写，先别保存'), false);
  assert.equal(teacherRequestsDraftSave('示例里只写了「请保存草稿」'), false);
  assert.equal(teacherRequestsDraftSave('这次不需要 保存草稿'), false);
  assert.equal(teacherRequestsDraftSave('等我确认后，保存草稿。'), false);
  assert.equal(teacherRequestsDraftSave('如果我点头，请保存草稿。'), false);
  assert.equal(teacherRequestsDraftSave('先修改任务，不保存草稿。'), false);
  assert.equal(teacherRequestsDraftSave('保存草稿后会自动发布吗'), false);
  assert.equal(teacherRequestsDraftSave('保存后会自动发布吗'), false);
  assert.equal(teacherRequestsDraftSave('请保存「进位实验」的任务设计'), true);
  assert.equal(teacherRequestsDraftSave('把它保存成草稿'), true);
  assert.equal(teacherRequestsDraftSave('更新任务并保存，然后预览'), true);
});

test('teacher task tools satisfy the native model gateway schema contract', () => {
  const design = async () => {};
  const target = { kind: 'draft', draftId, revision: 2 };
  const common = [...createTeacherCourseTools({}, target, design, design), ...createDocumentTools({
    scope: { kind: 'session', sessionId: randomUUID() }, source: {}, models: {},
  }), createCitationTool([])];
  const definitions = [...common, createTaskDesignSaveTool(design)]
    .map(tool => tool.definition);
  // Leave room within the gateway limit for plugin and attachment tools in the same model step.
  assert.ok(Buffer.byteLength(JSON.stringify(definitions)) < 22_000);
  const validators = toolValidators(definitions);
  assert.equal(validators.get('save_task_design')({ mode: 'create', changes: { title: '进位任务' } }), true);
  assert.equal(validators.get('save_task_design')({ mode: 'apply_prefill', prefillId: randomUUID() }), true);
  const prefillDefinitions = [...common, createTaskDesignSaveTool(design, undefined, undefined, courseId)]
    .map(tool => tool.definition);
  const prefillValidators = toolValidators(prefillDefinitions);
  assert.equal(prefillValidators.get('prefill_task_design')({ mode: 'update_draft', draftId, revision: 2, changes: {} }), true);
  assert.equal(validators.get('preview_course_release')({ draftId, revision: 2, deadlineAt: null }), true);
});

test('a saved prefill has a stable receipt and cannot overwrite a newer revision draft', async () => {
  const taskId = randomUUID(), releaseId = randomUUID(), prefillId = randomUUID();
  let draft = null, saved = null, revisionRequestId, saveRequestId;
  const calls = [];
  const prefill = { prefillId, target: { kind: 'release', taskId, releaseId }, before: base.fields,
    fields: { ...base.fields, requirements: '先预测再验证' } };
  const tool = createTaskDesignSaveTool(async command => {
    calls.push(command.action);
    if (command.action === 'draftSaveResult') return command.requestId === saveRequestId ? saved : null;
    if (command.action === 'releaseDesign') return {
      taskId, currentReleaseId: releaseId, versions: [], draft, selected: {
        taskId, releaseId, publishedAt: base.updatedAt, isCurrent: true, fields: base.fields, settings: { scope: 'course' },
      },
    };
    if (command.action === 'revise') {
      revisionRequestId = command.requestId;
      return { ...base, taskId, baseReleaseId: releaseId, revision: 1 };
    }
    assert.equal(command.action, 'save');
    saveRequestId = command.requestId;
    return saved = { ...base, taskId, baseReleaseId: releaseId, revision: 2, fields: command.fields };
  }, undefined, undefined, undefined, undefined, [], async id => id === prefillId ? prefill : undefined);
  const save = () => tool.execute({ toolCallId: randomUUID(), input: { mode: 'apply_prefill', prefillId } }, context);
  draft = { ...base, taskId, baseReleaseId: releaseId, fields: { ...base.fields, title: '老师刚改过标题' } };
  assert.equal((await save()).data.reason, 'conflict');
  assert.deepEqual(calls, ['draftSaveResult', 'releaseDesign', 'draftSaveResult']);
  draft = null;
  assert.equal((await save()).data.status, 'saved');
  assert.notEqual(revisionRequestId, saveRequestId);
  assert.equal(saved.fields.requirements, '先预测再验证');
  assert.equal((await save()).data.recovered, true);
  assert.equal(calls.filter(action => action === 'save').length, 1);
});

test('applying a new-task prefill with an attachment recovers the form save', async () => {
  const prefillId = randomUUID(), sessionId = randomUUID(), digest = 'a'.repeat(64);
  const prefill = { prefillId, before: base.fields, fields: base.fields,
    attachments: [{ name: '实验要求.pdf', reference: { kind: 'pdf', scope: { kind: 'session', sessionId },
      objectId: randomUUID(), requestId: randomUUID(), version: digest, sha256: digest } }] };
  const tool = createTaskDesignSaveTool(async command => {
    assert.deepEqual(command, { action: 'draftSaveResult', requestId: prefillId });
    return base;
  }, undefined, undefined, undefined, undefined, [], async () => prefill);
  const result = await tool.execute({ toolCallId: randomUUID(), input: { mode: 'apply_prefill', prefillId } }, context);
  assert.equal(result.data.recovered, true);
  assert.equal(result.data.draftId, draftId);
});

test('an excerpt supplies context while a changed whole field still prevents an automatic save', () => {
  const before = { ...base.fields, requirements: '提交预测并解释结果' };
  const proposed = { ...before, requirements: '提交预测、证据和解释' };
  const compare = workingFields => compareTeacherDraftSave(before, before, proposed, workingFields).conflicts;
  assert.deepEqual(compare([{ field: 'requirements', text: '解释结果', excerpt: true }]), []);
  assert.deepEqual(compare([{ field: 'requirements', text: '提交预测' }]), ['requirements']);
  assert.deepEqual(compare([{ field: 'requirements', text: '' }]), ['requirements']);
});

test('task design applies only requested fields and saves with the expected revision', async () => {
  const calls = [];
  const tool = createTaskDesignSaveTool(async command => {
    if (command.action === 'draftSaveResult') return null;
    calls.push(command);
    if (command.action === 'read') return base;
    return { ...base, fields: command.fields, revision: 3 };
  });
  const result = await tool.execute({ toolCallId: randomUUID(), input: {
    mode: 'update_draft', draftId, revision: 2, changes: { checklist: [{ itemId, text: '先预测后解释' }] },
  } }, context);
  assert.equal(result.outcome, 'success');
  assert.equal(result.data.revision, 3);
  assert.deepEqual(calls.map(call => call.action), ['read', 'save']);
  assert.equal(calls[1].revision, 2);
  assert.deepEqual(calls[1].fields.checklist, [{ itemId, text: '先预测后解释' }]);
  assert.deepEqual(calls[1].fields.objectives, ['先预测后解释']);
  assert.deepEqual(calls[1].fields.publicMaterials, base.fields.publicMaterials);
  assert.equal(calls[1].fields.assessment, base.fields.assessment);
});

test('task design refuses a stale write and never publishes', async () => {
  const calls = [];
  const tool = createTaskDesignSaveTool(async command => {
    if (command.action === 'draftSaveResult') return null;
    calls.push(command);
    if (command.action === 'read') return base;
    throw new StorageError('conflict');
  });
  const result = await tool.execute({ toolCallId: randomUUID(), input: {
    mode: 'update_draft', draftId, revision: 2, changes: { title: '调整标题' },
  } }, context);
  assert.equal(result.outcome, 'success');
  assert.equal(result.data.status, 'prefilled');
  const publish = await tool.execute({ toolCallId: randomUUID(), input: { mode: 'confirm', draftId } }, context);
  assert.equal(publish.outcome, 'error');
  assert.deepEqual(calls.map(call => call.action), ['read', 'save']);
});

test('task design reads a persisted review after an uncertain response', async () => {
  let receipt, submitted;
  const tool = createTaskDesignSaveTool(async command => {
    if (command.action === 'draftSaveResult') return receipt ?? null;
    if (command.action === 'read') return base;
    assert.equal(command.action, 'save');
    submitted = command;
    receipt = { status: 'prefilled', prefillId: command.merge.prefillId, courseId, before: base.fields,
      target: { kind: 'draft', draftId, revision: 3 }, conflicts: ['requirements'], fields: command.fields };
    throw new StorageError('unavailable');
  }, undefined, undefined, undefined, undefined, [], undefined, [{ field: 'requirements', text: '教师在表单填写的要求' }]);
  const call = { toolCallId: randomUUID(), input: { mode: 'update_draft', draftId, revision: 2,
    changes: { title: 'Agent 标题', requirements: 'Agent 要求' } } };
  const pendingReview = await tool.execute(call, context);
  assert.deepEqual(pendingReview.data, receipt);
  assert.deepEqual(submitted.merge.workingFields, [{ field: 'requirements', text: '教师在表单填写的要求' }]);
  assert.deepEqual((await tool.execute(call, context)).data, receipt);
  const resultTool = createTeacherCourseTools({}, undefined, async command => {
    assert.equal(command.action, 'draftSaveResult');
    assert.equal(command.requestId, submitted.requestId);
    return receipt;
  }).find(item => item.definition.name === 'read_course_task');
  assert.deepEqual((await resultTool.execute({ toolCallId: randomUUID(), input: {
    mode: 'save_result', requestId: submitted.requestId,
  } }, context)).data, receipt);
});

test('independent checklist text changes preserve stable row identities and structural collisions are reviewed', () => {
  const one = { itemId: randomUUID(), text: '预测' }, two = { itemId: randomUUID(), text: '验证' };
  const before = { ...base.fields, checklist: [one, two] };
  const latest = { ...before, checklist: [{ ...one, text: '教师调整预测' }, two] };
  const proposed = { ...before, checklist: [one, { ...two, text: 'Agent 调整验证' }] };
  assert.deepEqual(mergeTaskDesign(before, latest, proposed).fields.objectives, ['教师调整预测', 'Agent 调整验证']);
  assert.deepEqual(mergeTaskDesign(before, latest, { ...proposed, checklist: [two] }).conflicts, ['checklist']);
  assert.deepEqual(mergeTaskDesign(before, latest, { ...proposed, checklist: [one] }).fields.objectives, ['教师调整预测']);
  assert.deepEqual(mergeTaskDesign(before, latest, { ...proposed, checklist: [{ ...two, text: 'Agent 调整验证' }, one] }).fields.objectives,
    ['Agent 调整验证', '教师调整预测']);
});

test('an update to the published head uses the revision draft and rejects historical releases', async () => {
  const taskId = randomUUID(), releaseId = randomUUID();
  const calls = [];
  const draft = { ...base, taskId, baseReleaseId: releaseId, revision: 1 };
  let existing = null;
  const tool = createTaskDesignSaveTool(async command => {
    if (command.action === 'draftSaveResult') return null;
    calls.push(command);
    if (command.action === 'releaseDesign') return {
      taskId, currentReleaseId: releaseId, versions: [], draft: existing,
      selected: { taskId, releaseId, publishedAt: base.updatedAt, isCurrent: true, fields: base.fields, settings: { scope: 'course' } },
    };
    if (command.action === 'revise') return draft;
    return { ...draft, revision: 2, fields: command.fields };
  });
  const input = { mode: 'update_release', taskId, releaseId, changes: { title: '更新教学任务' } };
  const result = await tool.execute({ toolCallId: randomUUID(), input }, context);
  assert.equal(result.outcome, 'success');
  assert.equal(result.data.taskId, taskId);
  assert.equal(calls[2].revision, 1);
  assert.deepEqual(calls.map(call => call.action), ['releaseDesign', 'revise', 'save']);
  const outdated = await tool.execute({ toolCallId: randomUUID(), input: { ...input, releaseId: randomUUID() } }, context);
  assert.equal(outdated.outcome, 'error');
  assert.deepEqual(calls.map(call => call.action), ['releaseDesign', 'revise', 'save', 'releaseDesign']);
  existing = { ...draft, revision: 4 };
  const updated = await tool.execute({ toolCallId: randomUUID(), input }, context);
  assert.equal(updated.outcome, 'success');
  assert.deepEqual(calls.slice(-2).map(call => call.action), ['releaseDesign', 'save']);
  assert.equal(calls.at(-1).revision, 4);
});

test('title-only savings preserve legacy objectives and recover committed writes by request', async () => {
  const legacy = { ...base, fields: { ...base.fields, checklist: undefined, objectives: ['解释现象', ''] } };
  let saved, expectedRequest, writeCount = 0;
  const tool = createTaskDesignSaveTool(async command => {
    if (command.action === 'draftSaveResult') return command.requestId === expectedRequest ? saved : null;
    if (command.action === 'read') return legacy;
    writeCount++;
    assert.equal(command.action, 'save');
    expectedRequest = command.requestId;
    saved = { ...legacy, fields: command.fields, revision: 3 };
    throw new StorageError('unavailable');
  });
  const call = { toolCallId: randomUUID(), input: { mode: 'update_draft', draftId, revision: 2, changes: { title: '改标题' } } };
  const recovered = await tool.execute(call, context);
  assert.equal(recovered.data.recovered, true);
  assert.equal(recovered.data.requestId, expectedRequest);
  assert.equal(saved.fields.checklist, undefined);
  assert.deepEqual(saved.fields.objectives, legacy.fields.objectives);
  assert.deepEqual(await tool.execute(call, context), recovered);
  assert.equal(writeCount, 1);
});

test('new task prepares library material before creating a single complete draft', async () => {
  const material = { title: '讲义', text: '可公开内容', sourceLibraryItemId: itemId, sourceLibraryVersion: 1 };
  const calls = [];
  let available = false;
  const tool = createTaskDesignSaveTool(async command => {
    if (command.action === 'draftSaveResult') return null;
    calls.push(command);
    return { ...base, revision: 1, fields: command.fields };
  }, async command => {
    assert.equal(command.action, 'selectForNewDraft');
    if (!available) throw new StorageError('missing');
    return { itemId, version: 1, material };
  });
  const input = { mode: 'create', changes: { title: '新任务', addMaterials: [{ itemId, version: 1 }] } };
  assert.equal((await tool.execute({ toolCallId: randomUUID(), input }, context)).outcome, 'error');
  assert.deepEqual(calls, []);
  available = true;
  assert.equal((await tool.execute({ toolCallId: randomUUID(), input }, context)).outcome, 'success');
  assert.deepEqual(calls.map(call => call.action), ['create']);
  assert.equal(calls[0].fields.title, '新任务');
  assert.deepEqual(calls[0].fields.publicMaterials, [material]);
});

test('course tools return the original save receipt and the student-visible preview summary', async () => {
  const requestId = randomUUID();
  const tools = createTeacherCourseTools({}, undefined, async command => {
    if (command.action === 'draftSaveResult') {
      assert.equal(command.requestId, requestId);
      return base;
    }
    if (command.action === 'read') return base;
    assert.equal(command.action, 'preview');
    return { draftId, revision: 2, requestId, previewId: randomUUID(), candidateReleaseId: randomUUID(),
      scope: 'course', fields: base.fields, blocking: [], visibleMaterialTitles: ['讲义'] };
  });
  const execute = (name, input) => tools.find(tool => tool.definition.name === name)
    .execute({ toolCallId: randomUUID(), input }, context);
  const saved = await execute('read_course_task', { mode: 'save_result', requestId });
  assert.deepEqual(saved.data, { status: 'saved', requestId, draftId, revision: 2, courseId, title: base.fields.title });
  const preview = await execute('preview_course_release', { draftId, revision: 2 });
  assert.equal(preview.data.summary.text, base.fields.summary);
  assert.deepEqual(preview.data.visibleMaterialTitles, ['讲义']);
});
