import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { createAgentPluginStore, validatePluginPackage, assemblePluginTools } from '../dist/agent-plugins.js';
import { createPluginObservationQueue } from '../dist/plugin-observations.js';
import { prepareAutomaticPlugins } from '../dist/automatic-plugins.js';
import { builtinTaskDesignSkill } from '@xunjie/contracts/agent-skills';

const manifest = {
  schemaVersion: 1, id: 'lesson-observation', version: '1.0.0',
  name: '备课观察', description: '记录提案工具状态',
  scenarios: ['teacher-assistant'], skills: ['lesson'], tools: ['create_design_proposal'],
  hooks: [{ event: 'PostToolUse', tool: 'create_design_proposal', handlerId: 'record-tool-outcome' }],
};
const bundle = (overrides = {}) => ({ files: [
  { path: 'plugin.json', text: JSON.stringify({ ...manifest, ...overrides }) },
  { path: 'skills/lesson/SKILL.md', text: '---\nname: lesson\ndescription: Prepare an example lesson.\n---\n# Lesson\nUse observable evidence.' },
] });
const teacher = { kind: 'school', environmentId: 'env', spaceId: 'space', principalId: 'teacher' };
const reference = { pluginId: manifest.id, version: manifest.version };

test('an opted-out builtin Skill respects once, always, cancel and expiration', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xj-skill-auto-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createAgentPluginStore(root);
  await store.setSkillAutomation(teacher, { skillId: builtinTaskDesignSkill, autoUse: false });
  const input = { identity: teacher, turnId: randomUUID(), originInput: { inputId: randomUUID() }, sessionState: { history: [] } };
  const assemble = () => prepareAutomaticPlugins([], input, 'teacher-assistant', store);
  const approve = async optionId => {
    const { tools } = await assemble();
    return tools[0].execute({ input: { pluginId: 'teacher-task-design' } }, { assertActive: async () => {}, async ask(question) {
      assert.equal(question.presentation.sourceInputId, input.originInput.inputId);
      assert.deepEqual(question.presentation.options.map(option => option.id), ['allow', 'always', 'decline']);
      return optionId === 'expired' ? { kind: 'expired' } : { kind: 'answered', answer: { kind: 'choice', optionId } };
    } });
  };
  assert.equal((await approve('decline')).outcome, 'error');
  assert.match((await approve('expired')).summary, /过期/);
  assert.equal((await store.skillAutomation(teacher))[builtinTaskDesignSkill], false);
  const result = await approve('allow');
  assert.equal(JSON.parse(result.summary).once, true);
  input.sessionState.history.push({ turnId: input.turnId, kind: 'tool-result', toolName: 'activate_plugin',
    toolOutcome: 'success', text: result.summary });
  assert.ok((await assemble()).tools.some(item => item.definition.name === 'plugin_skill_read'));
  assert.equal((await store.skillAutomation(teacher))[builtinTaskDesignSkill], false);
  input.turnId = randomUUID();
  assert.ok(!(await assemble()).tools.some(item => item.definition.name === 'plugin_skill_read'));
  const always = await approve('always');
  assert.equal(always.outcome, 'success');
  assert.equal(JSON.parse(always.summary).once, undefined);
  assert.equal((await store.skillAutomation(teacher))[builtinTaskDesignSkill], true);
});

