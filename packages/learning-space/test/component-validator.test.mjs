import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { validateComponentPackage } from '../dist/courses/component-validator.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function packText(text) {
  const bytes = Buffer.from(text, 'utf8');
  return {
    resourceId: randomUUID(),
    sha256: sha256(bytes),
    byteLength: bytes.byteLength,
    base64: bytes.toString('base64'),
    bytes,
  };
}

function makeC1V4(opts = {}) {
  const html = opts.html ?? '<!doctype html><html><body><h1>Demo</h1></body></html>';
  const stateShape = opts.stateShape ?? {
    type: 'object',
    properties: {
      cards: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', maxLength: 64 },
            title: { type: 'string', maxLength: 120 },
          },
        },
      },
    },
  };
  const initialState = 'initialState' in opts ? opts.initialState : { cards: [] };
  const summary = 'summary' in opts ? opts.summary : '课堂卡片整理组件';
  const semanticReferences = 'semanticReferences' in opts ? opts.semanticReferences : [{
    kind: 'state-objects',
    typeId: 'component-state-objects',
    version: 1,
    origin: 'state',
    listPath: 'cards',
    idField: 'id',
    titleField: 'title',
    summaryFields: ['title'],
  }];
  const agentInterface = 'agentInterface' in opts ? opts.agentInterface : {
    version: 1,
    stateViews: [{
      viewId: 'cards-view',
      description: '阅读学生整理的卡片清单',
      fields: [{ path: 'cards[].title', meaning: '卡片标题', maxChars: 120 }],
    }],
    agentGuidance: {
      summary: '展示学生整理的课堂卡片。',
      nonClaims: ['组件状态不代表教师最终评分。'],
    },
  };
  const selfTest = 'selfTest' in opts ? opts.selfTest : {
    selfTestVersion: 1,
    kind: 'state-roundtrip',
    checks: [
      { checkId: 'valid-1', description: '有效状态', sampleState: { cards: [{ id: 'c1', title: '概念' }] }, expectValid: true },
      { checkId: 'invalid-1', description: '非法状态应被拒绝', sampleState: { cards: 'not-array' }, expectValid: false },
    ],
  };
  const requiredCapabilities = opts.requiredCapabilities ?? ['workspace.read', 'workspace.change'];
  const entry = packText(html);
  return {
    requestId: randomUUID(),
    manifest: {
      formatVersion: 4,
      componentId: randomUUID(),
      version: 1,
      hostApiVersion: 1,
      preparationProtocolVersion: 2,
      title: '卡片整理组件',
      entry: {
        resourceId: entry.resourceId,
        sha256: entry.sha256,
        byteLength: entry.byteLength,
        mediaType: 'text/html',
      },
      stateVersion: 1,
      stateShape,
      initialState,
      requiredCapabilities,
      ...(summary !== undefined ? { meta: { summary, tags: ['梳理'] } } : {}),
      ...(semanticReferences !== undefined ? { semanticReferences } : {}),
      ...(agentInterface !== undefined ? { agentInterface } : {}),
      ...(selfTest !== undefined ? { selfTest } : {}),
    },
    contentBase64: entry.base64,
  };
}

test('valid C1 v4 bundle passes L1 & produces zero warnings when contracts & selfTest are complete', () => {
  const bundle = makeC1V4();
  const report = validateComponentPackage(bundle, {
    authoredSource: {
      markup: '<main>Demo</main>',
      css: 'main{color:var(--ink);background:var(--canvas);}',
      script: 'window.courseWork.onRestore(s => s);',
    },
  });
  assert.equal(report.valid, true);
  assert.equal(report.capabilityLevel, 'C1');
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.warnings, []);
});

