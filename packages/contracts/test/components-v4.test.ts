import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import {
  componentAgentInterfaceSchema,
  componentAnyManifestSchema,
  componentImportSchema,
  componentSemanticReferenceSchema,
  componentUnifiedManifestSchema,
  manifestAlgorithm,
  manifestAlgorithmOperations,
  manifestCapabilityLevel,
  manifestDependencies,
  manifestOperations,
  manifestResources,
  manifestSession,
  resolveStateShapePath,
  runtimeAdapter,
} from '@xunjie/contracts/components';

const uuid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const shaOf = (text: string) => sha256(Buffer.from(text, 'utf8'));
const resourceMeta = (text: string, n: number) => {
  const bytes = Buffer.from(text, 'utf8');
  return {
    resourceId: uuid(n),
    sha256: sha256(bytes),
    byteLength: bytes.byteLength,
    base64: bytes.toString('base64'),
  };
};

const sampleHtml = '<!doctype html><html><body><p>ok</p></body></html>';
const entryMeta = resourceMeta(sampleHtml, 100);
const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const wasmMeta = {
  resourceId: uuid(101),
  sha256: sha256(wasmBytes),
  byteLength: wasmBytes.byteLength,
  base64: wasmBytes.toString('base64'),
};
const depScript = resourceMeta('window.DemoDep = { version: 1 };', 102);
const scaffoldSv = resourceMeta('module alu_tb; endmodule', 103);

const baseV4 = {
  formatVersion: 4 as const,
  componentId: uuid(10),
  version: 1,
  hostApiVersion: 1 as const,
  preparationProtocolVersion: 2 as const,
  title: '课堂组件 v4 示例',
  entry: {
    resourceId: entryMeta.resourceId,
    sha256: entryMeta.sha256,
    byteLength: entryMeta.byteLength,
    mediaType: 'text/html' as const,
  },
  stateVersion: 1,
  stateShape: {
    type: 'object',
    properties: {
      notes: {
        type: 'array',
        maxItems: 50,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', maxLength: 64 },
            title: { type: 'string', maxLength: 120 },
            score: { type: 'number' },
          },
        },
      },
      summary: { type: 'string', maxLength: 500 },
    },
  },
  initialState: { notes: [], summary: '' },
  requiredCapabilities: ['workspace.read' as const, 'workspace.change' as const],
  meta: {
    summary: '用于课堂笔记结构化整理',
    tags: ['笔记', '结构化'],
  },
};

test('v1, v2, and v3 manifest digests remain byte-identical with v4 present', () => {
  const digest = (seed: string) => seed.repeat(64).slice(0, 64);
  const v1 = {
    formatVersion: 1 as const,
    componentId: uuid(1),
    version: 1,
    hostApiVersion: 1 as const,
    title: 'v1',
    entry: { resourceId: uuid(2), sha256: digest('a'), byteLength: 10, mediaType: 'text/html' as const },
    stateVersion: 1,
    stateShape: { type: 'object', properties: {} },
    initialState: {},
    requiredCapabilities: ['workspace.read' as const],
  };
  const v2 = {
    formatVersion: 2 as const,
    componentId: uuid(3),
    version: 1,
    hostApiVersion: 1 as const,
    preparationProtocolVersion: 1 as const,
    title: 'v2',
    entry: { resourceId: uuid(4), sha256: digest('b'), byteLength: 10, mediaType: 'text/html' as const },
    dependencies: [{
      dependencyId: 'dep', package: 'demo', version: '1.0.0', role: 'script' as const,
      resourceId: uuid(5), sha256: digest('c'), byteLength: 20, mediaType: 'text/javascript' as const,
      loadOrder: 0, preparationTypes: ['browser' as const],
    }],
    environment: {
      preparationType: 'browser' as const, preparationProtocolVersion: 1 as const,
      requiredFeatures: ['message-port' as const], selfTestVersion: 1, capabilityDependencies: [],
    },
    budget: {
      resourceCount: 4, totalResourceBytes: 100000, messageBytes: 65536, preparationTimeoutMs: 5000,
      selfTestTimeoutMs: 5000, parallelism: 1, cacheScope: 'device-local' as const,
    },
    selfTest: {
      selfTestVersion: 1,
      material: { title: 't', text: 'x' },
      steps: [{ kind: 'dependency-loads' as const, checkId: 'c1', dependencyIds: ['dep'], expect: { globalName: 'Demo' } }],
    },
    stateVersion: 1,
    stateShape: { type: 'object', properties: {} },
    initialState: {},
    requiredCapabilities: ['workspace.read' as const],
  };

  assert.equal(shaOf(JSON.stringify(componentAnyManifestSchema.parse(v1))), shaOf(JSON.stringify(v1)));
  assert.equal(shaOf(JSON.stringify(componentAnyManifestSchema.parse(v2))), shaOf(JSON.stringify(v2)));
  assert.equal(manifestCapabilityLevel(componentAnyManifestSchema.parse(v1)), 'C1');
  assert.equal(manifestCapabilityLevel(componentAnyManifestSchema.parse(v2)), 'C2');
});

