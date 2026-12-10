import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createFileBackend, finalizeStorageRestore, prepareStorageRestore } from '@xunjie/storage';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';
import { skillFixture, packageInput } from './support/session-skills.mjs';
import { createCourses, spaceCourseMigrations } from '../dist/courses/index.js';
import { createSpaces } from '../dist/spaces/index.js';
import { createLearningData, learningMigrations, validateLearningData } from '../dist/learning-data/index.js';
import { collectLearningSources, validateLearningSources } from '../dist/learning-data/source-closure.js';
import { createAgentSessions } from '../dist/learning-data/agent-sessions.js';
import { createSkills, validateSkills, collectSkillSources, validateSkillSources } from '../dist/learning-data/skills.js';

const exec = promisify(execFile);
function runPg(pg, tool, args) {
  const { host, port, user, database, password } = pg.admin;
  return exec(pg.tool(tool), ['-h', host, '-p', String(port), '-U', user, '-d', database, ...args],
    { env: { ...process.env, PGPASSWORD: password }, timeout: 30_000 });
}

test('teacher Skill reads use the enabled library and honor the references supplied for the accepted input', { timeout: 60000 }, async t => {
  const f = await skillFixture(t), identity = { ...f.identity, kind: 'school' }, courseId = randomUUID();
  const session = { ...f.session, identity, scenario: 'teacher-assistant', courseId };
  let allowed = true;
  const skills = createSkills(f.storage, { ...f.host, authorize: async () => {},
    async session() { if (!allowed) throw new Error('course revoked'); return session; } });
  const first = await skills.import(identity, packageInput('project-lesson-design'));
  const ref = { skillId: first.skillId, version: first.version };
  const selected = await skills.resolveSession(identity, session.sessionId, undefined, [ref]);
  assert.equal(selected.catalog.find(item => item.skillId === ref.skillId).selected, true);
  const command = { ...ref, commandId: randomUUID(), runId: randomUUID(), stepId: randomUUID(),
    moduleId: 'skills', moduleVersion: 1, packageDigest: first.digest, selectionDigest: selected.selectionDigest,
    path: 'references/example.md', offset: 0, length: 100 };
  assert.equal((await skills.loadSession(identity, session.sessionId, command, { references: [ref] })).content, 'An inert attachment.');
  const commandFiles = await skills.readCommandSkillFiles(identity, session.sessionId, ref, { references: [ref] });
  assert.equal(commandFiles.find(file => file.path === 'references/example.md').bytes.toString('utf8'), 'An inert attachment.');
  // Enabled personal Skills are available without a per-message reference; the pin only fixes a version.
  const baseline = await skills.resolveSession(identity, session.sessionId);
  assert.equal(baseline.catalog.find(item => item.skillId === ref.skillId).selected, true);
  assert.equal((await skills.loadSession(identity, session.sessionId, { ...command, commandId: randomUUID(),
    selectionDigest: baseline.selectionDigest })).content, 'An inert attachment.');
  await skills.remove(identity, { requestId: randomUUID(), skillId: ref.skillId });
  const removed = await skills.resolveSession(identity, session.sessionId, undefined, [ref]);
  assert.ok(removed.catalog.find(item => item.skillId === ref.skillId).unavailable);
  allowed = false;
  await assert.rejects(skills.loadSession(identity, session.sessionId, command, { references: [ref] }), /course revoked/);
  await assert.rejects(skills.readCommandSkillFiles(identity, session.sessionId, ref, { references: [ref] }), /course revoked/);
});

