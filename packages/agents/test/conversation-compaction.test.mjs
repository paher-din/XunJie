import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConversationCompaction } from '../dist/capabilities/context-compaction/conversation.js';

const compaction = createConversationCompaction({ policy: { recentTokens: 1 } });
const sourceFor = scene => compaction.select([
  { id: `${scene}:request`, turnId: 'old', version: 1, role: 'user', text: '请比较固定版本，尚未同意保存。' },
  { id: `${scene}:receipt`, turnId: 'old', version: 1, role: 'user', kind: 'tool-result',
    text: '请求已受理，效果未知。', sources: [{ sourceId: 'fixed:v2', label: '固定附件第二版',
      source: { kind: 'personal-material', objectId: 'fixed', version: 2, sha256: 'a'.repeat(64) } }] },
  { id: `${scene}:latest`, turnId: 'new', version: 1, role: 'user', text: '这是新问题。' },
], [{ id: 'rules', content: { version: 5 } }]);

const responseFor = source => ({ version: 1, sourceDigest: source.sourceDigest, retainedDigest: source.retainedDigest,
  retainedIds: source.sourceVersions.retainedIds, facts: [], inferences: [], contradictions: [],
  unknowns: [{ text: '请求仅受理，效果尚未核实。', sources: [source.messages[1].id] }],
  unfinished: [{ text: '用户未同意保存，待用户明确回应。', sources: [source.messages[0].id] }] });

test('三场景共用摘要合同，固定来源与近期输入各留在原区间', () => {
  for (const scene of ['student-assistant', 'workspace-assistant', 'teacher-assistant']) {
    const source = sourceFor(scene);
    const prompt = compaction.provider.prompt(source);
    const payload = JSON.parse(prompt.text);
    assert.equal(compaction.provider.version, 2);
    assert.deepEqual(payload.messages, source.messages);
    assert.deepEqual(payload.messages[1].sources[0].source, source.messages[1].sources[0].source);
    assert.equal(payload.messages.some(item => item.id.endsWith(':latest')), false);
    assert.deepEqual(source.remainder.map(item => item.id), [`${scene}:latest`]);
    assert.deepEqual(compaction.provider.parse(JSON.stringify(responseFor(source)), source), responseFor(source));
  }
});

test('摘要拒绝其他会话的来源、伪造证据和遗漏的保留规则', () => {
  const source = sourceFor('teacher-assistant');
  const reply = responseFor(source);
  for (const invalid of [
    { ...reply, sourceDigest: sourceFor('student-assistant').sourceDigest },
    { ...reply, retainedDigest: 'b'.repeat(64) },
    { ...reply, retainedIds: [] },
    { ...reply, facts: [{ text: '教师已发布。', sources: ['unread-source'] }] },
  ]) assert.throws(() => compaction.provider.parse(JSON.stringify(invalid), source), /identity-conflict/);
});
