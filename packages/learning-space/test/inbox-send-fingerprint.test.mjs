import assert from 'node:assert/strict';
import test from 'node:test';
import { inboxSendFingerprint } from '../dist/courses/inbox.js';

const course = '11111111-1111-4111-8111-111111111111';
const person = '22222222-2222-4222-8222-222222222222';

test('短消息指纹保留正文，超过存储上限的正文改成定长摘要', () => {
  const short = '收到';
  assert.equal(inboxSendFingerprint('student', course, person, short), `inbox-send:student:${course}:${person}:${short}`);
  const atLimit = '字'.repeat(107);
  const kept = inboxSendFingerprint('student', course, person, atLimit);
  assert.equal(kept.length, 200);
  assert.equal(kept.endsWith(atLimit), true);
  const over = '字'.repeat(108);
  const digested = inboxSendFingerprint('student', course, person, over);
  assert.ok(digested.length <= 200);
  assert.equal(digested.includes(over), false);
  assert.equal(digested, inboxSendFingerprint('student', course, person, over));
  assert.notEqual(digested, inboxSendFingerprint('student', course, person, `${over}啊`));
});