test('personal library can read a disabled historical version while commands require a currently selected package', { timeout: 60000 }, async t => {
  const { skills, session, identity } = await skillFixture(t);
  const original = packageInput('command-files');
  original.files.push({ path: 'references/示例.bin', encoding: 'base64', content: 'AP+A' });
  const { skillId, version } = await skills.import(identity, original), ref = { skillId, version };
  const files = await skills.readCommandSkillFiles(identity, session.sessionId, ref);
  assert.deepEqual(files.find(file => file.path === 'references/示例.bin').bytes, Buffer.from([0, 255, 128]));
  await skills.import(identity, packageInput('command-files', { skillId, packageVersion: '2' }));
  await assert.rejects(skills.readCommandSkillFiles(identity, session.sessionId, ref), /not-selected/);
  assert.deepEqual((await skills.readLibraryVersion(identity, ref)).files.find(file => file.path === 'references/示例.bin').content, 'AP+A');
  await skills.selectSession(identity, session.sessionId, { requestId: randomUUID(), skills: [ref] });
  assert.deepEqual(await skills.readCommandSkillFiles(identity, session.sessionId, ref), files);
  await skills.disable(identity, { requestId: randomUUID(), skillId, disabled: true });
  await assert.rejects(skills.readCommandSkillFiles(identity, session.sessionId, ref), /not-selected/);
  assert.equal((await skills.readLibraryVersion(identity, ref)).version, version);
  await assert.rejects(skills.publishLibraryVersion(identity, ref), { code: 'incompatible' });
  assert.deepEqual((await skills.readLibraryVersion(identity, ref)).files.find(file => file.path === 'references/示例.bin').content, 'AP+A');
  assert.equal((await skills.document(identity, ref)).content, original.files[0].content);
  await assert.rejects(skills.readLibraryVersion({ ...identity, principalId: randomUUID() }, ref), { code: 'forbidden' });
  await skills.remove(identity, { requestId: randomUUID(), skillId });
  await assert.rejects(skills.readLibraryVersion(identity, ref), { code: 'missing' });
});

test('desktop Skill publication stores only resource references and preserves package bytes through backup and restore', { timeout: 60000 }, async t => {
  const { pg, binding, migrations, skills, storage, identity, session, host } = await skillFixture(t, { readable: true });
  const original = packageInput('desktop-skill');
  original.files.push({ path: 'references/同内容.md', encoding: 'utf8', content: original.files[1].content });
  const imported = await skills.import(identity, original), { skillId, version, digest } = imported, ref = { skillId, version };
  const state = await skills.resolveSession(identity, session.sessionId);
  const load = { ...ref, commandId: randomUUID(), runId: randomUUID(), stepId: randomUUID(), moduleId: 'skills', moduleVersion: 1,
    packageDigest: digest, selectionDigest: state.selectionDigest, path: 'references/example.md' };
  const loaded = await skills.loadSession(identity, session.sessionId, load);
  const previous = await skills.exportLibrary(identity);
  const [published, retried] = await Promise.all([skills.publishLibraryVersion(identity, imported), skills.publishLibraryVersion(identity, ref)]);
  assert.deepEqual(published, retried);
  assert.deepEqual(published.fixed, previous.packages[0].versions[0]);
  const attachments = published.files.filter(file => file.filename.startsWith('references/'));
  assert.equal(attachments[0].path, attachments[1].path);
  assert.equal(await readFile(attachments[0].path, 'utf8'), loaded.content);
  const { rows: [{ body }] } = await storage.read('SELECT body FROM teaching_skill_versions WHERE skill_id=$1 AND version=$2', [skillId, version]);
  assert.equal(body.storageFormat, 'resources/1');
  assert.equal(body.files.every(file => file.resourceId && !Object.hasOwn(file, 'content')), true);
  assert.equal(new Set(body.files.map(file => file.resourceId)).size, 2);
  const { rows: refs } = await storage.read('SELECT resource_id FROM _storage_references ORDER BY resource_id');
  assert.deepEqual(refs.map(row => row.resource_id), [...new Set(body.files.map(file => file.resourceId))].sort());
  assert.deepEqual(await skills.exportLibrary(identity), previous);
  await skills.adoptLibrary(identity, { requestId: randomUUID(), library: previous });
  assert.equal((await skills.import(identity, { ...original, requestId: randomUUID() })).version, version);
  assert.deepEqual(await skills.reconcileSession(identity, session.sessionId, load), loaded);
  assert.deepEqual(await skills.loadSession(identity, session.sessionId, load), loaded);
  const commandFiles = await skills.readCommandSkillFiles(identity, session.sessionId, ref);
  assert.equal(commandFiles.find(file => file.path === 'references/example.md').bytes.toString('utf8'), loaded.content);
  const updates = await Promise.all(Array.from({ length: 12 }, () =>
    skills.disable(identity, { requestId: randomUUID(), skillId, disabled: false })));
  assert.ok(updates.every(item => item.skillId === skillId && !item.disabled));
  await validateSkills(storage);
  const closure = await collectSkillSources(storage);
  assert.deepEqual(closure.entries.find(entry => entry.kind === 'teaching_skill_versions').resources.map(item => item.resourceId),
    refs.map(row => row.resource_id));

  const destination = await nativeFixture();
  let restored;
  t.after(async () => { try { await restored?.close(); } finally { await destination.close(); } });
  const restoredBackend = createFileBackend({ id: 'skills', root: join(destination.root, 'objects') });
  const dump = join(pg.root, 'skills.dump');
  await storage.participant().closeWrites();
  await storage.participant().closeDispatch();
  const manifest = await storage.snapshot('desktop-skill', async snapshot => {
    await runPg(pg, 'pg_dump', ['-Fc', '-n', binding.schema, '--snapshot', snapshot.databaseSnapshot, '-f', dump]);
    for (const resource of snapshot.manifest.resources)
      await restoredBackend.put(resource.locator.key, await storage.readResourceObject(resource.resourceId));
    return snapshot.manifest;
  });
  const restoreBinding = await prepareStorageRestore({ admin: destination.admin, owner: storage.owner, password: randomUUID() });
  await runPg(destination, 'pg_restore', ['--exit-on-error', '--role', restoreBinding.migratorRole, '--no-owner', '--no-acl', dump]);
  restored = await finalizeStorageRestore({ admin: destination.admin, binding: restoreBinding, migrations, manifest, backend: restoredBackend });
  await validateSkills(restored);
  await validateSkillSources(restored, closure);
  assert.deepEqual(await createSkills(restored, host).readLibraryVersion(identity, ref), published.fixed);
});

