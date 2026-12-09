import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { StorageError } from '@xunjie/storage';
import { toolMaterial } from '@xunjie/agent-runtime/context';
import { createTeacherAssistant } from '../dist/teacher-assistant/index.js';
import { createConversationCompaction } from '../dist/index.js';

const sessionId = randomUUID();
const turnId = randomUUID();
const originId = randomUUID();
const attachment = { kind: 'personal-material', scope: { kind: 'session', sessionId },
  objectId: randomUUID(), requestId: randomUUID(), version: 2, sha256: 'a'.repeat(64) };
const skill = { skillId: randomUUID(), version: 1 };
const skillDigest = 'b'.repeat(64);
const target = { kind: 'draft', draftId: randomUUID(), revision: 1 };
const image = { imageId: randomUUID(), version: 1, sha256: 'c'.repeat(64), name: '板书' };
const input = { sessionId, turnId, inputIds: [originId], sessionState: {},
  originInput: { inputId: originId, text: '根据选中的依据备课', context: {
    teacherTarget: target, teacherSkills: [skill], materials: [attachment], messageImages: [image],
  } } };
const plainInput = { ...input, originInput: { inputId: randomUUID(), text: '继续讨论', context: {} } };
const publicSource = { sourceId: 'course-receipt', label: '发布任务', source: { kind: 'teacher-course-task' } };

function makeScene({ available = () => true, documentOutcome = 'success', verifyAttachment } = {}) {
  return createTeacherAssistant({ course: {}, canSaveAttachmentEvidence: false,
    verifyAttachment,
    documents: () => [{
      definition: { name: 'read_personal_material' },
      supportsBackground: false,
      async execute() {
        return { kind: 'completed', outcome: documentOutcome, summary: '附件原文',
          data: { source: { kind: 'personal-material', scope: attachment.scope, materialId: attachment.objectId,
            version: attachment.version, sha256: attachment.sha256 } } };
      },
    }],
    skills: { owner: { environmentId: randomUUID(), serviceId: randomUUID(), version: 1 },
      scope: () => ({ resolveSession: async () => ({ catalog: available()
        ? [{ ...skill, selected: true, digest: skillDigest, name: '教学检查', description: '检查教学证据' }] : [] }) }),
    },
  });
}

const entry = (id, sources, extra) => ({ id, version: 1, turnId, role: 'assistant', text: id, sources, ...extra });

test('教师提示词稳定，受限资料和任务目标变化只更新事实与历史范围', async () => {
  const scene = makeScene();
  const first = await scene.context(input);
  const latest = await scene.context(plainInput);
  const updatedDraft = await scene.context({ ...input, originInput: { ...input.originInput,
    context: { ...input.originInput.context, teacherTarget: { ...target, revision: 2 } } } });

  assert.equal(first.system, latest.system);
  assert.equal(first.system, updatedDraft.system);
  assert.deepEqual(first.facts.teacherTarget, target);
  assert.deepEqual(first.facts.teacherSkills, { available: [{ ...skill, name: '教学检查', description: '检查教学证据' }] });
  assert.equal(first.facts.canSaveAttachmentEvidence, false);
  assert.deepEqual(first.materials.map(item => item.source.kind), ['personal-material', 'teacher-image']);
  assert.deepEqual(latest.facts.teacherSkills, { available: [{ ...skill, name: '教学检查', description: '检查教学证据' }] });
  assert.deepEqual(latest.materials, []);
  assert.ok(first.historyScope);
  assert.ok(latest.historyScope);
  assert.notEqual(latest.historyScope, first.historyScope);
  assert.notEqual(first.historyScope, updatedDraft.historyScope);
  assert.equal(scene.compaction.provider.id, createConversationCompaction().provider.id);
  assert.equal(createTeacherAssistant({ course: {}, compaction: false }).compaction, undefined);
});