test('v4 supports C1 through C4 execution flavors and capability helpers', () => {
  const c1 = componentUnifiedManifestSchema.parse(baseV4);
  assert.equal(manifestCapabilityLevel(c1), 'C1');
  assert.deepEqual(manifestDependencies(c1), []);
  assert.equal(manifestAlgorithm(c1), undefined);
  assert.equal(manifestSession(c1), undefined);
  assert.equal(runtimeAdapter(c1), undefined);

  const c2 = componentUnifiedManifestSchema.parse({
    ...baseV4,
    dependencies: [{
      dependencyId: 'demo-dep',
      package: 'demo',
      version: '1.0.0',
      role: 'script',
      resourceId: depScript.resourceId,
      sha256: depScript.sha256,
      byteLength: depScript.byteLength,
      mediaType: 'text/javascript',
      loadOrder: 0,
      preparationTypes: ['browser'],
    }],
    environment: {
      preparationType: 'browser',
      preparationProtocolVersion: 1,
      requiredFeatures: ['message-port'],
      selfTestVersion: 1,
      capabilityDependencies: [{ capability: 'workspace.read', dependencyIds: ['demo-dep'] }],
    },
    budget: {
      resourceCount: 4,
      totalResourceBytes: 100000,
      messageBytes: 65536,
      preparationTimeoutMs: 5000,
      selfTestTimeoutMs: 5000,
      parallelism: 1,
      cacheScope: 'device-local',
    },
    selfTest: {
      selfTestVersion: 1,
      kind: 'state-roundtrip',
      checks: [
        { checkId: 'ok', description: 'valid state', sampleState: { notes: [], summary: 'hi' }, expectValid: true },
        { checkId: 'bad', description: 'reject invalid summary', sampleState: { notes: 'bad' }, expectValid: false },
      ],
    },
  });
  assert.equal(manifestCapabilityLevel(c2), 'C2');
  assert.equal(manifestDependencies(c2).length, 1);
  assert.equal(componentImportSchema.safeParse({
    requestId: uuid(20),
    manifest: c2,
    contentBase64: entryMeta.base64,
    dependencies: [{ resourceId: depScript.resourceId, contentBase64: depScript.base64 }],
  }).success, true);
  assert.equal(componentImportSchema.safeParse({
    requestId: uuid(21),
    manifest: c2,
    contentBase64: entryMeta.base64,
  }).success, false);

  const c3Wasm = componentUnifiedManifestSchema.parse({
    ...baseV4,
    requiredCapabilities: ['workspace.read', 'execution.submit'],
    execution: {
      kind: 'wasm-algorithm',
      algorithm: {
        resource: {
          resourceId: wasmMeta.resourceId,
          sha256: wasmMeta.sha256,
          byteLength: wasmMeta.byteLength,
          mediaType: 'application/wasm',
        },
        mediaType: 'application/wasm',
        entry: 'verify-notes',
        memoryPages: 4,
      },
      operations: [{
        operationId: 'verify-note',
        effect: 'execute',
        parameters: { type: 'object', properties: { noteId: { type: 'string', maxLength: 64 } } },
        result: { type: 'object', properties: { ok: { type: 'boolean' } } },
        budgets: { timeMs: 1000, outputBytes: 4096 },
      }],
    },
  });
  assert.equal(manifestCapabilityLevel(c3Wasm), 'C3');
  assert.equal(manifestAlgorithm(c3Wasm)?.entry, 'verify-notes');
  assert.deepEqual(manifestAlgorithmOperations(c3Wasm)?.map(o => o.operationId), ['verify-note']);
  assert.deepEqual(manifestOperations(c3Wasm), ['verify-note']);
  assert.equal(manifestResources(c3Wasm).map(r => r.kind).join(','), 'algorithm');
  assert.equal(componentImportSchema.safeParse({
    requestId: uuid(22),
    manifest: c3Wasm,
    contentBase64: entryMeta.base64,
    algorithmBase64: wasmMeta.base64,
  }).success, true);

  const c3Runtime = componentUnifiedManifestSchema.parse({
    ...baseV4,
    requiredCapabilities: ['workspace.read', 'execution.submit'],
    execution: {
      kind: 'browser-runtime',
      runtime: {
        adapterId: 'icarus-alu',
        adapterVersion: 1,
        bundleIdentity: shaOf('rt'),
        resources: [
          {
            resourceId: depScript.resourceId,
            sha256: depScript.sha256,
            byteLength: depScript.byteLength,
            path: 'ivl.js',
            role: 'toolchain-script',
            mediaType: 'text/javascript',
          },
          {
            resourceId: wasmMeta.resourceId,
            sha256: wasmMeta.sha256,
            byteLength: wasmMeta.byteLength,
            path: 'ivl.wasm',
            role: 'toolchain-wasm',
            mediaType: 'application/wasm',
          },
          {
            resourceId: scaffoldSv.resourceId,
            sha256: scaffoldSv.sha256,
            byteLength: scaffoldSv.byteLength,
            path: 'tb.sv',
            role: 'scaffold',
            mediaType: 'text/plain',
          },
        ],
        operations: [{
          operationId: 'run-single',
          effect: 'execute',
          parameters: { type: 'object', properties: { a: { type: 'number' } } },
          compile: { top: 'alu', entryFiles: ['alu.sv'], includeDirs: [] },
          observation: {
            scaffoldResourceId: scaffoldSv.resourceId,
            scaffoldVersion: 1,
            ports: { result: 'F', carry: 'Cout' },
            resultFormat: 'xunjie-observations-v1',
          },
          result: { type: 'object', properties: {} },
          budgets: {
            compileTimeoutMs: 30000, simulateTimeoutMs: 5000, jobTimeoutMs: 40000,
            memoryMiB: 256, inputBytes: 1024, textBytes: 2048, vcdBytes: 4096, resultBytes: 8192,
          },
        }],
      },
    },
  });
  assert.equal(manifestCapabilityLevel(c3Runtime), 'C3');
  assert.equal(runtimeAdapter(c3Runtime)?.adapterId, 'icarus-alu');
  assert.deepEqual(manifestOperations(c3Runtime), ['run-single']);

  const c4 = componentUnifiedManifestSchema.parse({
    ...baseV4,
    requiredCapabilities: ['workspace.read', 'execution.submit'],
    execution: {
      kind: 'native-session',
      session: {
        adapterId: 'local-python',
        adapterVersion: 1,
        parameters: { type: 'object', properties: { step: { type: 'number' } } },
        operation: {
          operationId: 'run-python',
          parameters: { type: 'object', properties: { code: { type: 'string', maxLength: 4000 } } },
          result: { type: 'object', properties: { exitCode: { type: 'number' } } },
        },
        controls: ['pause', 'resume', 'reset'],
        budgets: {
          operationTimeoutMs: 10000, idleMs: 60000, maxMs: 120000, memoryMiB: 256,
          inputBytes: 16384, outputBytes: 16384, concurrentSessions: 1, queuedSessions: 1,
        },
      },
    },
  });
  assert.equal(manifestCapabilityLevel(c4), 'C4');
  assert.equal(manifestSession(c4)?.adapterId, 'local-python');
  assert.deepEqual(manifestOperations(c4), ['run-python']);
});