test('detects resource tampering (byteLength, sha256, invalid base64, invalid UTF-8, invalid WASM magic)', () => {
  const badLen = makeC1V4();
  badLen.manifest.entry.byteLength += 1;
  assert.ok(validateComponentPackage(badLen).errors.some(e => e.code === 'RESOURCE_BYTE_LENGTH_MISMATCH'));

  const badSha = makeC1V4();
  badSha.manifest.entry.sha256 = '0'.repeat(64);
  assert.ok(validateComponentPackage(badSha).errors.some(e => e.code === 'RESOURCE_SHA256_MISMATCH'));

  const badBase64 = makeC1V4();
  badBase64.contentBase64 = 'not!valid!base64===';
  assert.ok(validateComponentPackage(badBase64).errors.some(e => e.code === 'RESOURCE_BASE64_INVALID'));

  const badUtf8Bytes = Buffer.from([0xff, 0xfe, 0xfd]);
  const badUtf8 = makeC1V4();
  badUtf8.manifest.entry = {
    resourceId: badUtf8.manifest.entry.resourceId,
    sha256: sha256(badUtf8Bytes),
    byteLength: badUtf8Bytes.byteLength,
    mediaType: 'text/html',
  };
  badUtf8.contentBase64 = badUtf8Bytes.toString('base64');
  assert.ok(validateComponentPackage(badUtf8).errors.some(e => e.code === 'RESOURCE_INVALID_UTF8'));

  const fakeWasmBytes = Buffer.from('not-wasm', 'utf8');
  const entry = packText('<!doctype html><body>c3</body>');
  const badWasm = {
    requestId: randomUUID(),
    manifest: {
      formatVersion: 4,
      componentId: randomUUID(),
      version: 1,
      hostApiVersion: 1,
      preparationProtocolVersion: 2,
      title: 'C3 bad wasm',
      entry: { resourceId: entry.resourceId, sha256: entry.sha256, byteLength: entry.byteLength, mediaType: 'text/html' },
      stateVersion: 1,
      stateShape: { type: 'object', properties: {} },
      initialState: {},
      requiredCapabilities: ['workspace.read', 'execution.submit'],
      execution: {
        kind: 'wasm-algorithm',
        algorithm: {
          resource: {
            resourceId: randomUUID(),
            sha256: sha256(fakeWasmBytes),
            byteLength: fakeWasmBytes.byteLength,
            mediaType: 'application/wasm',
          },
          mediaType: 'application/wasm',
          entry: 'verify',
          memoryPages: 2,
        },
        operations: [{
          operationId: 'verify',
          effect: 'execute',
          parameters: { type: 'object', properties: {} },
          result: { type: 'object', properties: {} },
          budgets: { timeMs: 1000, outputBytes: 1024 },
        }],
      },
    },
    contentBase64: entry.base64,
    algorithmBase64: fakeWasmBytes.toString('base64'),
  };
  assert.ok(validateComponentPackage(badWasm).errors.some(e => e.code === 'WASM_MAGIC_INVALID'));
});

test('blocks forbidden network/storage APIs and JS syntax errors in entry HTML & authoredSource', () => {
  const withFetch = makeC1V4({ html: '<script>fetch("https://evil.example")</script>' });
  assert.ok(validateComponentPackage(withFetch).errors.some(e => e.code === 'FORBIDDEN_FETCH_API'));

  const withStorage = makeC1V4({ html: '<script>localStorage.setItem("k","v")</script>' });
  assert.ok(validateComponentPackage(withStorage).errors.some(e => e.code === 'FORBIDDEN_WEB_STORAGE'));

  const withCookie = makeC1V4({ html: '<script>document.cookie="a=1"</script>' });
  assert.ok(validateComponentPackage(withCookie).errors.some(e => e.code === 'FORBIDDEN_COOKIE_ACCESS'));

  const withExternal = makeC1V4({ html: '<script src="https://cdn.example/lib.js"></script>' });
  assert.ok(validateComponentPackage(withExternal).errors.some(e => e.code === 'FORBIDDEN_EXTERNAL_URL'));

  const syntaxErr = makeC1V4();
  const report = validateComponentPackage(syntaxErr, {
    authoredSource: {
      markup: '<p>x</p>',
      css: 'p{color:var(--ink)}',
      script: 'function broken( { return 1; }',
    },
  });
  assert.equal(report.valid, false);
  assert.ok(report.errors.some(e => e.code === 'SCRIPT_SYNTAX_ERROR'));
});

