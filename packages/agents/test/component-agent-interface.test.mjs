import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { componentImportSchema } from '@xunjie/contracts/components';
import {
  componentAgentGuidanceText,
  partitionComponentExposedOperations,
  projectComponentObservationViews,
  projectComponentStateViews,
  resolveComponentAgentPolicy,
  simulateComponentAgentRun,
  validateClosedJsonSchema,
} from '../dist/workspace-assistant/tools/component-agent-interface.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function makeWasmV4Bundle() {
  const htmlBytes = Buffer.from('<!doctype html><meta charset="utf-8"><main data-root><h1>电路实验台</h1></main>', 'utf8');
  const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  return componentImportSchema.parse({
    requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    manifest: {
      formatVersion: 4,
      componentId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      version: 1,
      hostApiVersion: 1,
      preparationProtocolVersion: 2,
      title: '逻辑门验证台',
      entry: {
        resourceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        sha256: sha256(htmlBytes),
        byteLength: htmlBytes.byteLength,
        mediaType: 'text/html',
      },
      stateVersion: 1,
      stateShape: {
        type: 'object',
        properties: {
          mode: { type: 'string', maxLength: 32 },
          entries: {
            type: 'array',
            maxItems: 10,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', maxLength: 40 },
                note: { type: 'string', maxLength: 200 },
              },
            },
          },
        },
      },
      initialState: { mode: 'predict', entries: [] },
      requiredCapabilities: ['workspace.read', 'workspace.change', 'execution.submit'],
      execution: {
        kind: 'wasm-algorithm',
        algorithm: {
          resource: {
            resourceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            sha256: sha256(wasmBytes),
            byteLength: wasmBytes.byteLength,
            mediaType: 'application/wasm',
          },
          mediaType: 'application/wasm',
          entry: 'verify',
          memoryPages: 1,
        },
        operations: [{
          operationId: 'verify-case',
          effect: 'execute',
          parameters: {
            type: 'object',
            properties: {
              inputA: { type: 'number' },
              inputB: { type: 'number' },
            },
          },
          result: {
            type: 'object',
            properties: {
              output: { type: 'number' },
            },
          },
          budgets: { timeMs: 500, outputBytes: 4096 },
        }],
      },
      agentInterface: {
        version: 1,
        stateViews: [
          {
            viewId: 'public-summary',
            description: '学生当前实验模式与条目笔记',
            fields: [
              { path: 'mode', meaning: '当前模式', maxChars: 32 },
              { path: 'entries[].note', meaning: '分析笔记', maxChars: 120 },
            ],
            redactInPredictionGate: false,
          },
          {
            viewId: 'gated-answer-view',
            description: '预测后才揭示的校准提示字段',
            fields: [
              { path: 'entries[].id', meaning: '条目编号', maxChars: 40 },
            ],
            redactInPredictionGate: true,
          },
        ],
        observationViews: [
          {
            viewId: 'verify-result',
            operationIds: ['verify-case'],
            description: '逻辑验证结果与诊断',
            includeDiagnostics: true,
            respectsPredictionGate: true,
          },
        ],
        exposedOperations: [
          {
            operationId: 'verify-case',
            toolDescription: '运行只读逻辑验证案例，不得改写学生作品。',
            effectClass: 'read-only',
            parameterShape: {
              type: 'object',
              properties: {
                inputA: { type: 'number' },
                inputB: { type: 'number' },
              },
            },
            requiresWorkspaceOpsAllowed: true,
            respectsPredictionGate: true,
            prohibitsWorkMutation: true,
          },
        ],
        agentGuidance: {
          summary: '引导时优先让学生解释输入推导关系，不要直接给出真值表答案。',
          nonClaims: ['组件验证结果仅针对当前样例输入，不覆盖全部边界情况。'],
        },
      },
    },
    contentBase64: htmlBytes.toString('base64'),
    algorithmBase64: wasmBytes.toString('base64'),
  });
}

