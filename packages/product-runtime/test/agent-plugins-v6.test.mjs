import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { assemblePluginTools, createAgentPluginStore, validatePluginPackage } from '../dist/agent-plugins.js';

async function loadShippedPlugin(name) {
  const root = fileURLToPath(new URL('../../../plugins/' + name + '/', import.meta.url));
  const files = [];
  async function walk(dir, prefix = '') {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(dir, entry.name), rel);
      else files.push({ path: rel, text: await readFile(join(dir, entry.name), 'utf8') });
    }
  }
  await walk(root);
  return { files };
}

test('shipped teacher-component-design validates and lets mode=inventory skip skill_read while detail requires both skills', async () => {
  const pkg = await loadShippedPlugin('teacher-component-design');
  const validated = validatePluginPackage(pkg);
  assert.equal(validated.manifest.id, 'teacher-component-design');
  assert.equal(validated.manifest.version, '6.3.3');
  assert.ok(pkg.files.some(file => file.path === 'skills/course-component-design/references/visual-craft.md'));
  for (const skillPath of ['skills/course-component-design/SKILL.md', 'skills/component-design-review/SKILL.md']) {
    const skill = pkg.files.find(file => file.path === skillPath);
    assert.ok(skill, `missing ${skillPath}`);
    assert.ok(Buffer.byteLength(skill.text, 'utf8') <= 4000, `${skillPath} exceeds single plugin_skill_read buffer`);
  }
  assert.ok(validated.manifest.scenarios.includes('teacher-assistant'));
  assert.ok(validated.manifest.scenarios.includes('teacher-home-assistant'));

  const dir = await mkdtemp(join(tmpdir(), 'xj-plugin-v6-'));
  try {
    const store = createAgentPluginStore(dir);
    const identity = { environmentId: randomUUID(), spaceId: randomUUID(), principalId: randomUUID() };
    await store.install(identity, pkg, validated.digest);
    const refs = [{ pluginId: 'teacher-component-design', version: validated.manifest.version }];
    for (const scenario of ['teacher-assistant', 'teacher-home-assistant']) {
      const pins = await store.pin(identity, refs, scenario);
      const resolved = await store.resolve(identity, refs, scenario, pins);
      assert.ok(resolved[0]?.item, `expected ${scenario} to resolve plugin`);
      const inputId = randomUUID();
      const turnId = randomUUID();

      const baseInput = {
        identity,
        scenario,
        turnId,
        originInput: { inputId, context: {} },
        sessionState: { history: [] },
      };

      let detailCalled = 0;
      let inventoryCalled = 0;
      const candidateTool = {
        definition: { name: 'design_course_component', description: 'mock', inputSchema: { type: 'object' } },
        supportsBackground: false,
        async execute(call) {
          if (call.input?.mode === 'inventory') inventoryCalled++;
          else detailCalled++;
          return { kind: 'completed', outcome: 'success', summary: 'ok', data: { ok: true } };
        },
      };
      const buildTool = {
        definition: { name: 'build_course_component', description: 'mock', inputSchema: { type: 'object' } },
        deferUntilSkillsRead: true,
        supportsBackground: false,
        async execute() { return { kind: 'completed', outcome: 'success', summary: 'built', data: {} }; },
      };

      const sceneTool = name => ({
        definition: { name, description: name, inputSchema: { type: 'object' } },
        supportsBackground: false,
        async execute() { return { kind: 'completed', outcome: 'success', summary: 'ok', data: {} }; },
      });
      const sceneTools = scenario === 'teacher-home-assistant'
        ? [sceneTool('teacher_courses'), sceneTool('inbox')]
        : [sceneTool('read_course_task'), sceneTool('read_design_material')];
      const assembled = await assemblePluginTools(
        sceneTools,
        resolved,
        baseInput,
        store,
        async () => [candidateTool, buildTool],
      );
      assert.deepEqual(assembled.plugins[0]?.missingTools, []);
      const design = assembled.tools.find(t => t.definition.name === 'design_course_component');
      assert.ok(design);
      assert.match(design.definition.description, /plugin_skill_read.*自动提供制作工具/);
      const ctx = { signal: new AbortController().signal, async assertActive() {} };

      // mode: 'inventory' requires 0 skills under v6
      const invRes = await design.execute({ toolCallId: randomUUID(), name: 'design_course_component', input: { mode: 'inventory' } }, ctx);
      assert.equal(invRes.outcome, 'success');
      assert.equal(inventoryCalled, 1);

      // mode: 'detail' without reading skills is blocked
      const detailBlocked = await design.execute({ toolCallId: randomUUID(), name: 'design_course_component', input: { mode: 'detail' } }, ctx);
      assert.equal(detailBlocked.outcome, 'error');
      assert.equal(detailBlocked.data?.reason, 'skill-required');
      assert.equal(detailCalled, 0);
      const offered = tools => tools.some(tool => tool.definition.name === 'build_course_component');
      assert.equal(offered(assembled.tools), false, 'do not invite a full page that can only be rejected');
      const reader = assembled.tools.find(t => t.definition.name === 'plugin_skill_read');
      const outOfRange = await reader.execute({ input: { pluginId: refs[0].pluginId, skill: 'course-component-design', offset: 9000 } }, ctx);
      assert.equal(outOfRange.outcome, 'error');
      assert.match(outOfRange.summary, /共 \d+ 字节，offset=9000.*从 0.*byteLength/);
      for (const skill of ['course-component-design', 'component-design-review']) {
        const read = await reader.execute({ input: { pluginId: refs[0].pluginId, skill } }, ctx);
        baseInput.sessionState.history.push({ turnId, kind:'tool-result', toolName:'plugin_skill_read', toolOutcome:'success', text:read.summary });
        const next = await assemblePluginTools(sceneTools, resolved, baseInput, store, async () => [candidateTool, buildTool]);
        assert.equal(offered(next.tools), skill === 'component-design-review');
      }
      const newTurn = await assemblePluginTools(sceneTools, resolved, {...baseInput, turnId:randomUUID()}, store, async () => [candidateTool, buildTool]);
      assert.equal(offered(newTurn.tools), false);
      const resume = async (inputId, history = baseInput.sessionState.history) => assemblePluginTools(sceneTools, resolved,
        {...baseInput, turnId:randomUUID(), originInput:undefined, resumedInput:{inputId,context:{}}, sessionState:{history}},
        store, async () => [candidateTool, buildTool]);
      const restored = await resume(inputId);
      assert.equal(offered(restored.tools), true);
      assert.equal((await restored.tools.find(t => t.definition.name === 'build_course_component').execute({input:{}}, ctx)).outcome, 'success');
      assert.equal(offered((await resume(randomUUID())).tools), false);
      assert.equal(offered((await resume(inputId,baseInput.sessionState.history.slice(0,1))).tools), false);
      assert.equal(offered((await resume(inputId,baseInput.sessionState.history.map(entry => {
        const receipt = JSON.parse(entry.text);
        receipt.source.version = '0.0.1';
        return {...entry,text:JSON.stringify(receipt)};
      }))).tools), false);
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