test('automatic discovery discloses metadata first and activates only read capabilities for the accepted message', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xj-auto-plugins-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createAgentPluginStore(root);
  const input = { identity: teacher, turnId: randomUUID(), originInput: { inputId: randomUUID() }, sessionState: { history: [] } };
  const scene = 'teacher-assistant';
  const courseTools = ['read_course_task', 'read_design_material', 'preview_course_release'].map(name => ({ definition: { name } }));
  const names = assembled => assembled.tools.map(tool => tool.definition.name);
  const exercise = (assembled, name, input) => assembled.tools.find(tool => tool.definition.name === name)
    .execute({ input }, { assertActive: async () => {} });
  const first = await prepareAutomaticPlugins(courseTools, input, scene, store);
  assert.deepEqual(names(first), ['read_course_task', 'read_design_material', 'preview_course_release', 'activate_plugin']);
  assert.deepEqual(Object.keys(first.candidates[0]).sort(), ['description', 'name', 'pluginId']);
  assert.equal(first.candidates[0].pluginId, 'teacher-task-design');
  assert.deepEqual(first.plugins, []);
  await assert.rejects(exercise(first, 'activate_plugin', { pluginId: 'unknown' }), { code: 'forbidden' });
  const activated = await exercise(first, 'activate_plugin', { pluginId: 'teacher-task-design' });
  assert.equal(JSON.parse(activated.summary).source, 'builtin');
  input.sessionState.history.push({ turnId: input.turnId, kind: 'tool-result', toolName: 'activate_plugin',
    toolOutcome: 'success', text: activated.summary });
  const next = await prepareAutomaticPlugins(courseTools, input, scene, store);
  assert.deepEqual(names(next), ['read_course_task', 'read_design_material', 'preview_course_release', 'plugin_skill_read']);
  assert.deepEqual(next.plugins[0].item.manifest.tools, ['read_course_task', 'read_design_material']);
  const args = { pluginId: 'teacher-task-design', skill: 'project-lesson-design' };
  assert.equal((await exercise(next, 'plugin_skill_read', args)).data.path, 'SKILL.md');
  assert.equal((await exercise(next, 'plugin_skill_read', { ...args, path: 'references/alu-task-example.md' })).data.encoding, 'utf8');
  assert.ok(names(await prepareAutomaticPlugins(courseTools, { ...input, turnId: randomUUID() }, scene, store)).includes('activate_plugin'));
  assert.ok(names(await prepareAutomaticPlugins(courseTools, { ...input, originInput: { inputId: randomUUID() } }, scene, store)).includes('activate_plugin'));
  assert.deepEqual(names(await prepareAutomaticPlugins([], input, 'student-assistant', store)), []);
});

test('installed plugins require separate opt-in and cannot impersonate the trusted package', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xj-auto-plugins-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createAgentPluginStore(root);
  const install = pack => store.install(teacher, pack, store.preview(pack).digest);
  await install(bundle());
  await install(bundle({ id: 'teacher-task-design', version: '2.0.0', description: 'Local replacement' }));
  const collision = { pluginId: 'teacher-task-design', version: '2.0.0' };
  await store.setAutoUse(teacher, collision, true);
  const input = { identity: teacher, turnId: randomUUID(), originInput: { inputId: randomUUID() }, sessionState: { history: [] } };
  const prepare = () => prepareAutomaticPlugins([], input, 'teacher-assistant', store);
  const execute = (tool, input) => tool.execute({ input }, { assertActive: async () => {} });
  assert.deepEqual((await prepare()).candidates.map(entry => entry.pluginId), ['teacher-task-design']);
  assert.notEqual((await prepare()).candidates[0].description, 'Local replacement');
  await store.setAutoUse(teacher, reference, true);
  assert.equal((await prepare()).candidates.length, 2);
  const selected = await execute((await prepare()).tools[0], { pluginId: reference.pluginId });
  input.sessionState.history.push({ turnId: input.turnId, kind: 'tool-result', toolName: 'activate_plugin',
    toolOutcome: 'success', text: selected.summary });
  assert.deepEqual((await prepare()).plugins[0].item.manifest.tools, []);
  await install(bundle({ version: '2.0.0' }));
  assert.equal((await prepare()).plugins[0].item.manifest.version, reference.version);
  const skillReader = (await prepare()).tools[0];
  await store.setAutoUse(teacher, { ...reference, version: '2.0.0' }, false);
  await assert.rejects(execute(skillReader, { pluginId: reference.pluginId, skill: 'lesson' }), { code: 'forbidden' });
  assert.deepEqual((await prepare()).tools, []);
  assert.equal((await store.pin(teacher, [reference], 'teacher-assistant'))[reference.pluginId].version, '2.0.0');
  await store.enable(teacher, { ...reference, version: '2.0.0' }, false);
  assert.deepEqual(await store.pin(teacher, [reference], 'teacher-assistant'), {});
});