test('enabled personal Skills are selected in every session; disabling removes them while pins stay scoped', { timeout: 60000 }, async t => {
  const f = await skillFixture(t), input = packageInput('sorting'), imported = await f.skills.import(f.identity, input);
  const state = await f.skills.resolveSession(f.identity, f.session.sessionId);
  assert.equal(state.catalog[0].skillId, imported.skillId);
  assert.equal(state.catalog[0].selected, true);
  assert.equal('files' in state.catalog[0], false);
  assert.deepEqual(state.loaded, []);
  const other = await f.sessions.create(f.identity, { requestId: randomUUID(), sessionId: randomUUID(), scenario: 'student-assistant' });
  assert.equal((await f.skills.resolveSession(f.identity, other.sessionId)).catalog[0].selected, true);
  await f.skills.selectSession(f.identity, f.session.sessionId, { requestId: randomUUID(), skills: [{ skillId: imported.skillId, version: 1 }] });
  assert.equal((await f.skills.resolveSession(f.identity, f.session.sessionId)).catalog[0].selected, true);
  await f.skills.selectSession(f.identity, f.session.sessionId, { requestId: randomUUID(), skills: [] });
  assert.equal((await f.skills.resolveSession(f.identity, f.session.sessionId)).catalog[0].selected, true,
    'an empty pin list no longer opts out of the enabled library');
  await f.skills.disable(f.identity, { requestId: randomUUID(), skillId: imported.skillId, disabled: true });
  assert.equal((await f.skills.resolveSession(f.identity, f.session.sessionId)).catalog[0].selected, false);
  assert.equal((await f.skills.resolveSession(f.identity, other.sessionId)).catalog[0].selected, false);
  assert.deepEqual(await f.data.list(f.identity), []);
});

test('session loads pin selection, module, package and exact original bytes; recovery never falls back to a same-name skill', { timeout: 60000 }, async t => {
  const f = await skillFixture(t), input = packageInput('sorting'), imported = await f.skills.import(f.identity, input);
  await f.skills.selectSession(f.identity, f.session.sessionId, { requestId: randomUUID(), skills: [{ skillId: imported.skillId, version: 1 }] });
  const state = await f.skills.resolveSession(f.identity, f.session.sessionId);
  const command = { skillId: imported.skillId, version: 1, commandId: randomUUID(), runId: randomUUID(), stepId: randomUUID(),
    selectionDigest: state.selectionDigest, packageDigest: imported.digest, moduleId: 'skills', moduleVersion: 1 };
  const loaded = await f.skills.loadSession(f.identity, f.session.sessionId, command);
  assert.equal(loaded.content, input.files[0].content);
  assert.equal(loaded.complete, true);
  await f.skills.remove(f.identity, { requestId: randomUUID(), skillId: imported.skillId });
  await f.skills.import(f.identity, packageInput('sorting', { source: 'local:replacement' }));
  assert.deepEqual(await f.skills.reconcileSession(f.identity, f.session.sessionId, command), loaded);
  await assert.rejects(f.skills.reconcileSession(f.identity, f.session.sessionId, { ...command, moduleVersion: 2 }), { code: 'identity-conflict' });
  await assert.rejects(f.skills.reconcileSession(f.identity, f.session.sessionId, { ...command, path: 'references/example.md' }), { code: 'identity-conflict' });
  await assert.rejects(f.skills.loadSession(f.identity, f.session.sessionId, { ...command, commandId: randomUUID() }));
  assert.deepEqual(await f.data.list(f.identity), []);
  f.deny();
  await assert.rejects(f.skills.reconcileSession(f.identity, f.session.sessionId, command), { code: 'forbidden' });
});