test('validates semanticReferences, agentInterface paths/operations, and unknown adapters', () => {
  const badRefPath = makeC1V4({
    semanticReferences: [{
      kind: 'state-objects',
      typeId: 'component-state-objects',
      version: 1,
      origin: 'state',
      listPath: 'missingList',
      idField: 'id',
      titleField: 'title',
      summaryFields: ['title'],
    }],
  });
  assert.ok(validateComponentPackage(badRefPath).errors.some(e => e.code === 'SEMANTIC_REF_INVALID_LIST_PATH'));

  const badRefField = makeC1V4({
    semanticReferences: [{
      kind: 'state-objects',
      typeId: 'component-state-objects',
      version: 1,
      origin: 'state',
      listPath: 'cards',
      idField: 'id',
      titleField: 'title',
      summaryFields: ['nonexistent'],
    }],
  });
  assert.ok(validateComponentPackage(badRefField).errors.some(e => e.code === 'SEMANTIC_REF_MISSING_ITEM_FIELDS'));

  const badAdapterRef = makeC1V4({
    semanticReferences: [{
      kind: 'registered',
      typeId: 'unregistered-adapter',
      version: 1,
      origin: 'state',
    }],
  });
  assert.ok(validateComponentPackage(badAdapterRef).errors.some(e => e.code === 'SEMANTIC_REF_UNKNOWN_ADAPTER'));

  const badStateView = makeC1V4({
    agentInterface: {
      version: 1,
      stateViews: [{
        viewId: 'bad',
        description: 'bad path',
        fields: [{ path: 'cards[].nope', meaning: 'missing', maxChars: 100 }],
      }],
    },
  });
  const badIfaceReport = validateComponentPackage(badStateView);
  assert.ok(badIfaceReport.errors.some(e => e.code === 'AGENT_STATE_VIEW_UNKNOWN_PATH'));

  const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const c3Entry = packText('<!doctype html><body>c3</body>');
  const c3BadIface = {
    requestId: randomUUID(),
    manifest: {
      formatVersion: 4,
      componentId: randomUUID(),
      version: 1,
      hostApiVersion: 1,
      preparationProtocolVersion: 2,
      title: 'C3 bad iface',
      entry: { resourceId: c3Entry.resourceId, sha256: c3Entry.sha256, byteLength: c3Entry.byteLength, mediaType: 'text/html' },
      stateVersion: 1,
      stateShape: { type: 'object', properties: {} },
      initialState: {},
      requiredCapabilities: ['workspace.read', 'execution.submit'],
      meta: { summary: '验证接口诊断' },
      execution: {
        kind: 'wasm-algorithm',
        algorithm: {
          resource: {
            resourceId: randomUUID(),
            sha256: sha256(wasmBytes),
            byteLength: wasmBytes.byteLength,
            mediaType: 'application/wasm',
          },
          mediaType: 'application/wasm',
          entry: 'check',
          memoryPages: 2,
        },
        operations: [{
          operationId: 'check',
          effect: 'execute',
          parameters: { type: 'object', properties: { itemId: { type: 'string', maxLength: 64 } } },
          result: { type: 'object', properties: { ok: { type: 'boolean' } } },
          budgets: { timeMs: 1000, outputBytes: 1024 },
        }],
      },
      agentInterface: {
        version: 1,
        exposedOperations: [{
          operationId: 'check',
          toolDescription: 'short',
          effectClass: 'verify-fixed-work',
          parameterShape: { type: 'object', properties: { extraParam: { type: 'string', maxLength: 32 } } },
          requiresWorkspaceOpsAllowed: false,
          respectsPredictionGate: true,
          prohibitsWorkMutation: true,
        }],
      },
    },
    contentBase64: c3Entry.base64,
    algorithmBase64: wasmBytes.toString('base64'),
  };
  const c3Report = validateComponentPackage(c3BadIface);
  assert.ok(c3Report.errors.some(e => e.code === 'AGENT_OP_PARAMETER_EXCEEDS_CONTRACT'));
  assert.ok(c3Report.warnings.some(w => w.code === 'AGENT_OP_DESCRIPTION_TOO_SHORT'));

  const entry = packText('<!doctype html><body>c4</body>');
  const unknownNative = {
    requestId: randomUUID(),
    manifest: {
      formatVersion: 4,
      componentId: randomUUID(),
      version: 1,
      hostApiVersion: 1,
      preparationProtocolVersion: 2,
      title: 'Unknown C4',
      entry: { resourceId: entry.resourceId, sha256: entry.sha256, byteLength: entry.byteLength, mediaType: 'text/html' },
      stateVersion: 1,
      stateShape: { type: 'object', properties: {} },
      initialState: {},
      requiredCapabilities: ['workspace.read', 'execution.submit'],
      execution: {
        kind: 'native-session',
        session: {
          adapterId: 'unregistered-native-sim',
          adapterVersion: 1,
          parameters: { type: 'object', properties: {} },
          operation: {
            operationId: 'run',
            parameters: { type: 'object', properties: {} },
            result: { type: 'object', properties: {} },
          },
          budgets: {
            operationTimeoutMs: 5000, idleMs: 10000, maxMs: 30000, memoryMiB: 128,
            inputBytes: 1024, outputBytes: 1024, concurrentSessions: 1, queuedSessions: 1,
          },
        },
      },
    },
    contentBase64: entry.base64,
  };
  assert.ok(validateComponentPackage(unknownNative).errors.some(e => e.code === 'UNKNOWN_NATIVE_ADAPTER'));
});

test('emits L2 warnings without failing validity for missing summary, selfTest, agentInterface, large strings, or theme tokens', () => {
  const bundle = makeC1V4({
    stateShape: { type: 'object', properties: { hugeText: { type: 'string', maxLength: 12000 } } },
    initialState: { hugeText: '' },
    summary: undefined,
    semanticReferences: undefined,
    agentInterface: undefined,
    selfTest: undefined,
  });
  const report = validateComponentPackage(bundle, {
    authoredSource: {
      markup: '<p>x</p>',
      css: 'p{color:#111;}',
      script: 'window.courseWork.onRestore(() => {});',
    },
  });
  assert.equal(report.valid, true);
  assert.deepEqual(report.errors, []);
  const codes = new Set(report.warnings.map(w => w.code));
  assert.ok(codes.has('LARGE_STRING_IN_STATE_SHAPE'));
  assert.ok(codes.has('MISSING_AGENT_STATE_VIEW'));
  assert.ok(codes.has('MISSING_COMPONENT_SUMMARY'));
  assert.ok(codes.has('MISSING_SELF_TEST'));
  assert.ok(codes.has('MISSING_THEME_TOKENS'));
});
