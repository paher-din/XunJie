import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createComponentWorkflow } from '../dist/teacher-assistant/component-workflow.js';
import { repairedSubmission } from '../dist/teacher-assistant/component-revision.js';

function createMemorySession() {
  const calls = new Map();
  const read = async id => calls.get(id) ?? null;
  const run = async (tool, input, turnId = randomUUID(), originId, askChoice = 'confirm') => {
    const toolCallId = randomUUID();
    const res = await tool.execute(
      { toolCallId, name: tool.definition.name, input },
      {
        turnId,
        originInputId: originId,
        signal: new AbortController().signal,
        async assertActive() {},
        async ask() {
          return { kind: 'answered', questionId: randomUUID(), answer: { kind: 'choice', optionId: askChoice } };
        },
      },
    );
    calls.set(toolCallId, { toolCallId, name: tool.definition.name, state: 'closed', input, result: res });
    return { id: toolCallId, result: res };
  };
  return { read, run, calls };
}

test('v6 component workflow supports inventory, contract detail preflight, and summary/refs metadata', async () => {
  const s = createMemorySession();
  const componentId = randomUUID();
  const tools = await createComponentWorkflow(s.read, undefined, undefined, randomUUID(), true, true, {
    contractAudit: true,
    listLibraryComponents: async query => ({
      items: [{
        componentId,
        status: 'active',
        origin: 'authored',
        title: '课堂论证卡片',
        summary: '引导学生按论点-证据结构梳理阅读卡片',
        tags: ['写作', '论证'],
        capabilityLevel: 'C1',
        formatVersion: 4,
        latestVersion: 2,
        activeDraftId: null,
        validationValid: true,
        errorCount: 0,
        warningCount: 0,
        usageCount: 3,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }].filter(item => !query || item.title.includes(query)),
    }),
  });

  const planner = tools.find(t => t.definition.name === 'design_course_component');
  assert.ok(planner);

  const inv = await s.run(planner, { mode: 'inventory', query: '论证' });
  assert.equal(inv.result.outcome, 'success');
  assert.equal(inv.result.data.items.length, 1);
  assert.equal(inv.result.data.items[0].componentId, componentId);

  const ask = await s.run(planner, { mode: 'ask', question: '学生需要对比哪几类史料？', options: ['正反对比', '时间线'] }, undefined, undefined, 'option-1');
  assert.equal(ask.result.outcome, 'success');

  const confirm = await s.run(planner, {
    mode: 'confirm',
    plan: {
      title: '论证卡片整理',
      goal: '让学生梳理阅读材料的论点与依据并核对结构。',
      activity: '添加卡片并选择对应依据句。',
      feedback: '点击检查后提示缺漏依据。',
      evidence: '至少两张完整卡片通过自检。',
    },
  });
  assert.equal(confirm.result.outcome, 'success');
  const planId = confirm.id;

  const baseDesign = {
    materials: '阅读文本在左侧，卡片区在右侧。',
    layout: '桌面端双栏对照；窄屏上下顺序排列。',
    narrowLayout: '先阅读片段，再在下方添加卡片。',
    interaction: '点击添加按钮创建卡片，填写标题和依据后提交核对。',
  };
  const baseChecks = [{
    name: '添加卡片并核对',
    steps: [
      { action: 'click', target: 'add-card' },
      { action: 'fill', target: 'card-title', value: '论点一' },
      { action: 'text', target: 'feedback', contains: '已保存' },
    ],
  }];
  const baseAudit = {
    coverage: { activity: '添加卡片并核对', feedback: '添加卡片并核对', evidence: '添加卡片并核对' },
    presentation: { direction: '左材料右卡片，先读再填', materialId: 'reading-pane', entryId: 'add-card' },
    returnPaths: [],
    outputFormatVersion: 4,
    summary: '结构化论证梳理组件',
    tags: ['写作'],
    stateShape: {
      type: 'object',
      properties: {
        cards: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', maxLength: 64 },
              title: { type: 'string', maxLength: 120 },
            },
          },
        },
      },
    },
  };

  // Invalid semanticReferences path is caught during preflight
  const badDetail = await s.run(planner, {
    mode: 'detail',
    planId,
    design: baseDesign,
    requiredActions: ['click', 'fill'],
    checks: baseChecks,
    ...baseAudit,
    semanticReferences: [{
      kind: 'state-objects',
      typeId: 'component-state-objects',
      version: 1,
      origin: 'state',
      listPath: 'wrongPath',
      idField: 'id',
      titleField: 'title',
      summaryFields: ['title'],
    }],
  });
  assert.equal(badDetail.result.outcome, 'error');
  assert.match(badDetail.result.summary, /wrongPath/);

  // Valid v4 contracts pass and expose counts in detail view
  const goodDetail = await s.run(planner, {
    mode: 'detail',
    planId,
    design: baseDesign,
    requiredActions: ['click', 'fill'],
    checks: baseChecks,
    ...baseAudit,
    semanticReferences: [{
      kind: 'state-objects',
      typeId: 'component-state-objects',
      version: 1,
      origin: 'state',
      listPath: 'cards',
      idField: 'id',
      titleField: 'title',
      summaryFields: ['title'],
    }],
    agentInterface: {
      version: 1,
      stateViews: [{
        viewId: 'cards-view',
        description: '读取学生的论点卡片标题',
        fields: [{ path: 'cards[].title', meaning: '卡片标题', maxChars: 120 }],
      }],
      agentGuidance: {
        summary: '展示学生整理的论点卡片。',
        nonClaims: ['组件本身不对论点质量做最终定性评分。'],
      },
    },
  });
  assert.equal(goodDetail.result.outcome, 'success');
  assert.equal(goodDetail.result.data.outputFormatVersion, 4);
  assert.equal(goodDetail.result.data.view.semanticReferencesCount, 1);
  assert.equal(goodDetail.result.data.view.agentInterfaceSummary, '展示学生整理的论点卡片。');
  const builder = tools.find(tool => tool.definition.name === 'build_course_component');
  const failed = await s.run(builder, {
    designId: goodDetail.id, markup: '<p>阅读片段</p>', css: '', script: 'void 0;',
    work: { shape: { type: 'object', properties: { cards: { type: 'array', maxItems: 5, items: {} } } }, initial: { cards: [] } },
  });
  assert.equal(failed.result.outcome, 'error');
  assert.match(failed.result.summary, /work\.shape\.properties\.cards\.items\.type/);
  assert.equal(failed.result.data.componentDraft, true);
  const fixed = await s.run(builder, { mode: 'repair', designId: goodDetail.id, draftId: failed.id, edits: [],
    work: { shape: baseAudit.stateShape, initial: { cards: 'wrong type' } } });
  assert.match(fixed.result.summary, /work\.initial/);
  assert.equal(fixed.result.data.sourceDraftId, failed.id);
  const next = await repairedSubmission(fixed.id, [{field:'markup',before:'阅读片段',after:'观察材料'}], s.read);
  assert.deepEqual(next.code.work.shape, baseAudit.stateShape);
  assert.equal(next.code.markup, '<p>观察材料</p>');
});

test('component design reads the selected workspace source in bounded pages', async () => {
  const session = createMemorySession();
  const source = 'a'.repeat(6100);
  const tools = await createComponentWorkflow(session.read, undefined, undefined, randomUUID(), true, true, {
    contractAudit: true,
    workspaceSource: async section => { assert.equal(section, 'markup'); return source; },
  });
  const planner = tools.find(tool => tool.definition.name === 'design_course_component');
  const first = await session.run(planner, { mode: 'workspaceSource', section: 'markup' });
  const rest = await session.run(planner, { mode: 'workspaceSource', section: 'markup', offset: first.result.data.nextOffset });
  assert.equal(first.result.data.excerpt.length, 6000);
  assert.equal(rest.result.data.nextOffset, null);
  assert.equal(first.result.data.excerpt + rest.result.data.excerpt, source);
});
