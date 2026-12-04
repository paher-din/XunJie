import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { StorageError } from '@xunjie/storage';
import { createTaskDesignSaveTool } from '../dist/teacher-assistant/task-design-tool.js';
import { createTeacherCourseTools } from '../dist/teacher-assistant/course-tools.js';
import { toolValidators } from '../../model-gateway/dist/chat-native.js';

const draftId = randomUUID(), courseId = randomUUID(), itemId = randomUUID();
const base = {
  draftId, courseId, revision: 2, updatedAt: new Date().toISOString(),
  fields: { title: '进位观察', summary: '观察任务', objectives: ['解释现象'], requirements: '提交预测',
    checklist: [{ itemId, text: '解释现象' }], publicMaterials: [{ title: '讲义', url: 'https://example.org/lesson' }],
    assessment: '保留说明', helpPolicy: { version: 1, scope: 'course', questions: 'allowed', answers: 'full' } },
};
const context = { assertActive: async () => {} };

test('teacher task tools satisfy the native model gateway schema contract', () => {
  const design = async () => {};
  const definitions = [...createTeacherCourseTools({}, undefined, design), createTaskDesignSaveTool(design)]
    .map(tool => tool.definition);
  const validators = toolValidators(definitions);
  assert.equal(validators.get('save_task_design')({ mode: 'create', changes: { title: '进位任务' } }), true);
  assert.equal(validators.get('preview_course_release')({ draftId, revision: 2, deadlineAt: null }), true);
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
  assert.equal(result.outcome, 'error');
  assert.equal(result.data.reason, 'conflict');
  const publish = await tool.execute({ toolCallId: randomUUID(), input: { mode: 'confirm', draftId } }, context);
  assert.equal(publish.outcome, 'error');
  assert.deepEqual(calls.map(call => call.action), ['read', 'save']);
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
