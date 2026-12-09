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

test('shipped teacher-component-design v6.2.0 validates and lets mode=inventory skip skill_read while detail requires both skills', async () => {
  const pkg = await loadShippedPlugin('teacher-component-design');
  const validated = validatePluginPackage(pkg);
  assert.equal(validated.manifest.id, 'teacher-component-design');
  assert.equal(validated.manifest.version, '6.2.0');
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
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