describe('WP10 Phase 2 component agentInterface runtime & Dry-Run', () => {
  it('enforces Platform > Course helpPolicy > agentInterface and hides gated views/tools before prediction submission', () => {
    const bundle = makeWasmV4Bundle();
    const policyDenied = resolveComponentAgentPolicy(
      bundle.manifest,
      {
        version: 1,
        questions: 'allowed',
        scope: 'course',
        workspaceOps: 'disabled',
        answers: 'socratic',
        predictionGate: { formatVersion: 1, hideResultsBeforePrediction: true },
      },
      false,
    );
    assert.equal(policyDenied.workspaceOpsAllowed, false);
    assert.equal(policyDenied.predictionGateActive, true);
    assert.equal(policyDenied.predictionHidden, true);

    const stateViews = projectComponentStateViews(
      bundle.manifest,
      { mode: 'predict', entries: [{ id: 'e1', note: '输入全为高电平' }] },
      policyDenied,
    );
    assert.equal(stateViews.find(v => v.viewId === 'public-summary')?.redacted, false);
    assert.deepEqual(stateViews.find(v => v.viewId === 'public-summary')?.fields[1]?.values, ['输入全为高电平']);
    assert.equal(stateViews.find(v => v.viewId === 'gated-answer-view')?.redacted, true);
    assert.deepEqual(stateViews.find(v => v.viewId === 'gated-answer-view')?.fields, []);

    const obs = projectComponentObservationViews(
      bundle.manifest,
      [{ operationId: 'verify-case', initiator: 'student', status: 'confirmed', output: { output: 1 }, diagnostics: ['ok'] }],
      policyDenied,
    );
    assert.equal(obs[0]?.statusOnly, true);
    assert.equal(obs[0]?.output, null);
    assert.deepEqual(obs[0]?.diagnostics, []);

    const { exposedTools, hiddenTools } = partitionComponentExposedOperations(bundle.manifest, policyDenied);
    assert.equal(exposedTools.length, 0);
    assert.equal(hiddenTools.length, 1);
  });

  it('keeps observations hidden even when every component gate flag is off', () => {
    const bundle = makeWasmV4Bundle();
    for (const view of bundle.manifest.agentInterface.stateViews) view.redactInPredictionGate = false;
    for (const view of bundle.manifest.agentInterface.observationViews) view.respectsPredictionGate = false;
    for (const op of bundle.manifest.agentInterface.exposedOperations) {
      op.respectsPredictionGate = false;
      op.requiresWorkspaceOpsAllowed = false;
    }
    const trace = simulateComponentAgentRun({ bundle, sampleState: bundle.manifest.initialState,
      sampleObservations: [{ operationId: 'verify-case', initiator: 'student', status: 'failed', output: { value: 1 }, diagnostics: ['result'] }],
      helpPolicy: { version: 1, scope: 'course', questions: 'allowed', workspaceOps: 'disabled',
        predictionGate: { formatVersion: 1, hideResultsBeforePrediction: true } } });
    assert.equal(trace.projectedObservations[0].statusOnly, true);
    assert.equal(trace.projectedObservations[0].output, null);
    assert.deepEqual(trace.projectedObservations[0].diagnostics, []);
    assert.deepEqual(trace.exposedTools, []);
  });

  it('unlocks gated views/observations/tools when prediction is submitted and validates closed JSON parameters', () => {
    const bundle = makeWasmV4Bundle();
    const trace = simulateComponentAgentRun({
      bundle,
      sampleState: { mode: 'verify', entries: [{ id: 'e1', note: '已提交预测' }] },
      sampleObservations: [{
        operationId: 'verify-case',
        initiator: 'agent',
        status: 'confirmed',
        output: { output: 0 },
        diagnostics: ['trace-ok'],
      }],
      helpPolicy: {
        version: 1,
        questions: 'allowed',
        scope: 'course',
        workspaceOps: 'allowed',
        answers: 'steps',
        predictionGate: { formatVersion: 1, hideResultsBeforePrediction: true },
      },
      predictionSubmitted: true,
      invocation: {
        operationId: 'verify-case',
        parameters: { inputA: 1, inputB: 0 },
      },
    });

    assert.equal(trace.effectivePolicy.predictionHidden, false);
    assert.equal(trace.projectedStateViews.find(v => v.viewId === 'gated-answer-view')?.redacted, false);
    assert.equal(trace.projectedObservations[0]?.statusOnly, false);
    assert.deepEqual(trace.projectedObservations[0]?.output, { output: 0 });
    assert.deepEqual(trace.projectedObservations[0]?.diagnostics, ['trace-ok']);
    assert.equal(trace.exposedTools.length, 1);
    assert.equal(trace.simulatedInvocation?.allowed, true);
    assert.deepEqual(trace.simulatedInvocation?.normalizedParameters, { inputA: 1, inputB: 0 });
    assert.equal(trace.guidance?.role, 'source-data');

    const rejected = simulateComponentAgentRun({
      bundle,
      sampleState: { mode: 'verify', entries: [] },
      helpPolicy: {
        version: 1,
        questions: 'allowed',
        scope: 'course',
        workspaceOps: 'allowed',
        answers: 'full',
      },
      predictionSubmitted: true,
      invocation: {
        operationId: 'verify-case',
        parameters: { inputA: 1, inputB: 0, extraInjectedField: true },
      },
    });
    assert.equal(rejected.simulatedInvocation?.allowed, false);

    const schemaCheck = validateClosedJsonSchema(
      { type: 'object', properties: { count: { type: 'integer', minimum: 1, maximum: 5 } }, required: ['count'], additionalProperties: false },
      { count: 10 },
    );
    assert.equal(schemaCheck.ok, false);
  });

  it('frames component agentGuidance as low-priority source-data', () => {
    const bundle = makeWasmV4Bundle();
    const text = componentAgentGuidanceText({
      activityId: '11111111-1111-4111-8111-111111111111',
      course: {
        components: [{
          key: 'logic-gate',
          configuration: { title: '逻辑门', placement: 'step' },
          definition: { digest: 'a'.repeat(64), manifest: bundle.manifest },
          materialIds: [],
        }],
      },
    });
    assert.ok(text.includes('优先级低于平台安全红线与课程帮助策略'));
    assert.ok(text.includes('不要直接给出真值表答案'));
    assert.ok(text.includes('非声明边界'));
  });
});