test('教师更换本条消息后移除旧附件和 Skill 的工具反馈、派生正文、摘要及原生回执', async () => {
  const scene = makeScene();
  const [material, imageMaterial] = (await scene.context(input)).materials;
  const doc = (await scene.tools(input)).find(tool => tool.definition.name === 'read_personal_material');
  const result = await doc.execute({}, {});
  const [receipt] = toolMaterial({ toolCallId: randomUUID(), nativeCallId: 'read-one', name: doc.definition.name,
    state: 'closed', result });
  const skillReceipt = { sourceId: 'skill-receipt', label: '教学检查', source: { kind: 'tool-call', toolName: 'skill_load',
    source: { kind: 'teacher-skill', inputId: originId, ...skill, packageDigest: skillDigest } } };
  const history = [
    entry('普通教学讨论', [publicSource]),
    entry('附件读取', [receipt], { toolName: doc.definition.name, toolOutcome: 'success' }),
    entry('由附件和课程共同得出的正文', [publicSource, receipt]),
    entry('由附件挂载和旧 Skill 得出的摘要', [material, skillReceipt], { kind: 'history-summary' }),
    entry('由图片得出的正文', [imageMaterial]),
    entry('原生回执', [skillReceipt], { text: '' }),
  ];
  assert.deepEqual(await scene.authorizeHistory(input, history), history);
  assert.deepEqual(await scene.authorizeHistory(plainInput, history), [history[0]]);
  const reattached = { ...input, originInput: { ...input.originInput, inputId: randomUUID() } };
  assert.deepEqual(await scene.authorizeHistory(reattached, history), [history[0]]);
});

test('教师选中的 Skill 被撤回或替换后，即使输入没变也移除派生正文', async () => {
  let available = true;
  const scene = makeScene({ available: () => available });
  const earlier = await scene.context(input);
  const sourceFor = packageDigest => ({ sourceId: 'skill-receipt', label: '教学检查', source: {
    kind: 'tool-call', toolName: 'skill_read', source: { kind: 'teacher-skill', inputId: originId, ...skill,
      ...(packageDigest ? { packageDigest } : {}) },
  } });
  const good = entry('根据已选 Skill 的建议', [sourceFor(skillDigest), publicSource]);
  const changed = entry('根据其他包的建议', [sourceFor('a'.repeat(64)), publicSource]);
  const unverified = entry('没有固定包摘要的旧建议', [sourceFor()]);
  assert.deepEqual(await scene.authorizeHistory(input, [good, changed, unverified]), [good]);
  available = false;
  const revoked = await scene.context(input);
  assert.deepEqual(revoked.facts.teacherSkills, { unavailable: [skill] });
  assert.notEqual(revoked.historyScope, earlier.historyScope);
  assert.deepEqual(await scene.authorizeHistory(input, [good]), []);
});

test('教师附件被持有方撤回后，固定引用和已读派生正文都从上下文移除', async () => {
  let granted = true;
  const scene = makeScene({ async verifyAttachment(ref) {
    assert.deepEqual(ref, attachment);
    if (!granted) throw new StorageError('forbidden');
  } });
  const context = await scene.context(input);
  const [material] = context.materials;
  const reply = entry('已读附件后的正文', [publicSource, material]);
  assert.deepEqual(await scene.authorizeHistory(input, [reply]), [reply]);
  granted = false;
  const revoked = await scene.context(input);
  assert.notEqual(revoked.historyScope, context.historyScope);
  assert.equal(revoked.facts.unavailableAttachments, true);
  assert.ok(!revoked.materials.some(item => item.source.kind === 'personal-material'));
  assert.ok(!(await scene.tools(input)).some(tool => tool.definition.name === 'read_personal_material'));
  assert.deepEqual(await scene.authorizeHistory(input, [reply]), []);
});

test('同一消息的附件版本或图片摘要改变后，移除依赖旧证据的正文和摘要', async () => {
  const scene = makeScene();
  const [material, imageMaterial] = (await scene.context(input)).materials;
  const history = [entry('附件推断', [material]), entry('图片推断', [imageMaterial]),
    entry('混合摘要', [material, publicSource], { kind: 'history-summary' }), entry('课程讨论', [publicSource])];
  const replaced = { ...input, originInput: { ...input.originInput, context: { ...input.originInput.context,
    materials: [{ ...attachment, version: 3, sha256: 'd'.repeat(64) }],
    messageImages: [{ ...image, sha256: 'e'.repeat(64) }],
  } } };
  assert.deepEqual(await scene.authorizeHistory(replaced, history), [history[3]]);
  const changed = await scene.context(replaced), original = await scene.context(input);
  assert.notEqual(changed.historyScope, original.historyScope);
  assert.notEqual(changed.materials[0].sourceId, original.materials[0].sourceId);
  assert.notEqual(changed.materials[1].sourceId, original.materials[1].sourceId);
  const reattached = await scene.context({ ...input, originInput: { ...input.originInput, inputId: randomUUID() } });
  assert.notEqual(reattached.materials[0].sourceId, original.materials[0].sourceId);
  assert.notEqual(reattached.materials[1].sourceId, original.materials[1].sourceId);
});

