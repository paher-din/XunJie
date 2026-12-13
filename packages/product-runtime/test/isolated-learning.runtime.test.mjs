import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { openProductRuntime, openRecoveredStorage, restoreProductRecovery } from '@xunjie/product-runtime';
import { createSavedCourseOriginals, learningMigrations } from '@xunjie/learning-space/learning-data';
import { createFileBackend } from '@xunjie/storage';

test('the normal product opens restored learning data read-only without enabling experiments', { timeout: 180000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'xunjie-176-isolated-product-'));
  const resources = { nodePath: process.execPath, nodeVersion: '24.21.0',
    postgresBin: process.env.XUNJIE_PRODUCT_POSTGRES_BIN, postgresVersion: '18.6',
    ...(process.platform === 'win32' ? { windowsPrerequisitePath:
      fileURLToPath(new URL('../../../scripts/windows-prereq-prepare.ps1', import.meta.url)) } : {}),
    webRoot: fileURLToPath(new URL('../../../apps/web/dist-runtime', import.meta.url)) };
  assert.ok(resources.postgresBin, 'Provide the pinned native PostgreSQL distribution.');
  const source = openProductRuntime({ root: join(directory, 'source'), resources });
  const target = openProductRuntime({ root: join(directory, 'target'), resources });
  const key = randomBytes(32);
  let restored;
  async function request(endpoint, route, body) {
    const response = await fetch(new URL('/api/learning/' + route, endpoint), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', 'x-xj-space': 'personal' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, value: await response.json() };
  }
  try {
    await source.install({ profile: 'local' });
    const running = await source.start();
    const original = await request(running.endpoint, 'context');
    assert.equal(original.status, 200);
    const connection = await request(running.endpoint, 'models/connections', {
      requestId: randomUUID(), connectionId: randomUUID(), expectedVersion: 0, name: '隔离恢复保留的模型',
      protocol: 'chat-completions', baseUrl: 'http://127.0.0.1:9/v1', path: '/chat/completions',
      modelId: 'synthetic-no-dispatch', dialect: 'standard', parameterMode: 'plain', enabled: true,
      credential: { action: 'replace', value: 'synthetic-isolated-key' },
    });
    assert.equal(connection.status, 200, JSON.stringify(connection.value));
    const connections = await request(running.endpoint, 'models/connections');
    const selection = await request(running.endpoint, 'models/selection');
    assert.equal(selection.status, 200);
    const created = await request(running.endpoint, 'activities', {
      requestId: randomUUID(), goal: '恢复后从原学习入口阅读作品', question: '', references: [],
    });
    assert.equal(created.status, 200);
    const activity = created.value;
    const files = [{ objectId: randomUUID(), contentId: randomUUID(), name: 'notes.txt', kind: 'text',
      encoding: 'utf8', mediaType: 'text/plain', value: '隔离还原保留原作品内容' }];
    const saved = await request(running.endpoint, `workspaces/${activity.activityId}`, {
      requestId: randomUUID(), baseRevision: 0, files,
    });
    assert.equal(saved.status, 200);
    const sourceRoot = join(directory, 'source'), targetRoot = join(directory, 'target');
    const { services } = JSON.parse(await readFile(join(sourceRoot, 'environment.json'), 'utf8'));
    const data = await openRecoveredStorage({ root: sourceRoot, migrations: learningMigrations,
      serviceId: services.find(service => service.unit === 'learning-data').serviceId,
      backend: createFileBackend({ id: 'learning-data', root: join(sourceRoot, 'learning-resources', 'learning-data') }) });
    const courseOriginal = Buffer.from('学校课程原件\n');
    const school = { kind: 'school', environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID(), name: '未连接的学校' };
    try {
      const { resourceId } = await data.stageResource({ uploadId: randomUUID(), scope: 'content',
        mediaType: 'application/octet-stream', bytes: courseOriginal, contentVersion: 1 });
      const savedOriginal = { identity: school, releaseId: randomUUID(), materialId: randomUUID(), title: '课程资料.txt', resourceId };
      const originals = createSavedCourseOriginals(data);
      await originals.retain(savedOriginal);
      await originals.retain(savedOriginal);
      await originals.retain({ ...savedOriginal, releaseId: randomUUID(), title: '另一版的资料.txt' });
    } finally { await data.close(); }
    await source.setCredential('test-recovery-key', key.toString('base64'));
    const manifest = await source.recovery.backup({ directory: join(directory, 'backups'),
      recoveryKeyRef: 'test-recovery-key', leaveClosed: true });
    restored = await restoreProductRecovery({ root: join(directory, 'target'),
      backupDirectory: join(directory, 'backups', manifest.backupId), key, resources });
    for (const owner of restored.owners) await owner.close?.();
    restored = undefined;
    const filesRoot = join(directory, 'XunJie');
    await writeFile(join(targetRoot, 'desktop-files.json'), JSON.stringify({ version: 1, root: filesRoot }));
    const isolated = await target.start();
    assert.equal(isolated.state, 'maintenance');
    await assert.rejects(readdir(filesRoot), { code: 'ENOENT' }, 'isolated recovery does not publish desktop files');
    assert.match(await (await fetch(isolated.endpoint)).text(), /循阶/);
    const context = await request(isolated.endpoint, 'context');
    assert.equal(context.status, 200, JSON.stringify(context.value));
    assert.equal(context.value.readOnly, true);
    assert.notEqual(context.value.clientNamespace, original.value.clientNamespace);
    assert.deepEqual(context.value.identities, original.value.identities);
    const activities = await request(isolated.endpoint, 'activities');
    assert.equal(activities.status, 200);
    assert.equal(activities.value[0].activityId, activity.activityId);
    const works = await request(isolated.endpoint, `workspaces/${activity.activityId}`);
    assert.equal(works.status, 200);
    assert.deepEqual(works.value.files, files);
    for (const [route, expected] of [['models/connections', connections.value], ['models/selection', selection.value]]) {
      const models = await request(isolated.endpoint, route);
      assert.equal(models.status, 200, JSON.stringify(models.value));
      assert.deepEqual(models.value, expected);
    }
    for (const [route, body] of [
      ['activities', { requestId: randomUUID(), goal: 'must not create', question: '', references: [] }],
      [`workspaces/${activity.activityId}`, { requestId: randomUUID(), baseRevision: 1, files: [] }],
      [`executions/${activity.activityId}`, {}], ['native-channel/claim', {}],
      ['client/start', {}], ['execution-environment', undefined],
      ['models/connections', {}], ['models/checks', {}],
    ]) assert.equal((await request(isolated.endpoint, route, body)).status, 503, route);
    assert.deepEqual((await request(isolated.endpoint, `workspaces/${activity.activityId}`)).value, works.value);
    await assert.rejects(target.recovery.resume(), { code: 'target-isolated' });
    await target.recovery.takeover({ sourceRoot: join(directory, 'source'), receivers: [] });
    const newActivity = { requestId: randomUUID(), goal: '当前握手后的新活动', question: '', references: [] };
    assert.equal((await request(isolated.endpoint, 'activities', newActivity)).status, 403, 'missing namespace cannot write to a recovered installation');
    for (const [namespace, expected] of [[original.value.clientNamespace, 403], [context.value.clientNamespace, 200]]) {
      const response = await fetch(new URL('/api/learning/activities', isolated.endpoint), {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-xj-space': 'personal', 'x-xj-namespace': namespace },
        body: JSON.stringify(newActivity),
      });
      assert.equal(response.status, expected);
    }
    // #221: the backup keeps an encrypted credential history, but the new installation never
    // revives source secrets. Model/execution dispatch stays gated until the maintainer re-issues
    // the route credential through the original settings and obtains a current service grant.
    const restoredCredentials = await readdir(join(directory, 'target', 'credentials'));
    for (const name of restoredCredentials) {
      const value = await readFile(join(directory, 'target', 'credentials', name), 'utf8');
      assert.doesNotMatch(value, /synthetic-isolated-key|reissued-through-original-settings/,
        'a source model secret must not be restored into the successor installation');
    }
    await target.stop();
    const normal = await target.start();
    assert.equal(normal.state, 'ready', JSON.stringify(normal));
    const library = join(filesRoot, '资料库');
    let indexes = [];
    for (let attempt = 0; attempt < 100 && indexes.length !== 2; attempt++) {
      const accounts = await readdir(library).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      if (accounts.length) {
        assert.equal(accounts.length, 1);
        assert.match(accounts[0], /^学校-/);
        const account = join(library, accounts[0]);
        indexes = (await readdir(account)).filter(name => name.endsWith('.html')).map(name => join(account, name));
      }
      if (indexes.length !== 2) await delay(50);
    }
    if (indexes.length !== 2) {
      const log = (await readFile(join(targetRoot, 'logs', 'runtime.log'), 'utf8'))
        .split('\n').filter(line => line.startsWith('[desktop-files]')).join('\n');
      assert.fail('normal startup should rebuild both fixed release entries while logged out\n' + log);
    }
    const titles = [], paths = [];
    for (const index of indexes) {
      const html = await readFile(index, 'utf8');
      titles.push(html.match(/<title>(.*?)<\/title>/)[1]);
      const original = new URL(html.match(/href="([^"]+)"/)[1], pathToFileURL(index));
      assert.deepEqual(await readFile(original), courseOriginal);
      paths.push(original.href);
    }
    assert.deepEqual(titles.sort(), ['另一版的资料.txt', '课程资料.txt']);
    assert.equal(paths[0], paths[1], 'both release entries reuse the same restored resource');
  } finally {
    for (const owner of restored?.owners ?? []) await owner.close?.();
    await Promise.allSettled([source.stop(), target.stop()]);
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