test('real course workspaces retain required/optional selections and reauthorize the course without automatically loading it', { timeout: 60000 }, async t => {
  const f = await skillFixture(t), schoolStorage = await f.open('school', spaceCourseMigrations), spaces = createSpaces(schoolStorage);
  const student = await spaces.createMember({ requestId: randomUUID(), loginName: 'student', password: 'synthetic-school-password' });
  const courses = createCourses(schoolStorage, spaces), courseId = randomUUID(), taskId = randomUUID(), releaseId = randomUUID();
  const required = { ...packageInput('required-guidance'), skillId: randomUUID(), version: 1, required: true };
  const optional = { ...packageInput('optional-guidance'), skillId: randomUUID(), version: 1, required: false };
  const packages = [required, optional].map(({ requestId: _requestId, ...fixed }) => fixed);
  await courses.registerRelease({ formatVersion: 1, requestId: randomUUID(), course: { courseId, name: '排序课程' },
    task: { taskId, title: '排序实践', summary: '' }, release: { releaseId, objectives: ['理解稳定性'], requirements: '分析排序',
      materials: [], starterWorks: [], capabilities: [], skills: packages, helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } }, resources: [] });
  await courses.setAccess({ requestId: randomUUID(), courseId, principalId: student.principalId, active: true });
  const data = createLearningData(f.storage, { resolveBinding: async actor => { await spaces.authorize(actor); return f.target; } }, courses);
  const activity = await data.createCourse(student, { requestId: randomUUID(), releaseId });
  const sessions = createAgentSessions(f.storage, { authorize: spaces.authorize, openActivity: data.open, resolveOwner: async () => f.session.owner });
  const session = await sessions.create(student, { requestId: randomUUID(), sessionId: randomUUID(), scenario: 'workspace-assistant',
    workspace: { activityId: activity.activityId, target: activity.target } });
  const owner = createSkills(f.storage, { authorize: spaces.authorize, activity: data.open, session: sessions.read,
    personalOwners: async () => [f.identity], assertWritable() {} });
  const first = await owner.resolveSession(student, session.sessionId);
  assert.equal(first.catalog.filter(item => item.origin === 'course').length, 2);
  assert.deepEqual(first.loaded, []);
  await owner.select(student, { requestId: randomUUID(), range: { kind: 'course', courseId }, skills: [] });
  const courseSelection = await owner.resolveSession(student, session.sessionId);
  assert.equal(courseSelection.catalog.find(item => item.skillId === required.skillId).selected, true);
  assert.equal(courseSelection.catalog.find(item => item.skillId === optional.skillId).selected, false);
  await owner.selectSession(student, session.sessionId, { requestId: randomUUID(), skills: [] });
  const selection = await owner.resolveSession(student, session.sessionId);
  assert.equal(selection.catalog.find(item => item.skillId === required.skillId).selected, true);
  assert.equal(selection.catalog.find(item => item.skillId === optional.skillId).selected, false);
  await assert.rejects(owner.readCommandSkillFiles(student, session.sessionId, { skillId: optional.skillId, version: 1 }), /not-selected/);
  await owner.selectSession(student, session.sessionId, { requestId: randomUUID(), skills: [{ skillId: optional.skillId, version: 1 }] });
  const selected = await owner.resolveSession(student, session.sessionId);
  assert.equal(selected.catalog.filter(item => item.skillId === optional.skillId).length, 1);
  const command = { skillId: optional.skillId, version: 1, packageDigest: selected.catalog.find(item => item.skillId === optional.skillId).digest,
    selectionDigest: selected.selectionDigest, commandId: randomUUID(), runId: randomUUID(), stepId: randomUUID(), moduleId: 'skills', moduleVersion: 1 };
  assert.equal((await owner.loadSession(student, session.sessionId, command)).content, optional.files[0].content);
  const files = await owner.readCommandSkillFiles(student, session.sessionId, { skillId: optional.skillId, version: 1 });
  assert.equal(files.find(file => file.path === 'SKILL.md').bytes.toString('utf8'), optional.files[0].content);
  await courses.setAccess({ requestId: randomUUID(), courseId, principalId: student.principalId, active: false });
  await assert.rejects(owner.resolveSession(student, session.sessionId), { code: 'forbidden' });
  await assert.rejects(owner.readCommandSkillFiles(student, session.sessionId, { skillId: optional.skillId, version: 1 }), { code: 'forbidden' });
  await assert.rejects(owner.reconcileSession(student, session.sessionId, command), { code: 'forbidden' });
  await validateSkills(f.storage);
});