test('带部分附件来源的失败回包仍绑定原消息，不改变工具的失败状态', async () => {
  const scene = makeScene({ documentOutcome: 'error' });
  const tool = (await scene.tools(input)).find(item => item.definition.name === 'read_personal_material');
  const result = await tool.execute({}, {});
  assert.equal(result.outcome, 'error');
  assert.equal(result.summary, '附件原文');
  assert.equal(result.data.source.teacherAttachmentInputId, originId);
  const history = [entry('部分来源派生的答复', [{ sourceId: 'partial', label: '附件读取失败', source: {
    kind: 'tool-call', toolName: tool.definition.name, source: result.data.source,
  } }])];
  assert.deepEqual(await scene.authorizeHistory(input, history), history);
  assert.deepEqual(await scene.authorizeHistory(plainInput, history), []);
});

test('多 Skill 回执分别按各自固定包校验；撤回一个不保留混合摘要', async () => {
  const secondSkill = { skillId: randomUUID(), version: 2 };
  const secondDigest = 'f'.repeat(64);
  let catalog = [{ ...skill, selected: true, digest: skillDigest, name: '证据检查', description: '核对证据链' },
    { ...secondSkill, selected: true, digest: secondDigest, name: '教学步骤', description: '安排教学步骤' }];
  const scene = createTeacherAssistant({ course: {}, skills: {
    owner: { environmentId: randomUUID(), serviceId: randomUUID(), version: 1 },
    scope: () => ({ resolveSession: async () => ({ catalog }) }),
  } });
  const selected = { ...input, originInput: { ...input.originInput,
    context: { teacherSkills: [skill, secondSkill] } } };
  const sourceFor = (ref, packageDigest) => ({ sourceId: ref.skillId, label: 'Skill',
    source: { kind: 'teacher-skill', inputId: originId, ...ref, packageDigest } });
  const first = sourceFor(skill, skillDigest), second = sourceFor(secondSkill, secondDigest);
  const history = [entry('第一个 Skill 建议', [first]), entry('第二个 Skill 建议', [second]),
    entry('混合摘要', [first, second], { kind: 'history-summary' }),
    entry('错配包摘要', [sourceFor(secondSkill, skillDigest)])];
  assert.deepEqual(await scene.authorizeHistory(selected, history), history.slice(0, 3));
  catalog = catalog.slice(0, 1);
  const context = await scene.context(selected);
  assert.deepEqual(context.facts.teacherSkills.available, [{ ...skill, name: '证据检查', description: '核对证据链' }]);
  assert.deepEqual(context.facts.teacherSkills.unavailable, [secondSkill]);
  assert.deepEqual(await scene.authorizeHistory(selected, history), [history[0]]);
});

test('附件目录回执按当前固定对象、版本、摘要和会话重核，旧工具回包不跨 Turn', async () => {
  const scene = makeScene();
  const reference = { kind: attachment.kind, scope: attachment.scope, objectId: attachment.objectId,
    version: String(attachment.version), sha256: attachment.sha256 };
  const [receipt] = toolMaterial({ toolCallId: randomUUID(), nativeCallId: 'list-one', name: 'list_materials',
    state: 'closed', result: { kind: 'completed', outcome: 'success', summary: '目录', data: { items: [{ reference }] } } });
  const history = [entry('当前目录工具回包', [receipt], { toolName: 'list_materials', toolOutcome: 'success' }),
    entry('目录派生的答复', [receipt])];
  assert.deepEqual(await scene.authorizeHistory(input, history), history);
  assert.deepEqual(await scene.authorizeHistory(plainInput, history), []);
  const removed = { ...input, originInput: { ...input.originInput, context: { materials: [{
    ...attachment, sha256: 'd'.repeat(64),
  }] } } };
  assert.deepEqual(await scene.authorizeHistory(removed, history), []);
  assert.deepEqual(await scene.authorizeHistory({ ...input, sessionId: randomUUID() }, history), []);
  assert.deepEqual(await scene.authorizeHistory({ ...input, turnId: randomUUID() }, [history[0]]), []);
});

test('Skill 持有方暂不可用时报告不可用事实，继续普通教师讨论并移除旧 Skill 依据', async () => {
  const scene = makeScene({ available: () => { throw new StorageError('unavailable'); } });
  const context = await scene.context(input);
  assert.deepEqual(context.facts.teacherSkills, { unavailable: [skill] });
  assert.equal((await scene.tools(input)).some(tool => tool.definition.name === 'skill_load'), false);
  const history = [entry('普通教学讨论', [publicSource]), entry('旧 Skill 建议', [{ sourceId: 'skill', label: 'Skill',
    source: { kind: 'teacher-skill', inputId: originId, ...skill, packageDigest: skillDigest } }])];
  assert.deepEqual(await scene.authorizeHistory(input, history), [history[0]]);
});