test('a manually attached plugin and the automatically activated task design share one skill reader', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xj-combined-plugins-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createAgentPluginStore(root);
  const pack = bundle({ tools: [], hooks: [] });
  await store.install(teacher, pack, store.preview(pack).digest);
  const scene = 'teacher-assistant';
  const pins = await store.pin(teacher, [reference], scene);
  const selected = await store.resolve(teacher, [reference], scene, pins);
  const input = { identity: teacher, turnId: randomUUID(), originInput: { inputId: randomUUID() }, sessionState: { history: [] } };
  const assemble = () => prepareAutomaticPlugins([], input, scene, store, undefined, undefined, selected);
  const execute = (assembled, name, args) => assembled.tools.find(tool => tool.definition.name === name)
    .execute({ input: args }, { assertActive: async () => {} });
  const activated = await execute(await assemble(), 'activate_plugin', { pluginId: 'teacher-task-design' });
  input.sessionState.history.push({ turnId: input.turnId, kind: 'tool-result', toolName: 'activate_plugin',
    toolOutcome: 'success', text: activated.summary });
  const both = await assemble();
  assert.equal(both.tools.filter(tool => tool.definition.name === 'plugin_skill_read').length, 1);
  assert.equal((await execute(both, 'plugin_skill_read', { pluginId: reference.pluginId, skill: 'lesson' })).outcome, 'success');
  assert.equal((await execute(both, 'plugin_skill_read', { pluginId: 'teacher-task-design', skill: 'project-lesson-design' })).outcome, 'success');
});

test('the shipped task design plugin declares post-save observation and scopes its write tool', async () => {
  const root = new URL('../../../plugins/teacher-task-design/', import.meta.url);
  const names = ['plugin.json', 'skills/project-lesson-design/SKILL.md', 'skills/project-lesson-design/references/alu-task-example.md'];
  const files = await Promise.all(names.map(async path => ({ path, text: await readFile(new URL(path, root), 'utf8') })));
  const item = validatePluginPackage({ files });
  assert.deepEqual(item.manifest.hooks, [{ event: 'PostToolUse', tool: 'save_task_design', handlerId: 'record-tool-outcome' }]);
  assert.deepEqual(item.manifest.scenarios, ['teacher-assistant']);
  assert.throws(() => validatePluginPackage(bundle({ tools: ['save_task_design'], hooks: [] })));
  const withoutHook = files.map(file => file.path === 'plugin.json'
    ? { ...file, text: JSON.stringify({ ...item.manifest, hooks: [] }) } : file);
  assert.throws(() => validatePluginPackage({ files: withoutHook }));
  const selected = [{ ref: { pluginId: item.manifest.id, version: item.manifest.version }, item: { ...item, enabled: true } }];
  const inputId = randomUUID(), turnId = randomUUID();
  const execution = { assertActive: async () => {} };
  const candidates = async () => [{ definition: { name: 'save_task_design' }, async execute() { return 'saved'; } }];
  const toolsFor = async history => (await assemblePluginTools(
    item.manifest.tools.filter(name => name !== 'save_task_design').map(name => ({ definition: { name } })),
    selected, { identity: teacher, turnId, originInput: { inputId }, sessionState: { history } },
    { canRead: async () => true }, candidates)).tools;
  const execute = (tools, name, input = {}) => tools.find(tool => tool.definition.name === name).execute({ input }, execution);
  const initial = await toolsFor([]);
  assert.equal((await execute(initial, 'save_task_design')).data.reason, 'skill-required');
  const args = { pluginId: item.manifest.id, skill: 'project-lesson-design' };
  const short = await execute(initial, 'plugin_skill_read', { ...args, length: 10 });
  const complete = await execute(initial, 'plugin_skill_read', args);
  const read = result => ({ turnId, kind: 'tool-result', toolName: 'plugin_skill_read', toolOutcome: 'success', text: result.summary });
  assert.equal((await execute(await toolsFor([read(short)]), 'save_task_design')).data.reason, 'skill-required');
  assert.equal((await execute(await toolsFor([{ ...read(complete), turnId: randomUUID() }]), 'save_task_design')).data.reason, 'skill-required');
  assert.equal(await execute(await toolsFor([read(complete)]), 'save_task_design'), 'saved');
});

