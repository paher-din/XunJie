import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createStudentAssistant } from '../dist/index.js';

test('主页重新授权时，同一固定实验的状态回执不能授权旧结果正文', async () => {
  const identity = { kind: 'personal', name: '学生', environmentId: randomUUID(),
    spaceId: randomUUID(), principalId: randomUUID() };
  const scene = createStudentAssistant({ learning: { localPersonalIdentity: identity,
    localLearningTarget: { environmentId: identity.environmentId, serviceId: randomUUID(), version: 1 },
    async historySource(_identity, _sessionId, source) { return source.statusOnly === true; } } });
  const input = { identity, sessionId: randomUUID(), turnId: randomUUID(), stepId: randomUUID(),
    inputIds: [], inputs: [], sessionState: {} };
  const entry = (id, statusOnly) => ({ id, version: 1, role: 'user', text: id,
    sources: [{ sourceId: 'fixed-experiment', label: 'ALU', source: { kind: 'experiment-reference', statusOnly } }] });
  const projected = await scene.authorizeHistory(input, [entry('状态', true), entry('旧结果', false)]);
  assert.equal(projected.some(item => item.id === '状态'), true);
  assert.equal(projected.some(item => item.id === '旧结果'), false);
});

test('主页时钟、按步选择的 Skill 与固定材料进入当轮资料，系统提示词保持稳定', async () => {
  const identity = { kind: 'personal', name: '学生', environmentId: randomUUID(),
    spaceId: randomUUID(), principalId: randomUUID() };
  const sessionId = randomUUID(), inputId = randomUUID();
  const scene = createStudentAssistant({ contextExtension: async input =>
    input.inputIds.length ? '本轮固定 Skill：练习复盘' : undefined });
  const input = { identity, sessionId, turnId: randomUUID(), stepId: randomUUID(), inputIds: [], sessionState: {} };
  const bare = await scene.context(input);
  const pdf = { kind: 'pdf', objectId: randomUUID(), requestId: randomUUID(), scope: { kind: 'session', sessionId },
    version: 'a'.repeat(64), sha256: 'a'.repeat(64) };
  const withMaterial = await scene.context({ ...input, inputIds: [inputId], inputs: [{ inputId, text: '看资料',
    context: { materials: [pdf] } }] });

  assert.equal(withMaterial.system, bare.system);
  assert.equal(withMaterial.facts.selectedSkills, '本轮固定 Skill：练习复盘');
  assert.equal(bare.facts.selectedSkills, undefined);
  assert.deepEqual(Object.keys(withMaterial.facts.currentChinaTime), ['date', 'time', 'timeZone']);
  assert.match(withMaterial.facts.currentChinaTime.time, /^\d{2}:\d{2}$/);
  assert.equal(withMaterial.facts.currentChinaTime.timeZone, 'Asia/Shanghai');
  assert.equal(withMaterial.materials[0].readState, 'reference-only');
  assert.deepEqual(withMaterial.materials[0].reader, { tool: 'read_pdf',
    fixedArguments: { documentId: pdf.objectId, sha256: pdf.sha256 } });
  assert.equal(withMaterial.materials[0].citationAllowed, false);
});

test('同一附件的不同消息授权和固定版本不能在摘要来源集合中互相覆盖', async () => {
  const scene = createStudentAssistant({});
  const inputId = randomUUID(), otherId = randomUUID();
  const sessionId = randomUUID();
  const attachment = { kind: 'personal-material', objectId: randomUUID(), requestId: randomUUID(),
    scope: { kind: 'session', sessionId }, version: 1, sha256: 'a'.repeat(64) };
  const input = { sessionId, inputIds: [inputId, otherId], inputs: [
    { inputId, text: '先看第一版', context: { materials: [attachment] } },
    { inputId: otherId, text: '再看第二版', context: { materials: [{ ...attachment, version: 2 }] } },
  ] };
  const { materials } = await scene.context(input);
  assert.equal(materials.length, 2);
  assert.equal(new Set(materials.map(item => item.sourceId)).size, 2);
  assert.deepEqual(materials.map(item => item.version), ['1', '2']);
  const reattached = await scene.context({ ...input, inputs: input.inputs.map(item => ({
    ...item, context: { materials: [attachment] },
  })) });
  assert.equal(new Set(reattached.materials.map(item => item.sourceId)).size, 2);
  assert.equal((await scene.context(input)).materials[0].sourceId, materials[0].sourceId);
});