test('school experiment readers require a live school login after logout and recover after relogin', { timeout: 60000 }, async t => {
  const f = await skillFixture(t);
  const schoolStorage = await f.open('school-logout', spaceCourseMigrations);
  const spaces = createSpaces(schoolStorage);
  const student = await spaces.createMember({ requestId: randomUUID(), loginName: 'logout-student', password: 'synthetic-school-password' });
  const first = await spaces.login('logout-student', 'synthetic-school-password');
  const olderTab = await spaces.login('logout-student', 'synthetic-school-password');
  const firstAccess = await spaces.schoolSession(first.token), tabAccess = await spaces.schoolSession(olderTab.token);
  assert.deepEqual(new Set(await spaces.activeSchoolSessions(student)), new Set([firstAccess.loginId, tabAccess.loginId]));
  await spaces.logout(first.token, 'local-school-account');
  assert.deepEqual(await spaces.activeSchoolSessions(student), []);
  await assert.rejects(spaces.schoolSession(olderTab.token), { code: 'forbidden' });
  const second = await spaces.login('logout-student', 'synthetic-school-password');
  const secondAccess = await spaces.schoolSession(second.token);
  assert.notEqual(secondAccess.loginId, firstAccess.loginId);
  assert.deepEqual(await spaces.activeSchoolSessions(student), [secondAccess.loginId]);
  await spaces.logout(second.token);
});

test('a session can keep an enabled historical package version after a personal library update', { timeout: 60000 }, async t => {
  const f = await skillFixture(t), original = packageInput('historical'), first = await f.skills.import(f.identity, original);
  await f.skills.import(f.identity, packageInput('historical', { skillId: first.skillId, packageVersion: '2',
    files: [{ path: 'SKILL.md', encoding: 'utf8', content: '---\nname: historical\ndescription: New version\n---\nNew body' }] }));
  await f.skills.selectSession(f.identity, f.session.sessionId, { requestId: randomUUID(), skills: [{ skillId: first.skillId, version: 1 }] });
  const state = await f.skills.resolveSession(f.identity, f.session.sessionId);
  assert.deepEqual(state.catalog.filter(item => item.selected).map(item => item.version), [1]);
  const loaded = await f.skills.loadSession(f.identity, f.session.sessionId, { skillId: first.skillId, version: 1,
    packageDigest: first.digest, selectionDigest: state.selectionDigest, runId: randomUUID(), stepId: randomUUID(), commandId: randomUUID(), moduleId: 'skills', moduleVersion: 1 });
  assert.equal(loaded.content, original.files[0].content);
});

test('skill maintenance verifies fixed original bytes and session scope without a live member or remote course call', { timeout: 60000 }, async t => {
  const f = await skillFixture(t), imported = await f.skills.import(f.identity, packageInput('maintenance'));
  await f.skills.selectSession(f.identity, f.session.sessionId, { requestId: randomUUID(), skills: [{ skillId: imported.skillId, version: 1 }] });
  const state = await f.skills.resolveSession(f.identity, f.session.sessionId);
  const input = { skillId: imported.skillId, version: 1, commandId: randomUUID(), runId: randomUUID(), stepId: randomUUID(),
    selectionDigest: state.selectionDigest, packageDigest: imported.digest, moduleId: 'skills', moduleVersion: 1, offset: 3, length: 17 };
  await f.skills.loadSession(f.identity, f.session.sessionId, input);
  const sources = await collectSkillSources(f.storage);
  assert.ok(sources.entries.some(entry => entry.kind === 'session_skill_loads' && entry.fixedId === input.commandId));
  f.deny();
  await validateSkills(f.storage);
  await validateSkillSources(f.storage, sources);
  await f.storage.request({ requestId: randomUUID(), fingerprint: 'corrupt-skill-load-test' }, async tx => {
    await tx.query("UPDATE session_skill_loads SET body=jsonb_set(body,'{loaded,content}',to_jsonb('changed'::text)) WHERE command_id=$1", [input.commandId]);
    return null;
  });
  await assert.rejects(validateSkills(f.storage), { code: 'corrupt' });
  await assert.rejects(validateSkillSources(f.storage, sources), { code: 'corrupt' });
});

