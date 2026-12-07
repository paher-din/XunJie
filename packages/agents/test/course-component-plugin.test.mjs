import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { componentImportSchema } from '@xunjie/contracts/components';
import { buildConnectionComponentTool, buildCourseComponentTool as tool, legacyCourseComponentTool } from '../dist/teacher-assistant/component-tool.js';
import { exhibitDesign } from './fixtures/connection-display.mjs';
import { toolValidators } from '../../model-gateway/dist/chat-native.js';

const sample = JSON.parse(await readFile(new URL('./fixtures/bit-reading.json', import.meta.url)));
const evidence = JSON.parse(await readFile(new URL('./fixtures/evidence-choice.json', import.meta.url)));
const run = (input, toolCallId = randomUUID()) => tool.execute({ input, toolCallId }, { assertActive: async () => {} });

test('composes an authored graph, checking layout, port direction/type and deferred grading examples', async () => {
  const build = input => buildConnectionComponentTool.execute({ input, toolCallId:randomUUID() }, { assertActive:async () => {} });
  const design = exhibitDesign();
  assert.equal(toolValidators([tool.definition,buildConnectionComponentTool.definition]).get('build_connection_component')(design), true);
  const result = await build(design);
  assert.equal(result.outcome, 'success', result.summary);
  assert.equal(result.data.checksPassed, 3);
  assert.deepEqual(result.data.review.layout, ['资料来源 · 档案照片、路线图、说明文字','展柜 · 展陈面板']);
  assert.equal(componentImportSchema.parse(result.data.bundle).manifest.requiredCapabilities.length, 0);
  for (const [edit, reason] of [
    [d => { d.columns[0].nodes[1].ports[0].lane=1; }, /同一行/],
    [d => { d.columns[1].nodes[0].ports[1].lane=1; }, /同侧/],
    [d => { d.columns[0].nodes[0].ports[0].id='map'; }, /标识必须全局唯一/],
    [d => { d.solution[0].from='archive'; }, /已有输出/],
    [d => { d.solution[0].from='caption'; }, /类型不同/],
    [d => { d.solution[0].to='route'; }, /两个来源/],
    [d => { d.checks.pop(); }, /检查时才判错/],
    [d => { d.checks[2].expect='correct'; }, /实际为 incorrect/],
  ]) {
    const d=exhibitDesign(); edit(d);
    const r=await build(d);
    assert.equal(r.outcome,'error'); assert.match(r.summary,reason); assert.equal(r.data?.bundle,undefined);
  }
});

test('builds the reading card as a repeatable, importable component after checking the examples', async () => {
  assert.equal(toolValidators([tool.definition]).get(tool.definition.name)(sample), true);
  const id = randomUUID();
  const first = await run(sample, id);
  assert.deepEqual(await run(sample, id), first);
  assert.equal(first.outcome, 'success');
  assert.equal(first.data.checksPassed, 6);
  const { manifest, contentBase64 } = componentImportSchema.parse(first.data.bundle);
  const bytes = Buffer.from(contentBase64, 'base64');
  assert.equal(bytes.length, manifest.entry.byteLength);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.entry.sha256);
});

test('retains the positional tool for teachers with an earlier plugin version pinned', async () => {
  const run = input => legacyCourseComponentTool.execute({ input, toolCallId: randomUUID() }, { assertActive: async () => {} });
  const input = { title: '矩形面积', instruction: '输入两条边的长度。',
    controls: ['x', 'y'].map(id => ({ id, label: id, kind: 'number', min: 0, max: 100, initial: 1 })),
    outputs: [{ label: '面积', formula: 'x y *' }], checks: [{ inputs: [3, 5], expected: [15] }] };
  assert.equal((await run(input)).outcome, 'success');
  input.checks[0].expected = [8];
  assert.equal((await run(input)).outcome, 'error');
  input.outputs[0].formula = 'x undefined +';
  assert.equal((await run(input)).outcome, 'error');
});

test('checks all four-bit readings against an independent oracle and accepts reordered declarations', async () => {
  const design = structuredClone(sample);
  delete design.snapshot;
  design.inputs.reverse();
  design.checks = Array.from({ length: 16 }, (_, f) => ['unsigned', 'twos'].map(mode => ({
    id: 'case_' + f + '_' + mode, inputs: { mode, f }, expected: { decimal: mode === 'twos' && f >= 8 ? f - 16 : f },
  }))).flat();
  Object.assign(design.contrast, { before: 'case_8_unsigned', after: 'case_8_twos' });
  const result = await run(design);
  assert.equal(result.outcome, 'success', result.summary);
  assert.equal(result.data.checksPassed, 32);
  assert.equal(result.data.review.after, -8);
});