test('building with the shipped component plugin requires both current-turn skills', async () => {
  const root = new URL('../../../plugins/teacher-component-design/', import.meta.url);
  const names = ['course-component-design', 'component-design-review'];
  const files = await Promise.all(['plugin.json', ...names.map(name => 'skills/' + name + '/SKILL.md')].map(async path =>
    ({ path, text: await readFile(new URL(path, root), 'utf8') })));
  const item = validatePluginPackage({ files });
  const withoutReview = { ...item.manifest, skills: names.slice(0, 1) };
  assert.throws(() => validatePluginPackage({ files: [{ path:'plugin.json', text:JSON.stringify(withoutReview) }, files[1]] }));
  const builders = ['design_course_component', 'build_course_component'];
  assert.ok(!item.manifest.tools.includes('build_connection_component'));
  const earlier = { ...withoutReview, version:'2.0.0', tools: withoutReview.tools.filter(key => key !== 'design_course_component') };
  assert.equal(validatePluginPackage({ files: [{ path:'plugin.json', text:JSON.stringify(earlier) }, files[1]] }).manifest.version, '2.0.0');
  assert.throws(() => validatePluginPackage(bundle({ tools: ['build_connection_component'] })));
  assert.throws(() => validatePluginPackage(bundle({ tools: ['design_course_component'] })));
  assert.throws(() => validatePluginPackage({ files: [{ path:'plugin.json', text: JSON.stringify({
    ...item.manifest, tools: item.manifest.tools.filter(key => key !== 'design_course_component'),
  }) }, ...files.slice(1)] }));
  const selected = [{ ref:{pluginId:item.manifest.id, version:item.manifest.version}, item:{...item, enabled:true} }];
  const turnId = randomUUID(), inputId = randomUUID(), history = [];
  const scene = item.manifest.tools.filter(key => !builders.includes(key)).map(name => ({ definition:{name} }));
  async function call(name, args = {}) {
    const { tools } = await assemblePluginTools(scene, selected, { turnId, identity:teacher, originInput:{inputId}, sessionState:{history} },
      { canRead: async () => true }, async () => builders.map(name => ({ definition:{name}, execute:async () => 'built' })));
    return tools.find(tool => tool.definition.name === name).execute({ input:args }, { assertActive:async () => {} });
  }
  for (const name of builders) assert.equal(await call(name, {mode:'read'}), 'built');
  for (const skill of names) {
    for (const name of builders) assert.match((await call(name, { mode:'detail' })).summary, new RegExp(skill));
    const result = await call('plugin_skill_read', { pluginId:item.manifest.id, skill });
    history.push({ turnId, kind:'tool-result', toolName:'plugin_skill_read', toolOutcome:'success', text:result.summary });
    assert.equal(await call('design_course_component', { mode:'ask' }), 'built');
  }
  for (const name of builders) assert.equal(await call(name), 'built');
});

test('plugin install pins exact content and isolates versions, principals and scenes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xj-plugins-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createAgentPluginStore(root);
  const pack = bundle();
  const preview = store.preview(pack);
  await assert.rejects(store.install(teacher, pack, 'changed'));
  await store.install(teacher, pack, preview.digest);
  const pins = await store.pin(teacher, [reference], 'teacher-assistant');
  const resolve = (identity = teacher, scenario = 'teacher-assistant', accepted = pins) =>
    createAgentPluginStore(root).resolve(identity, [reference], scenario, accepted).then(([{ item }]) => item);
  assert.equal((await resolve()).digest, preview.digest);
  assert.equal(await resolve(teacher, 'workspace-assistant'), undefined);
  assert.equal(await resolve({ ...teacher, principalId: 'other' }), undefined);
  const changed = bundle({ name: 'new name' });
  await assert.rejects(store.install(teacher, changed, store.preview(changed).digest));
  const upgraded = bundle({ version: '2.0.0' });
  await store.install(teacher, upgraded, store.preview(upgraded).digest);
  assert.equal((await resolve()).digest, preview.digest, 'an accepted input uses the archived version');
  assert.equal(await resolve(teacher, 'teacher-assistant', {}), undefined, 'unaccepted archived references do not activate');
  const latest = { ...reference, version: '2.0.0' };
  const retry = await store.pin(teacher, [reference], 'teacher-assistant');
  const [retried] = await store.resolve(teacher, [reference], 'teacher-assistant', retry);
  assert.deepEqual(retried.ref, latest, 'a fresh execution resolves a stale selection to the installed version');
  assert.equal(retried.item.digest, store.preview(upgraded).digest);
  assert.equal((await resolve(teacher, 'teacher-assistant', { [manifest.id]: preview.digest })).digest, preview.digest,
    'saved input contexts written before this change still resolve');
  await store.enable(teacher, latest, false);
  assert.deepEqual(await store.pin(teacher, [reference], 'teacher-assistant'), {});
  assert.equal(await resolve(teacher, 'teacher-assistant', retry), undefined);
  assert.equal(await resolve(), undefined, 'disabling takes effect across pinned versions');
  const workspaceOnly = bundle({ version: '3.0.0', scenarios: ['workspace-assistant'] });
  await store.install(teacher, workspaceOnly, store.preview(workspaceOnly).digest);
  assert.deepEqual(await store.pin(teacher, [reference], 'teacher-assistant'), {},
    'retry does not fall back to an archived version when the latest version excludes the scene');
});