test('a public owner transfer preserves existing library IDs, historical versions and toggles without cross-owner SQL', { timeout: 60000 }, async t => {
  const source = await skillFixture(t), destination = await skillFixture(t);
  const first = await source.skills.import(source.identity, packageInput('transfer'));
  await source.skills.import(source.identity, packageInput('transfer', { skillId: first.skillId, packageVersion: '2', files: [
    { path: 'SKILL.md', encoding: 'utf8', content: '---\nname: transfer\ndescription: Second fixed version\n---\nsecond original body' } ] }));
  await source.skills.disable(source.identity, { requestId: randomUUID(), skillId: first.skillId, disabled: true });
  const snapshot = await source.skills.exportLibrary(source.identity), request = { requestId: randomUUID(), library: snapshot };
  await destination.skills.adoptLibrary(destination.identity, request);
  await destination.skills.adoptLibrary(destination.identity, request);
  const catalog = await destination.skills.list(destination.identity);
  assert.equal(catalog.skills.length, 1);
  assert.equal(catalog.skills[0].skillId, first.skillId);
  assert.equal(catalog.skills[0].version, 2);
  assert.equal(catalog.skills[0].disabled, true);
  assert.equal((await destination.skills.document(destination.identity, { skillId: first.skillId, version: 1 })).content,
    packageInput('transfer').files[0].content);
  await validateSkills(destination.storage);
  source.deny();
  await assert.rejects(source.skills.exportLibrary(source.identity), { code: 'forbidden' });
});

test('the registered learning owner exposes independent library permissions, maintenance and source closure without a session', { timeout: 60000 }, async t => {
  const f = await skillFixture(t), storage = await f.open('registered-learning', learningMigrations);
  const data = createLearningData(storage, { resolveBinding: async identity => { await f.host.authorize(identity); return { ...storage.owner, version: 1 }; } });
  const owner = createSkills(storage, { authorize: f.host.authorize, activity: data.open, assertWritable() {} });
  const imported = await owner.import(f.identity, packageInput('registered-library'));
  assert.equal((await owner.list(f.identity)).skills[0].skillId, imported.skillId);
  assert.equal((await owner.document(f.identity, { skillId: imported.skillId, version: 1 })).content,
    packageInput('registered-library').files[0].content);
  const selected = await owner.select(f.identity, { requestId: randomUUID(), range: { kind: 'self-study' },
    skills: [{ skillId: imported.skillId, version: 1 }] });
  assert.ok(selected.selections.some(item => item.range.kind === 'self-study'));
  assert.equal((await owner.disable(f.identity, { requestId: randomUUID(), skillId: imported.skillId, disabled: true })).disabled, true);
  assert.deepEqual(await owner.remove(f.identity, { requestId: randomUUID(), skillId: imported.skillId }), { skillId: imported.skillId });
  assert.deepEqual((await owner.list(f.identity)).skills, []);
  assert.deepEqual(await data.list(f.identity), []);
  await assert.rejects(owner.list({ ...f.identity, principalId: randomUUID() }), { code: 'forbidden' });
  await validateLearningData(storage);
  const closure = await collectLearningSources(storage);
  assert.ok(closure.entries.some(entry => entry.kind === 'teaching_skill_versions' && entry.fixedId.includes(imported.skillId)));
  await validateLearningSources(storage, closure);
  await storage.request({ requestId: randomUUID(), fingerprint: 'registered-skill-corruption' }, async tx => {
    await tx.query("UPDATE teaching_skill_versions SET body=jsonb_set(body,'{files,0,content}',to_jsonb('damaged'::text)) WHERE skill_id=$1", [imported.skillId]);
    return null;
  });
  await assert.rejects(validateLearningData(storage), { code: 'corrupt' });
});