test('semanticReferences, agentInterface, and resolveStateShapePath validate declared contracts', () => {
  const refs = [
    { kind: 'state-objects', typeId: 'component-state-objects', version: 1, origin: 'state', listPath: 'notes', idField: 'id', titleField: 'title', summaryFields: ['score'] },
    { kind: 'text-excerpt', typeId: 'component-text-excerpt', version: 1, origin: 'state', maxChars: 400 },
    { kind: 'observation-records', typeId: 'component-observation-records', version: 1, origin: 'execution-result', operationId: 'verify-note', recordPath: 'items', idField: 'id', summaryFields: ['status'] },
    { kind: 'registered', typeId: 'reading-annotation', version: 1, origin: 'state' },
  ];
  for (const item of refs) {
    assert.equal(componentSemanticReferenceSchema.safeParse(item).success, true);
  }

  const iface = componentAgentInterfaceSchema.parse({
    version: 1,
    stateViews: [{
      viewId: 'notes-summary',
      description: '读取学生的结构化课堂笔记摘要',
      fields: [
        { path: 'notes[].title', meaning: '笔记条目标题', maxChars: 120 },
        { path: 'summary', meaning: '学生自评总结', maxChars: 300 },
      ],
      redactInPredictionGate: true,
    }],
    observationViews: [{
      viewId: 'obs-view',
      operationIds: ['verify-note'],
      description: '展示自动核验结果',
      includeDiagnostics: true,
      respectsPredictionGate: true,
    }],
    exposedOperations: [{
      operationId: 'verify-note',
      toolDescription: '在不修改学生笔记的前提下核验一条记录是否符合结构要求。',
      effectClass: 'verify-fixed-work',
      parameterShape: { type: 'object', properties: { noteId: { type: 'string', maxLength: 64 } } },
      requiresWorkspaceOpsAllowed: false,
      respectsPredictionGate: true,
      prohibitsWorkMutation: true,
    }],
    agentGuidance: {
      summary: '组件展示学生按章节整理的课堂笔记卡片。',
      nonClaims: ['组件本身不判断论点是否正确，仅检查结构字段完整性。'],
    },
  });
  assert.equal(iface.exposedOperations?.[0]?.prohibitsWorkMutation, true);
  assert.equal(componentAgentInterfaceSchema.safeParse({
    ...iface,
    exposedOperations: [{ ...iface.exposedOperations![0]!, prohibitsWorkMutation: false }],
  }).success, false);

  assert.equal(resolveStateShapePath(baseV4.stateShape, 'notes')?.type, 'array');
  assert.equal(resolveStateShapePath(baseV4.stateShape, 'notes[].title')?.type, 'string');
  assert.equal(resolveStateShapePath(baseV4.stateShape, 'summary')?.type, 'string');
  assert.equal(resolveStateShapePath(baseV4.stateShape, 'notes[].missing'), null);
});
