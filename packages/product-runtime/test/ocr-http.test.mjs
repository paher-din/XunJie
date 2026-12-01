import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { StorageError } from '@xunjie/storage';
import { createLearningEntry } from '../dist/learning-http/index.js';

test('OCR requests are scoped to an authorized workspace on the writable device and never forwarded', async t => {
  const personal = { kind: 'personal', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
  const school = { ...personal, kind: 'school', environmentId: randomUUID(), principalId: randomUUID() };
  const space = 'school:' + randomUUID(), namespace = randomUUID(), activityId = randomUUID();
  let profile = 'local', readOnly = false, count = 0, subjectMismatch = false;
  const subject = who => [who.environmentId, who.spaceId, who.principalId].join('.');
  const handler = createServer((req, res) => { void route(req, res); });
  await new Promise(resolve => handler.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { handler.close(resolve); handler.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + handler.address().port;
  const route = createLearningEntry({
    environment: { get profile() { return profile; }, environmentId: personal.environmentId, clientNamespace: namespace, services: [{ endpoint: base }] },
    readOnly: async () => readOnly, target: {}, administratorToken: '', spaces: {
      personal: async () => personal, bindMember: async () => {},
      authenticate: async token => { if (token !== 'student-session') throw new StorageError('forbidden'); return school; },
    }, client: { list: async () => [{ key: space, identity: school }], forward() { assert.fail('OCR was forwarded'); } },
    deviceOcr: { installer: { prepare() { count++; }, status: async () => ({ phase: 'idle' }) },
      async openActivity(who, id) { if (id !== activityId) throw new StorageError('forbidden');
        return { identity: subjectMismatch ? school : who }; } },
  });
  const post = (key, who, extra = {}, id = activityId) => fetch(base + '/api/learning/ocr/prepare', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-xj-space': key, 'x-xj-namespace': namespace,
      'x-xj-expected-subject': subject(who), ...extra }, body: JSON.stringify({ activityId: id }),
  });
  assert.equal((await post('personal', personal)).status, 202);
  assert.equal((await post(space, school)).status, 202);
  assert.equal((await post('school', school, { cookie: 'xj_' + personal.environmentId.replaceAll('-', '') + '=student-session' })).status, 202);
  assert.equal((await post('school', school)).status, 403);
  for (const headers of [{ 'x-xj-namespace': 'old' }, { 'x-xj-expected-subject': subject(school) },
    { 'x-xj-teacher-agent': '1' }, { authorization: 'Bearer untrusted' }, { origin: 'https://outside.example' }])
    assert.equal((await post('personal', personal, headers)).status, 403);
  assert.equal((await post('personal', personal, {}, randomUUID())).status, 403);
  assert.equal((await post('school:' + randomUUID(), school)).status, 403);
  subjectMismatch = true; assert.equal((await post('personal', personal)).status, 403); subjectMismatch = false;
  readOnly = true; assert.notEqual((await post('personal', personal)).status, 202); readOnly = false;
  profile = 'school'; assert.equal((await post('personal', personal)).status, 403);
  assert.equal(count, 3);
});