test('builds a material-based reasoning exercise with named choices and item-specific feedback', async () => {
  assert.equal(toolValidators([tool.definition]).get(tool.definition.name)(evidence), true);
  const built = await run(evidence);
  assert.equal(built.outcome, 'success', built.summary);
  assert.equal(built.data.review.observation, '判断依据');
  const design = structuredClone(evidence);
  delete design.outputs[0].responses.cause;
  assert.match((await run(design)).summary, /逐一对应/);
});

test('validates quantity and enum ports as well as bus wiring, without implicit conversion', async () => {
  const design = { title: '路程与用时', goal: '比较用时改变后速度如何变化', instruction: '改变用时，观察速度。',
    inputs: [{ id: 'distance', label: '路程', kind: 'number', min: 0, max: 500, unit: 'm', initial: 60 },
      { id: 'time', label: '用时', kind: 'number', min: 1, max: 90, unit: 's', initial: 10 }],
    outputs: [{ id: 'speed', label: '速度', kind: 'quantity', formula: 'distance time /', unit: 'm/s' }],
    contrast: { input: 'time', output: 'speed', before: 'fast', after: 'slow', effect: 'changes' },
    snapshot: { source: '测距表', timing: '一次测量结束', ports: [{ id: 'length', kind: 'number', unit: 'm', to: 'distance' }],
      frames: [{ label: '跑道', values: { length: 60 } }] },
    checks: [{ id: 'fast', inputs: { distance: 60, time: 10 }, expected: { speed: 6 } },
      { id: 'slow', inputs: { distance: 60, time: 20 }, expected: { speed: 3 } }] };
  assert.equal((await run(design)).outcome, 'success');
  design.snapshot.ports[0].unit = 'cm';
  assert.match((await run(design)).summary, /单位/);
  const choices = structuredClone(evidence);
  choices.inputs[0].initial = 'record';
  choices.snapshot = { source: '课堂作答', timing: '选项提交后',
    ports: [{ id: 'selection', kind: 'choice', options: ['record', 'cause'], to: 'claim' }],
    frames: choices.inputs[0].options.map(option => ({ label: option.label, values: { selection: option.id } })) };
  assert.equal((await run(choices)).outcome, 'success');
  choices.snapshot.ports[0].options[1] = 'other';
  assert.match((await run(choices)).summary, /选项标识/);
});

test('rejects wrong connections, unreachable cases, dangling references and misleading contrasts before producing an artifact', async () => {
  const mutations = [
    [s => { s.snapshot.ports[0].to = 'decimal'; }, /连接同类型的输入/],
    [s => { s.snapshot.ports[0].width = 5; }, /位宽或位序/],
    [s => { s.snapshot.ports[0].order = 'lsb-first'; }, /位宽或位序/],
    [s => { s.snapshot.ports.push({ ...s.snapshot.ports[0], id: 'also_f' }); }, /接收端口含重复/],
    [s => { s.snapshot.frames[0].values.f_out = '10x0'; }, /已确定/],
    [s => { s.snapshot.frames[0].values = {}; }, /采样端口不完整/],
    [s => { s.contrast.after = 'seven_twos'; }, /只改变/],
    [s => { s.contrast.effect = 'holds'; }, /不变量/],
    [s => { s.outputs[0].word = 'mode'; }, /位串输入/],
    [s => { s.checks[0].inputs.f = 9; }, /同一个样本/],
    [s => { s.checks[1].expected.decimal = 8; }, /预期 8，得到 -8/],
    [s => { s.checks[0].inputs = [8, 0]; }, /组件定义有误/],
    [s => { s.inputs.push({ id:'unused', kind:'number', label:'游离量', min:0, max:1, initial:0 });
      s.checks.forEach(c => { c.inputs.unused = 0; }); }, /未被任何观察输出使用/],
  ];
  for (const [change, reason] of mutations) {
    const design = structuredClone(sample); change(design);
    const result = await run(design);
    assert.equal(result.outcome, 'error', result.summary);
    assert.match(result.summary, reason); assert.equal(result.data?.bundle, undefined);
  }
});