test('manifest and scope do not grant unknown tools or executable hooks', async () => {
  assert.throws(() => validatePluginPackage(bundle({ id: 'con' })));
  assert.throws(() => validatePluginPackage(bundle({ tools: ['shell_exec'] })));
  assert.throws(() => validatePluginPackage(bundle({ hooks: [{ ...manifest.hooks[0], handlerId: 'shell' }] })));
  assert.throws(() => validatePluginPackage({ files: [...bundle().files, { path: 'skills/lesson/references/../not-allowed.md', text: 'X' }] }));
  const allowed = [{ definition: { name: 'read_course_task' } }];
  const item = { ...validatePluginPackage(bundle()), enabled: true };
  const { tools, plugins } = await assemblePluginTools(allowed, [{ ref: reference, item }], { identity: teacher }, {});
  assert.deepEqual(tools.map(tool => tool.definition.name), ['read_course_task']);
  assert.deepEqual(plugins[0].missingTools, ['create_design_proposal']);
});

test('registered plugin tools are contributed only on the selected message and deduplicated', async () => {
  const item = { ...validatePluginPackage(bundle({ tools: ['create_design_proposal', 'read_plugin_info'] })), enabled: true };
  const candidate = { definition: { name: 'create_design_proposal' }, async execute() { return 'host proposal'; } };
  const provide = async keys => {
    assert.deepEqual([...keys], ['create_design_proposal']);
    return [candidate, { definition: { name: 'read_course_task' } }];
  };
  const names = tools => tools.map(tool => tool.definition.name);
  const selected = [{ ref: reference, item }];
  let enabled = true;
  const { tools } = await assemblePluginTools([], selected, { identity: teacher }, { canRead: async () => enabled }, provide);
  assert.deepEqual(names(tools), ['create_design_proposal', 'read_plugin_info', 'plugin_skill_read']);
  assert.equal(await tools[0].execute({}, { assertActive: async () => {} }), 'host proposal');
  enabled = false;
  await assert.rejects(tools[0].execute({}, { assertActive: async () => {} }), { code: 'forbidden' });
  const existing = await assemblePluginTools([candidate], selected, { identity: teacher }, {});
  assert.deepEqual(names(existing.tools), names(tools));
  assert.deepEqual(names((await assemblePluginTools([], [], { identity: teacher }, {}, provide)).tools), []);
});

test('hook diagnostics keep a bounded backlog and report dropped events', async () => {
  const lines = [];
  const pending = [];
  const sink = new Writable({ write(chunk, _encoding, done) {
    lines.push(JSON.parse(chunk.toString()));
    pending.push(done);
  } });
  const record = createPluginObservationQueue(sink, 2);
  record({ event: 'first' });
  await setImmediate();
  for (let n = 0; n < 10; n++) record({ event: n });
  assert.deepEqual(lines, [{ event: 'first' }]);
  while (pending.length) {
    pending.shift()();
    await setImmediate();
  }
  assert.deepEqual(lines, [{ event: 'first' }, { kind: 'plugin-tool-observations-dropped', count: 8 }, { event: 0 }, { event: 1 }]);
});

test('hook diagnostics isolate a failed log destination', async () => {
  let writes = 0;
  const sink = new Writable({ write(_chunk, _encoding, done) {
    writes++;
    done(new Error('log destination closed'));
  } });
  const record = createPluginObservationQueue(sink);
  record({ event: 'first' });
  record({ event: 'queued' });
  await setImmediate();
  record({ event: 'later' });
  await setImmediate();
  assert.equal(writes, 1);
});
