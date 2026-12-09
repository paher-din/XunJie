import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { Script } from 'node:vm';
import { componentImportSchema } from '@xunjie/contracts/components';
import {
  extractComponentFromTeachingArtifact,
  validateComponentPackage,
} from '@xunjie/learning-space';
import { listApprovedDependencies } from '@xunjie/learning-space/learning-data/teacher-component-library';

describe('WP10 Phase 2 learning-space component features', () => {
  it('extracts a WP09 teaching artifact into a valid C1 formatVersion 4 component draft and strips WP09-only capabilities', () => {
    const payload = {
      formatVersion: 1,
      hostApiVersion: 1,
      title: '文本论据标注卡片',
      display: 'card',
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
                quote: { type: 'string', maxLength: 500 },
                comment: { type: 'string', maxLength: 1000 },
              },
            },
          },
        },
      },
      initialState: { notes: [] },
      requiredCapabilities: [
        'workspace.read',
        'workspace.change',
        'student.respond',
        'materials.read',
        'observations.read',
        'reference.select',
        'execution.submit',
      ],
      semanticFields: [{ key: 'notes', meaning: '学生整理的文本论据条目列表' }],
      semanticObjects: [],
      html: '<main data-root><h2>论据梳理</h2><ul id="notes"></ul></main>',
      css: '[data-root]{font-size:15px;}',
      javascript: [
        'async function init() {',
        '  const cur = await window.xunjie.read();',
        '  const next = cur.content || { notes: [] };',
        '  await window.xunjie.change(next);',
        '}',
        'init();',
      ].join('\n'),
    };

    const extracted = extractComponentFromTeachingArtifact({
      payload,
      summary: '从课堂卡片抽取的论据整理组件',
      tags: ['论证', '抽取'],
    });

    assert.deepEqual(extracted.strippedCapabilities, [
      'student.respond',
      'materials.read',
      'observations.read',
      'reference.select',
      'execution.submit',
    ]);
    assert.equal(extracted.bundle.manifest.formatVersion, 4);
    assert.deepEqual(extracted.bundle.manifest.requiredCapabilities, ['workspace.read', 'workspace.change']);
    assert.ok(extracted.authoredSource.script.includes('window.xunjie'));
    assert.doesNotThrow(() => new Script(extracted.authoredSource.script));

    const semanticRef = extracted.bundle.manifest.semanticReferences?.[0];
    assert.ok(semanticRef && semanticRef.kind === 'state-objects');
    assert.equal(semanticRef.listPath, 'notes');
    assert.equal(semanticRef.idField, 'id');
    assert.equal(semanticRef.titleField, 'quote');

    assert.ok(
      extracted.bundle.manifest.agentInterface?.stateViews?.some(v =>
        v.fields.some(f => f.path === 'notes'),
      ),
    );
    const report = validateComponentPackage(extracted.bundle, { authoredSource: extracted.authoredSource });
    assert.equal(report.valid, true, JSON.stringify(report.errors));
    assert.equal(report.capabilityLevel, 'C1');
  });

  it('serves the verified platform-approved mark-js C2 dependency with matching sha256 and supports C2 package validation', async () => {
    const deps = await listApprovedDependencies();
    assert.equal(deps.length, 1);
    const mark = deps[0];
    assert.ok(mark);
    assert.equal(mark.dependencyId, 'mark-js');
    assert.equal(mark.package, 'mark.js');
    assert.equal(mark.version, '8.11.1');
    assert.equal(mark.capability, 'material.highlight');
    assert.equal(mark.globalName, 'Mark');

    const raw = Buffer.from(mark.contentBase64, 'base64');
    assert.equal(raw.byteLength, mark.byteLength);
    assert.equal(createHash('sha256').update(raw).digest('hex'), mark.sha256);

    const html = '<!doctype html><meta charset="utf-8"><main data-root><h1>标注画布</h1></main>';
    const htmlBytes = Buffer.from(html, 'utf8');
    const htmlSha = createHash('sha256').update(htmlBytes).digest('hex');

    const bundle = componentImportSchema.parse({
      requestId: '11111111-1111-4111-8111-111111111111',
      manifest: {
        formatVersion: 4,
        componentId: '22222222-2222-4222-8222-222222222222',
        version: 1,
        hostApiVersion: 1,
        preparationProtocolVersion: 2,
        title: '高亮阅读组件',
        entry: {
          resourceId: '33333333-3333-4333-8333-333333333333',
          sha256: htmlSha,
          byteLength: htmlBytes.byteLength,
          mediaType: 'text/html',
        },
        stateVersion: 1,
        stateShape: { type: 'object', properties: {} },
        initialState: {},
        requiredCapabilities: ['workspace.read', 'material.highlight'],
        dependencies: [{
          dependencyId: mark.dependencyId,
          package: mark.package,
          version: mark.version,
          role: mark.role,
          resourceId: mark.resourceId,
          sha256: mark.sha256,
          byteLength: mark.byteLength,
          mediaType: mark.mediaType,
          loadOrder: 0,
          preparationTypes: ['browser'],
        }],
        environment: {
          preparationType: 'browser',
          preparationProtocolVersion: 2,
          requiredFeatures: ['sandboxed-iframe'],
          selfTestVersion: 1,
          capabilityDependencies: [{
            capability: 'material.highlight',
            dependencyIds: ['mark-js'],
          }],
        },
        budget: {
          resourceCount: 4,
          totalResourceBytes: htmlBytes.byteLength + mark.byteLength + 1024,
          preparationTimeoutMs: 15000,
          selfTestTimeoutMs: 15000,
          cacheScope: 'device-local',
        },
        selfTest: {
          selfTestVersion: 1,
          material: {
            title: '示例材料',
            text: '论证需要有证据支撑。',
          },
          steps: mark.selfTestSteps,
        },
      },
      contentBase64: htmlBytes.toString('base64'),
      dependencies: [{
        resourceId: mark.resourceId,
        contentBase64: mark.contentBase64,
      }],
    });

    const report = validateComponentPackage(bundle);
    assert.equal(report.valid, true, JSON.stringify(report.errors));
    assert.equal(report.capabilityLevel, 'C2');
  });
});
