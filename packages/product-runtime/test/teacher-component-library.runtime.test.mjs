import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { simulateComponentAgentRun } from '@xunjie/agents/workspace-assistant/index';
import { componentInstanceId, componentStateName } from '@xunjie/contracts/components';
import { useLibraryActivityVersion } from '@xunjie/contracts/teacher-agent';
import { semanticReferenceCopy } from '@xunjie/contracts/question-drafts';
import { renderAuthoredComponent } from '@xunjie/ui/course-component';
import { createFileBackend, openStorage, provisionStorage, StorageError } from '@xunjie/storage';
import {
  collectLearningSources,
  createCourseExecutionDesign,
  createCourses,
  createLearningData,
  createSpaces,
  createTeacherComponentLibrary,
  createTeacherWorkspace,
  learningMigrations,
  spaceCourseMigrations,
  validateLearningData,
  validateTeacherComponentLibrary,
} from '@xunjie/learning-space';
import { nativeFixture } from '../../storage/test/native-fixture.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function packUtf8(text) {
  const bytes = Buffer.from(text, 'utf8');
  return {
    resourceId: randomUUID(),
    sha256: sha256(bytes),
    byteLength: bytes.byteLength,
    base64: bytes.toString('base64'),
    bytes,
  };
}

function makeV4C1Bundle({
  componentId = randomUUID(),
  title = '观点整理卡片',
  summary = '帮助学生提炼论点并关联阅读依据。',
  tags = ['阅读', '论证'],
  html = renderAuthoredComponent({title:'组件', markup:'<div id="app">ready</div>', css:'', script:''}),
} = {}) {
  const entry = packUtf8(html);
  return {
    requestId: randomUUID(),
    manifest: {
      formatVersion: 4,
      componentId,
      version: 1,
      hostApiVersion: 1,
      preparationProtocolVersion: 2,
      title,
      entry: {
        resourceId: entry.resourceId,
        sha256: entry.sha256,
        byteLength: entry.byteLength,
        mediaType: 'text/html',
      },
      stateVersion: 1,
      stateShape: {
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
      },
      initialState: { cards: [] },
      requiredCapabilities: ['workspace.read', 'workspace.change'],
      meta: { summary, tags },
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
          description: '读取卡片标题用于启发式追问',
          fields: [{ path: 'cards[].title', meaning: '卡片标题', maxChars: 120 }],
        }],
        agentGuidance: {
          summary: '用于课堂阅读卡片梳理。',
          nonClaims: ['组件状态不替代教师评分。'],
        },
      },
      selfTest: {
        selfTestVersion: 1,
        kind: 'state-roundtrip',
        checks: [
          { checkId: 'ok', description: '有效状态', sampleState: { cards: [{ id: '1', title: '论点' }] }, expectValid: true },
          { checkId: 'bad', description: '非法状态应拒绝', sampleState: { cards: 'bad' }, expectValid: false },
        ],
      },
    },
    contentBase64: entry.base64,
    entryMeta: entry,
  };
}

function makeV4C2Bundle({ componentId = randomUUID(), title = '带依赖C2组件' } = {}) {
  const entry = packUtf8(renderAuthoredComponent({ title, markup: '<p>c2</p>', css: '', script: '' }));
  const dep = packUtf8('window.PinHelper = { ready: true };');
  return {
    requestId: randomUUID(),
    manifest: {
      formatVersion: 4,
      componentId,
      version: 1,
      hostApiVersion: 1,
      preparationProtocolVersion: 2,
      title,
      entry: {
        resourceId: entry.resourceId,
        sha256: entry.sha256,
        byteLength: entry.byteLength,
        mediaType: 'text/html',
      },
      dependencies: [{
        dependencyId: 'pin-helper',
        package: 'pin-helper',
        version: '1.0.0',
        role: 'script',
        resourceId: dep.resourceId,
        sha256: dep.sha256,
        byteLength: dep.byteLength,
        mediaType: 'text/javascript',
        loadOrder: 0,
        preparationTypes: ['browser'],
      }],
      environment: {
        preparationType: 'browser',
        preparationProtocolVersion: 1,
        requiredFeatures: ['message-port'],
        selfTestVersion: 1,
        capabilityDependencies: [{ capability: 'workspace.read', dependencyIds: ['pin-helper'] }],
      },
      budget: {
        resourceCount: 4,
        totalResourceBytes: 200000,
        messageBytes: 65536,
        preparationTimeoutMs: 5000,
        selfTestTimeoutMs: 5000,
        parallelism: 1,
        cacheScope: 'device-local',
      },
      selfTest: {
        selfTestVersion: 1,
        material: { title: '准备材料', text: '示例' },
        steps: [{ kind: 'dependency-loads', checkId: 'load-pin', dependencyIds: ['pin-helper'], expect: { globalName: 'PinHelper' } }],
      },
      stateVersion: 1,
      stateShape: { type: 'object', properties: { text: { type: 'string', maxLength: 200 } } },
      initialState: { text: '' },
      requiredCapabilities: ['workspace.read'],
      meta: { summary: '含受控脚本依赖的组件', tags: ['标注'] },
    },
    contentBase64: entry.base64,
    dependencies: [{ resourceId: dep.resourceId, contentBase64: dep.base64 }],
  };
}

test('印台实屏验收：草稿发布与直接导入对同一成品给出相同结论', async t => {
  const { openDomain } = await setupPg(t);
  const storage = await openDomain(learningMigrations);
  const identity = { environmentId: storage.owner.environmentId, spaceId: randomUUID(), principalId: randomUUID(), kind: 'school', name: '教师' };
  const library = createTeacherComponentLibrary(storage, { authorize: async () => {}, simulateAgent: simulateComponentAgentRun });
  const execute = command => library.execute(identity, { requestId: randomUUID(), ...command });
  const markup = '<p>观察印迹</p><button id="print">盖印</button><div id="rack"></div><svg width="36" height="36"><circle id="ink" cx="18" cy="18" r="14"/></svg>';
  const script = 'document.addEventListener("click",event=>{if(event.target.id!=="print")return;event.target.replaceWith(event.target.cloneNode(true));const stamp=document.createElement("span");stamp.textContent="印";document.querySelector("#rack").append(stamp)})';
  for (const [name, css, issue] of [
    ['按钮圆角', '#print{border-radius:999px}', /radius.*999px.*8px/],
    ['正文字体', 'p{font-family:Georgia,serif}', /font-family.*Georgia/],
    ['第十枚印迹', '@media(max-width:320px){#rack span:nth-child(10){display:block;width:520px;height:38px}}', /320px.*第 10 次.*横向溢出/],
    ['仅改墨色', '#ink{fill:#ba312d}', null],
  ]) await t.test(name, async () => {
    const authoredSource = { markup, css, script };
    const html = renderAuthoredComponent({ title:'印台', ...authoredSource });
    const { entryMeta, ...bundle } = makeV4C1Bundle({ html });
    const checked = await library.execute(identity, { action:'validate', bundle, authoredSource });
    if (issue) assert.match(checked.errors.map(error => error.message).join(' '), issue);
    else assert.equal(checked.presentation?.entrySha256, entryMeta.sha256, JSON.stringify(checked.errors));
    const draft = await execute({ action:'createDraft', origin:'authored', title:'印台', authoredSource, bundle });
    const publish = () => execute({ action:'publishVersion', componentId:draft.item.componentId, draftId:draft.draft.draftId });
    const imported = () => execute({ action:'importPackage', bundle, publishImmediately:true });
    for (const action of [publish, imported]) {
      if (issue) await assert.rejects(action, err => err instanceof StorageError && err.code === 'invalid');
      else {
        const saved = await action();
        assert.equal(saved.item.latestVersion, 1);
        assert.deepEqual(saved.item.versions[0].presentation, checked.presentation);
      }
    }
    if (issue) {
      const { rows } = await storage.read('SELECT component_id FROM teacher_component_versions WHERE component_id IN ($1,$2)', [draft.item.componentId, bundle.manifest.componentId]);
      assert.deepEqual(rows, []);
    }
  });
});

test('正式控件角色与布局原语（choice/seg/chip/ghost/xj-*）在浅深双主题与三档宽度下通过实屏门禁', async t => {
  const { openDomain } = await setupPg(t);
  const storage = await openDomain(learningMigrations);
  const identity = { environmentId: storage.owner.environmentId, spaceId: randomUUID(), principalId: randomUUID(), kind: 'school', name: '教师' };
  const library = createTeacherComponentLibrary(storage, { authorize: async () => {}, simulateAgent: simulateComponentAgentRun });
  const execute = command => library.execute(identity, { requestId: randomUUID(), ...command });
  const markup = [
    '<header class="xj-header"><h1 id="comp-title">研究简报证据辨析</h1><p class="xj-lead">区分观察事实与政策外推，结合数据说明理由。</p></header>',
    '<div class="xj-split">',
    '  <section id="material-sec" class="xj-surface xj-stack" aria-label="研究材料">',
    '    <div class="xj-toolbar"><span class="xj-badge xj-badge--info">对照实验简报</span><button id="tag-sample" class="chip" type="button" aria-pressed="false">样本量约束</button></div>',
    '    <article class="xj-prose"><p>开放两周内日均借阅提升，但期末平均分差异尚需控制自习基线。</p></article>',
    '    <div class="xj-table-wrap"><table class="xj-table"><thead><tr><th>组别</th><th class="is-num">平均分</th></tr></thead><tbody><tr><td>试点馆</td><td class="is-num">78.4</td></tr></tbody></table></div>',
    '  </section>',
    '  <section class="xj-surface xj-stack" aria-label="判读区">',
    '    <div class="xj-seg" role="group" aria-label="查看模式"><button id="seg-judge" class="seg" type="button" aria-pressed="true">分类判读</button><button id="seg-compare" class="seg" type="button" aria-pressed="false">数据对照</button></div>',
    '    <button id="choice-1" class="choice" type="button" aria-pressed="false">将试行两周的成绩变化直接归因为开放夜间自习。</button>',
    '    <label>依据摘录<textarea id="reason-box" rows="3" placeholder="写下原文数据或理由"></textarea></label>',
    '    <div class="xj-toolbar"><button id="check-btn" type="button">核对判断</button><button id="reset-btn" class="outline" type="button" aria-pressed="false">重置</button><button id="hint-btn" class="ghost" type="button" aria-pressed="false">收起提示</button></div>',
    '    <div id="feedback" class="xj-callout xj-callout--ok">已区分相关性与因果推论。</div>',
    '  </section>',
    '</div>',
  ].join('\n');
  const script = [
    'document.addEventListener("click", event => {',
    '  const btn = event.target.closest("button");',
    '  if (!btn) return;',
    '  if (btn.classList.contains("seg")) {',
    '    for (const peer of btn.parentElement.querySelectorAll(".seg")) peer.setAttribute("aria-pressed", String(peer === btn));',
    '  } else if (btn.id === "check-btn") {',
    '    document.querySelector("#feedback").textContent = "已核对：" + (document.querySelector("#choice-1").getAttribute("aria-pressed") === "true" ? "误把相关当因果" : "未选观点");',
    '  } else if (btn.hasAttribute("aria-pressed")) {',
    '    btn.setAttribute("aria-pressed", String(btn.getAttribute("aria-pressed") !== "true"));',
    '  }',
    '});',
  ].join('\n');

  for (const [name, css, issue] of [
    ['官方原语合集通过浅深双色与三宽实屏', '', null],
    ['篡改 choice 圆角仍被拒绝', '#choice-1{border-radius:999px}', /radius.*999px.*8px/],
    ['越界 14px 正文字号仍被拒绝', 'p{font-size:14px}', /不在底座字号阶梯内/],
  ]) await t.test(name, async () => {
    const authoredSource = { markup, css, script };
    const html = renderAuthoredComponent({ title: '研究简报证据辨析', ...authoredSource });
    const { entryMeta, ...bundle } = makeV4C1Bundle({ title: '研究简报证据辨析', html });
    const checked = await library.execute(identity, { action: 'validate', bundle, authoredSource });
    if (issue) {
      assert.equal(checked.valid, false);
      assert.match(checked.errors.map(error => error.message).join(' '), issue);
      return;
    }
    assert.equal(checked.valid, true, JSON.stringify(checked.errors));
    assert.equal(checked.presentation?.entrySha256, entryMeta.sha256);
    const saved = await execute({ action: 'importPackage', bundle, publishImmediately: true });
    assert.equal(saved.item.latestVersion, 1);
    assert.deepEqual(saved.item.versions[0].presentation, checked.presentation);
  });
});

async function setupPg(t) {
  const pg = await nativeFixture();
  const handles = [];
  t.after(async () => {
    try {
      for (const h of handles.reverse()) await h.close();
    } finally {
      await pg.close();
    }
  });
  const environmentId = randomUUID();
  async function openDomain(migrations) {
    const owner = { environmentId, serviceId: randomUUID() };
    const binding = await provisionStorage({ admin: pg.admin, owner, password: randomUUID(), migrations });
    const backend = createFileBackend({ id: 'files', root: pg.root + '/' + owner.serviceId });
    const storage = await openStorage({ binding, migrations, backend });
    handles.push(storage);
    return storage;
  }
  return { pg, environmentId, openDomain };
}

test('existing main and component databases retain data and migration timestamps on upgrade', async t => {
  const { pg } = await setupPg(t);
  for (const branch of ['main', 'components']) await t.test(branch, async () => {
    const prior = branch === 'main' ? learningMigrations.slice(0, 48) : [
      ...learningMigrations.slice(0, 44),
      ...learningMigrations.filter(item => [49, 50].includes(item.version))
        .map(({ formerVersion, ...item }) => ({ ...item, version: formerVersion })),
    ];
    const owner = { environmentId: randomUUID(), serviceId: randomUUID() };
    const options = { owner, admin: pg.admin, password: randomUUID() };
    const backend = createFileBackend({ id: 'files', root: pg.root + '/' + owner.serviceId });
    const id = randomUUID();
    const binding = await provisionStorage({ ...options, migrations: prior });
    const old = await openStorage({ binding, migrations: prior, backend });
    const journal = 'SELECT name, applied_at::text FROM _storage_migrations ORDER BY name';
    let before;
    try {
      before = (await old.read(journal)).rows;
      await old.request({ requestId: randomUUID(), fingerprint: id }, async tx => {
        if (branch === 'main') await tx.query('INSERT INTO student_profile_preferences(subject_key,markdown,processed) VALUES($1,$2,0)', [id, '保留']);
        else await tx.query("INSERT INTO teacher_component_items(component_id,environment_id,space_id,principal_id,status,origin,title,capability_level,format_version) VALUES($1,'env','space','teacher','draft','authored','保留','C1',4)", [id]);
        return null;
      });
      await old.participant().closeWrites();
      await old.participant().closeDispatch();
    } finally { await old.close(); }
    await provisionStorage({ ...options, migrations: learningMigrations });
    const upgraded = await openStorage({ binding, migrations: learningMigrations, backend });
    try {
      const { rows } = await upgraded.read(branch === 'main' ? 'SELECT markdown AS value FROM student_profile_preferences WHERE subject_key=$1'
        : 'SELECT title AS value FROM teacher_component_items WHERE component_id=$1', [id]);
      assert.equal(rows[0].value, '保留');
      const after = (await upgraded.read(journal)).rows;
      assert.equal(after.length, learningMigrations.length);
      assert.deepEqual(after.filter(row => before.some(oldRow => oldRow.name === row.name)), before);
    } finally { await upgraded.close(); }
  });
});

test('failed preparation prevents both authoring and immediate import from publishing', async t => {
  const { openDomain } = await setupPg(t);
  const storage = await openDomain(learningMigrations);
  const identity = { environmentId: storage.owner.environmentId, spaceId: randomUUID(), principalId: randomUUID(), kind: 'school', name: '教师' };
  const library = createTeacherComponentLibrary(storage, { authorize: async () => {}, simulateAgent: simulateComponentAgentRun });
  const { entryMeta, ...bundle } = makeV4C1Bundle();
  bundle.manifest.selfTest.checks[0].sampleState = { cards: 0 };
  const execute = command => library.execute(identity, { requestId: randomUUID(), ...command });
  const report = await library.execute(identity, { action: 'validate', bundle });
  assert.ok(report.errors.some(error => error.code === 'PREPARATION_CHECK_FAILED' && error.message.includes('ok')), JSON.stringify(report));
  const draft = await execute({ action: 'createDraft', origin: 'authored', title: '课堂卡片', bundle });
  await assert.rejects(execute({ action: 'publishVersion', componentId: draft.item.componentId, draftId: draft.draft.draftId }), { code: 'invalid' });
  await assert.rejects(execute({ action: 'importPackage', bundle, publishImmediately: true }), { code: 'invalid' });
  assert.equal((await storage.read('SELECT * FROM teacher_component_versions')).rows.length, 0);
});

test('same-plan saves reuse one draft and cannot overwrite a teacher edit, even if source metadata survives', async t => {
  const { openDomain } = await setupPg(t);
  const storage = await openDomain(learningMigrations);
  const identity = { environmentId: storage.owner.environmentId, spaceId: randomUUID(), principalId: randomUUID(), kind: 'school', name: '教师' };
  const library = createTeacherComponentLibrary(storage, { authorize: async () => {}, simulateAgent: simulateComponentAgentRun });
  const { entryMeta, ...bundle } = makeV4C1Bundle();
  const execute = command => library.execute(identity, { requestId: randomUUID(), ...command });
  const start = await execute({ action:'createDraft', origin:'authored', title:'原稿', metadata:{sourceToolCallId:randomUUID()}, bundle });
  const update = { action:'saveDraft', componentId:start.item.componentId, draftId:start.draft.draftId, bundle };
  const guard = draft => ({updatedAt:draft.updatedAt,sourceToolCallId:draft.metadata.sourceToolCallId});
  const write = { ...update, requestId:randomUUID(), title:'审稿修订', metadata:{sourceToolCallId:randomUUID()}, expectedDraft:guard(start.draft) };
  const saved = await execute(write);
  assert.deepEqual(await execute(write),saved);
  assert.equal(saved.item.componentId,start.item.componentId);
  assert.equal(saved.draft.draftId,start.draft.draftId);
  await execute({...update,title:'教师手动修改',metadata:saved.draft.metadata});
  await assert.rejects(execute({...update,title:'过期修订',expectedDraft:guard(saved.draft)}),{code:'conflict'});
  const rows = (await storage.read('SELECT title FROM teacher_component_items')).rows;
  assert.deepEqual(rows.map(row=>row.title),['教师手动修改']);
});

test('teacher component library lifecycle: migration v50, L1 publish block, SHA-256 dedup, immutable versions, fork/archive/import & source-closure', async t => {
  const { openDomain } = await setupPg(t);
  const learningStorage = await openDomain(learningMigrations);
  assert.equal(learningMigrations.find(item => item.version === 50)?.formerVersion, 46);

  const identity = {
    environmentId: learningStorage.owner.environmentId,
    spaceId: randomUUID(),
    principalId: randomUUID(),
    kind: 'school',
    name: '林老师',
  };
  const library = createTeacherComponentLibrary(learningStorage, { authorize: async () => {}, simulateAgent: simulateComponentAgentRun });

  // 1. Create draft with L1 forbidden fetch() -> publishVersion must fail with invalid
  const { entryMeta: _unused, ...badRawBundle } = makeV4C1Bundle({
    html: '<!doctype html><html><body><script>fetch("https://blocked.example");</script></body></html>',
  });
  const badDraftDetail = await library.execute(identity, {
    action: 'createDraft',
    requestId: randomUUID(),
    origin: 'authored',
    title: '观点整理卡片',
    summary: '初版草稿',
    tags: ['阅读'],
    authoredSource: {
      markup: '<div id="app"></div>',
      css: '#app{color:var(--ink)}',
      script: 'fetch("https://blocked.example");',
    },
    bundle: badRawBundle,
  });
  assert.equal(badDraftDetail.item.status, 'draft');
  assert.equal(badDraftDetail.item.validationValid, false);
  assert.ok(badDraftDetail.item.errorCount >= 1);
  assert.ok(badDraftDetail.draft?.draftId);

  await assert.rejects(
    library.execute(identity, {
      action: 'publishVersion',
      requestId: randomUUID(),
      componentId: badDraftDetail.item.componentId,
      draftId: badDraftDetail.draft.draftId,
    }),
    err => err instanceof StorageError && err.code === 'invalid',
  );

  // 2. Fix draft via saveDraft -> publishVersion v1
  const v1Pack = packUtf8(renderAuthoredComponent({title:'组件', markup:'<div id="app">v1</div>', css:'', script:''}));
  const v1Bundle = {
    ...badRawBundle,
    contentBase64: v1Pack.base64,
    manifest: {
      ...badRawBundle.manifest,
      entry: { resourceId: v1Pack.resourceId, sha256: v1Pack.sha256, byteLength: v1Pack.byteLength, mediaType: 'text/html' },
    },
  };
  const fixedDraft = await library.execute(identity, {
    action: 'saveDraft',
    requestId: randomUUID(),
    componentId: badDraftDetail.item.componentId,
    draftId: badDraftDetail.draft.draftId,
    authoredSource: {
      markup: '<div id="app">v1</div>',
      css: '#app{color:var(--ink)}',
      script: 'window.courseWork.onRestore(s=>s);',
    },
    bundle: v1Bundle,
  });
  assert.equal(fixedDraft.item.validationValid, true);

  const publishedV1 = await library.execute(identity, {
    action: 'publishVersion',
    requestId: randomUUID(),
    componentId: badDraftDetail.item.componentId,
    draftId: badDraftDetail.draft.draftId,
  });
  assert.equal(publishedV1.item.status, 'active');
  assert.equal(publishedV1.item.latestVersion, 1);
  assert.equal(publishedV1.item.activeDraftId, null);

  // 3. Fork v1 into self next draft -> save v2 -> verify v1 remains immutable
  const selfNextDraft = await library.execute(identity, {
    action: 'forkVersion',
    requestId: randomUUID(),
    sourceComponentId: publishedV1.item.componentId,
    sourceVersion: 1,
  });
  assert.ok(selfNextDraft.draft?.draftId);
  const v2Html = renderAuthoredComponent({title:'组件', markup:'<div id="app">v2</div>', css:'', script:''});
  const v2Pack = packUtf8(v2Html);
  await library.execute(identity, {
    action: 'saveDraft',
    requestId: randomUUID(),
    componentId: publishedV1.item.componentId,
    draftId: selfNextDraft.draft.draftId,
    title: '观点整理卡片 v2',
    bundle: {
      requestId: randomUUID(),
      manifest: {
        ...v1Bundle.manifest,
        title: '观点整理卡片 v2',
        entry: { resourceId: selfNextDraft.draft.bundle.manifest.entry.resourceId, sha256: v2Pack.sha256, byteLength: v2Pack.byteLength, mediaType: 'text/html' },
      },
      contentBase64: v2Pack.base64,
    },
  });
  const publishedV2 = await library.execute(identity, {
    action: 'publishVersion',
    requestId: randomUUID(),
    componentId: publishedV1.item.componentId,
    draftId: selfNextDraft.draft.draftId,
  });
  assert.equal(publishedV2.item.latestVersion, 2);

  const v1Export = await library.readVersionBundle(identity, publishedV1.item.componentId, 1);
  const v2Export = await library.readVersionBundle(identity, publishedV1.item.componentId, 2);
  assert.equal(v1Export.contentBase64, v1Pack.base64);
  assert.equal(v2Export.contentBase64, v2Pack.base64);

  // 4. Import C2 package + collision reallocation + SHA-256 content dedup
  const c2Bundle = makeV4C2Bundle();
  const invalidC2 = structuredClone(c2Bundle);
  invalidC2.manifest.selfTest = makeV4C1Bundle().manifest.selfTest;
  const missingSteps = await library.execute(identity, { action: 'validate', bundle: invalidC2 });
  assert.ok(missingSteps.errors.some(error => error.code === 'PREPARATION_CHECK_FAILED'));
  const importedC2 = await library.execute(identity, {
    action: 'importPackage',
    requestId: randomUUID(),
    bundle: c2Bundle,
    publishImmediately: true,
  });
  assert.equal(importedC2.item.capabilityLevel, 'C2');
  assert.equal(importedC2.item.status, 'active');

  // Re-importing same componentId allocates a fresh componentId cleanly
  const collidingC2 = await library.execute(identity, {
    action: 'importPackage',
    requestId: randomUUID(),
    bundle: { ...c2Bundle, requestId: randomUUID() },
    publishImmediately: true,
  });
  assert.notEqual(collidingC2.item.componentId, importedC2.item.componentId);

  // Verify shared content SHA-256 uses deduplicated storage resource pins across identical bytes
  const { rows: c2Pins } = await learningStorage.read(
    'SELECT resource_pins FROM teacher_component_versions WHERE component_id IN ($1,$2)',
    [importedC2.item.componentId, collidingC2.item.componentId],
  );
  assert.equal(c2Pins.length, 2);
  assert.equal(c2Pins[0].resource_pins[0].storageResourceId, c2Pins[1].resource_pins[0].storageResourceId);

  // 5. Fork as new component, list filters, and archive/restore
  const forkedNew = await library.execute(identity, {
    action: 'forkVersion',
    requestId: randomUUID(),
    sourceComponentId: importedC2.item.componentId,
    sourceVersion: 1,
    title: '派生 C2 组件',
  });
  assert.notEqual(forkedNew.item.componentId, importedC2.item.componentId);
  assert.equal(forkedNew.item.origin, 'forked');
  assert.deepEqual(forkedNew.item.forkedFrom, { componentId: importedC2.item.componentId, version: 1 });

  const c2Only = await library.list(identity, { capabilityLevel: 'C2', status: 'active' });
  assert.equal(c2Only.items.length, 2);
  const queried = await library.list(identity, { query: '派生' });
  assert.equal(queried.items.length, 1);

  const archived = await library.execute(identity, {
    action: 'archive',
    requestId: randomUUID(),
    componentId: collidingC2.item.componentId,
    archived: true,
  });
  assert.equal(archived.item.status, 'archived');
  const unarchived = await library.execute(identity, {
    action: 'archive',
    requestId: randomUUID(),
    componentId: collidingC2.item.componentId,
    archived: false,
  });
  assert.equal(unarchived.item.status, 'active');

  const removeDraft = { action: 'delete', requestId: randomUUID(), componentId: forkedNew.item.componentId };
  await assert.rejects(library.execute({ ...identity, principalId: randomUUID() }, { ...removeDraft, requestId: randomUUID() }), { code: 'missing' });
  const removed = await library.execute(identity, removeDraft);
  assert.deepEqual(await library.execute(identity, removeDraft), removed);
  assert.equal((await library.list(identity, { query: '派生' })).items.length, 0);
  assert.equal((await learningStorage.read('SELECT 1 FROM _storage_references WHERE reference_id LIKE $1',
    [`teacher-component-draft:${forkedNew.draft.draftId}:%`])).rows.length, 0);

  // 6. Verify validation & source closure integrity
  await validateTeacherComponentLibrary(learningStorage);
  await validateLearningData(learningStorage);
  const sources = await collectLearningSources(learningStorage);
  assert.ok(sources.entries.length >= 2);
  assert.ok(sources.entries.some(entry => entry.kind === 'teacher_component_versions'));
});

test('teacher workspace previews & publishes a course task assembled with a library component into school courses and student opens it', async t => {
  const { openDomain } = await setupPg(t);
  const schoolStorage = await openDomain(spaceCourseMigrations);
  const learningStorage = await openDomain(learningMigrations);

  const spaces = createSpaces(schoolStorage);
  const courses = createCourses(schoolStorage, spaces);
  const teacher = await spaces.createMember({ requestId: randomUUID(), loginName: 'teacher1', password: randomUUID() });
  const student = await spaces.createMember({ requestId: randomUUID(), loginName: 'student1', password: randomUUID() });
  await spaces.setMemberPermission({ requestId: randomUUID(), principalId: teacher.principalId, permission: 'course.manage', enabled: true });

  const courseId = randomUUID();
  const initialTaskId = randomUUID();
  const initialReleaseId = randomUUID();
  await courses.registerRelease({
    formatVersion: 1,
    requestId: randomUUID(),
    course: { courseId, name: '论证写作' },
    task: { taskId: initialTaskId, title: '课前预习', summary: '' },
    release: {
      releaseId: initialReleaseId,
      objectives: ['阅读引导'],
      requirements: '阅读基础材料',
      materials: [],
      starterWorks: [],
      capabilities: [],
      components: [],
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
    resources: [],
  });
  await courses.setAccess({
    requestId: randomUUID(),
    courseId,
    principalId: student.principalId,
    active: true,
  });
  await courses.teacherPublications.setRoster({
    requestId: randomUUID(),
    courseId,
    teacherId: teacher.principalId,
    studentIds: [student.principalId],
    active: true,
  });

  const library = createTeacherComponentLibrary(learningStorage, { authorize: async () => {}, simulateAgent: simulateComponentAgentRun });
  const { entryMeta: _drop, ...bundle } = makeV4C1Bundle({ title: '跨课程论证卡' });
  const created = await library.execute(teacher, {
    action: 'createDraft',
    requestId: randomUUID(),
    origin: 'authored',
    title: '跨课程论证卡',
    bundle,
  });
  const published = await library.execute(teacher, {
    action: 'publishVersion',
    requestId: randomUUID(),
    componentId: created.item.componentId,
    draftId: created.draft.draftId,
  });

  const target = { ...learningStorage.owner, version: 1 };
  await spaces.bindMember(student, target);
  const learning = createLearningData(learningStorage, spaces, courses);

  const workspace = createTeacherWorkspace(learningStorage, {
    authorize: async () => {},
    catalog: async id => ({ courses: await courses.listTeacherCourses(id) }),
    readRelease: (id, _cid, releaseId) => courses.readRelease(id, releaseId),
    readReleaseMaterial: (id, _cid, releaseId, materialId) => courses.readMaterial(id, releaseId, materialId),
    readReleaseMaterialPart: (id, _cid, releaseId, materialId, offset) => courses.readMaterialPart(id, releaseId, materialId, offset),
    roster: (_id, cid) => courses.teacherPublications.roster(teacher, cid),
    delegate: (id, cid, cmd) => courses.teacherDesign(id, cid, cmd),
    componentLibrary: library,
  });

  const draft = await workspace.execute(teacher, courseId, {
    action: 'create',
    requestId: randomUUID(),
    fields: {
      title: '论证结构拆解任务',
      summary: '使用论证卡片整理核心观点',
      requirements: '完成至少两张论点卡片并说明理由。',
      objectives: ['辨识核心论点'],
      checklist: [],
      publicMaterials: [],
      assessment: '',
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
      activityTools: [{
        key: 'arg-cards',
        title: '跨课程论证卡',
        placement: 'step',
        componentId: published.item.componentId,
        version: 1,
        sha256: published.item.versions[0].entrySha256,
        sourceKind: 'library',
        formatVersion: 4,
        materialIds: [],
      }],
    },
  });

  const preview = await workspace.execute(teacher, courseId, {
    action: 'preview',
    requestId: randomUUID(),
    draftId: draft.draftId,
    revision: draft.revision,
    scope: 'course',
  });
  assert.deepEqual(preview.blocking, []);
  assert.ok(preview.componentPreparation.some(item => item.state === 'ready' && item.detail.includes('跨课程论证卡') && item.detail.includes('C1')));

  const releaseResult = await workspace.execute(teacher, courseId, {
    action: 'confirm',
    requestId: preview.requestId,
    previewId: preview.previewId,
  });
  assert.ok(releaseResult.releaseId);

  const released = await courses.readRelease(student, releaseResult.releaseId);
  assert.equal(released.components.length, 1);
  assert.equal(released.components[0].definition.manifest.formatVersion, 4);
  assert.equal(released.components[0].definition.manifest.componentId, published.item.componentId);

  const activity = await learning.createCourse(student, {
    requestId: randomUUID(),
    releaseId: releaseResult.releaseId,
  });
  assert.equal(activity.course.components.length, 1);
  assert.equal(activity.course.components[0].definition.manifest.formatVersion, 4);
});

test('WP10 Phase 2 real-postgres runtime: declarative semantic refs, WP09 extraction, C2 mark-js, simulateAgent & selective task draft sync', async t => {
  const { openDomain } = await setupPg(t);
  const schoolStorage = await openDomain(spaceCourseMigrations);
  const learningStorage = await openDomain(learningMigrations);

  const spaces = createSpaces(schoolStorage);
  const courses = createCourses(schoolStorage, spaces);
  const teacher = await spaces.createMember({ requestId: randomUUID(), loginName: 'p2-teacher', password: randomUUID() });
  const student = await spaces.createMember({ requestId: randomUUID(), loginName: 'p2-student', password: randomUUID() });
  await spaces.setMemberPermission({ requestId: randomUUID(), principalId: teacher.principalId, permission: 'course.manage', enabled: true });

  const courseId = randomUUID();
  const baseTaskId = randomUUID();
  const baseReleaseId = randomUUID();
  await courses.registerRelease({
    formatVersion: 1,
    requestId: randomUUID(),
    course: { courseId, name: '论证与史料分析' },
    task: { taskId: baseTaskId, title: '课前导入', summary: '' },
    release: {
      releaseId: baseReleaseId,
      objectives: ['理解论证结构'],
      requirements: '完成基础梳理',
      materials: [],
      starterWorks: [],
      capabilities: [],
      components: [],
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
    resources: [],
  });
  await courses.setAccess({ requestId: randomUUID(), courseId, principalId: student.principalId, active: true });
  await courses.teacherPublications.setRoster({
    requestId: randomUUID(),
    courseId,
    teacherId: teacher.principalId,
    studentIds: [student.principalId],
    active: true,
  });

  const target = { ...learningStorage.owner, version: 1 };
  await spaces.bindMember(teacher, target);
  await spaces.bindMember(student, target);

  const library = createTeacherComponentLibrary(learningStorage, {
    authorize: async () => {},
    simulateAgent: simulateComponentAgentRun,
  });
  const learning = createLearningData(learningStorage, spaces, courses);
  const workspace = createTeacherWorkspace(learningStorage, {
    authorize: async () => {},
    catalog: id => courses.listTeacherCourses(id),
    readRelease: (id, cid, releaseId) => courses.teacherPublished(id, cid, async () => {}).release(releaseId),
    readReleaseMaterial: (id, _cid, releaseId, materialId) => courses.readMaterial(id, releaseId, materialId),
    readReleaseMaterialPart: (id, _cid, releaseId, materialId, offset) => courses.readMaterialPart(id, releaseId, materialId, offset),
    roster: (_id, cid) => courses.teacherPublications.roster(teacher, cid),
    delegate: (id, cid, cmd) => courses.teacherDesign(id, cid, cmd),
    componentLibrary: library,
  });

  // 1. C2 platform-approved mark-js catalog + publish C2
  const approvedDeps = await library.execute(teacher, { action: 'listApprovedDependencies' });
  assert.equal(approvedDeps.length, 1);
  const mark = approvedDeps[0];
  assert.equal(mark.dependencyId, 'mark-js');
  const c2Html = packUtf8(renderAuthoredComponent({ title: '高亮阅读器', markup: '<section data-root><h2>材料标注</h2></section>', css: '[data-root]{font-size:15px;}', script: '' }));
  const c2Created = await library.execute(teacher, {
    action: 'createDraft',
    requestId: randomUUID(),
    origin: 'authored',
    title: '高亮阅读器',
    bundle: {
      requestId: randomUUID(),
      manifest: {
        formatVersion: 4,
        componentId: randomUUID(),
        version: 1,
        hostApiVersion: 1,
        preparationProtocolVersion: 2,
        title: '高亮阅读器',
        entry: { resourceId: c2Html.resourceId, sha256: c2Html.sha256, byteLength: c2Html.byteLength, mediaType: 'text/html' },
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
          capabilityDependencies: [{ capability: 'material.highlight', dependencyIds: ['mark-js'] }],
        },
        budget: {
          resourceCount: 4,
          totalResourceBytes: c2Html.byteLength + mark.byteLength + 1024,
          preparationTimeoutMs: 15000,
          selfTestTimeoutMs: 15000,
          cacheScope: 'device-local',
        },
        selfTest: {
          selfTestVersion: 1,
          material: { title: '示例阅读材料', text: '论证必须由可靠证据支持。' },
          steps: mark.selfTestSteps,
        },
      },
      contentBase64: c2Html.base64,
      dependencies: [{ resourceId: mark.resourceId, contentBase64: mark.contentBase64 }],
    },
  });
  const c2Published = await library.execute(teacher, {
    action: 'publishVersion',
    requestId: randomUUID(),
    componentId: c2Created.item.componentId,
    draftId: c2Created.draft.draftId,
  });
  assert.equal(c2Published.item.capabilityLevel, 'C2');

  // 2. WP09 artifact DB persistence -> listExtractableArtifacts -> extractFromArtifact -> publish C1
  const teacherActivity = await learning.create(teacher, {
    requestId: randomUUID(),
    goal: '设计课堂论证分析卡片',
    question: '请先产出一张可标注论据的卡片',
    references: [],
  });
  await learning.artifacts.publish(teacher, teacherActivity.activityId, {
    requestId: randomUUID(),
    payload: {
      formatVersion: 1,
      title: '史料论据摘录卡',
      display: 'card',
      html: '<section data-root><h2>史料摘录</h2></section>',
      css: '[data-root]{font-size:15px;}',
      javascript: 'async function boot(){ await window.xunjie.read(); } boot();',
      hostApiVersion: 1,
      stateVersion: 1,
      stateShape: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            maxItems: 20,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', maxLength: 64 },
                quote: { type: 'string', maxLength: 300 },
              },
            },
          },
        },
      },
      initialState: { items: [] },
      semanticFields: [{ key: 'items', meaning: '学生摘录的史料条目' }],
      semanticObjects: [],
      requiredCapabilities: ['workspace.read', 'workspace.change', 'student.respond', 'materials.read'],
    },
  });
  const extractables = await library.execute(teacher, { action: 'listExtractableArtifacts' });
  assert.equal(extractables.length, 1);
  assert.equal(extractables[0].title, '史料论据摘录卡');
  const extractedDetail = await library.execute(teacher, {
    action: 'extractFromArtifact',
    requestId: randomUUID(),
    artifactId: extractables[0].artifactId,
    revisionId: extractables[0].revisionId,
  });
  assert.equal(extractedDetail.item.origin, 'artifact-extracted');
  assert.equal(extractedDetail.item.capabilityLevel, 'C1');
  assert.deepEqual(extractedDetail.draft.metadata?.extractedFromArtifact?.strippedCapabilities, ['student.respond', 'materials.read']);
  const extractedPublished = await library.execute(teacher, {
    action: 'publishVersion',
    requestId: randomUUID(),
    componentId: extractedDetail.item.componentId,
    draftId: extractedDetail.draft.draftId,
  });
  assert.equal(extractedPublished.item.latestVersion, 1);

  // 3. simulateAgent under predictionGate hidden vs submitted
  const { entryMeta: _em, ...argBase } = makeV4C1Bundle({ title: '可同步论证卡' });
  const argBundleV1 = {
    ...argBase,
    manifest: {
      ...argBase.manifest,
      agentInterface: {
        ...argBase.manifest.agentInterface,
        stateViews: [{
          viewId: 'cards-view',
          description: '读取卡片标题',
          fields: [{ path: 'cards[].title', meaning: '卡片标题', maxChars: 120 }],
          redactInPredictionGate: true,
        }],
      },
    },
  };
  const simHidden = await library.execute(teacher, {
    action: 'simulateAgent',
    bundle: argBundleV1,
    sampleState: { cards: [{ id: 'c1', title: '隐藏标题' }] },
    helpPolicy: {
      version: 1,
      questions: 'allowed',
      scope: 'course',
      workspaceOps: 'disabled',
      answers: 'socratic',
      predictionGate: { formatVersion: 1, hideResultsBeforePrediction: true },
    },
    predictionSubmitted: false,
  });
  assert.equal(simHidden.effectivePolicy.predictionHidden, true);
  assert.equal(simHidden.projectedStateViews[0].redacted, true);

  // 4. Task drafts v1, publish v2 (stateVersion 1 -> compatible), sync only Draft A, then publish v3 (stateVersion 2 -> state-version-changed)
  const libCreated = await library.execute(teacher, {
    action: 'createDraft',
    requestId: randomUUID(),
    origin: 'authored',
    title: '可同步论证卡',
    bundle: argBundleV1,
  });
  const libV1 = await library.execute(teacher, {
    action: 'publishVersion',
    requestId: randomUUID(),
    componentId: libCreated.item.componentId,
    draftId: libCreated.draft.draftId,
  });
  const toolV1 = {
    key: 'arg-cards',
    title: '可同步论证卡',
    placement: 'step',
    componentId: libV1.item.componentId,
    version: 1,
    sha256: libV1.item.versions[0].entrySha256,
    sourceKind: 'library',
    formatVersion: 4,
    materialIds: [],
  };
  const draftFields = taskTitle => ({
    title: taskTitle,
    summary: '梳理证据',
    requirements: '至少列出两条证据',
    objectives: ['辨识论据'],
    checklist: [],
    publicMaterials: [],
    assessment: '',
    helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    activityTools: [toolV1],
  });
  const draftA = await workspace.execute(teacher, courseId, { action: 'create', requestId: randomUUID(), fields: draftFields('任务草稿 A') });
  const draftB = await workspace.execute(teacher, courseId, { action: 'create', requestId: randomUUID(), fields: draftFields('任务已发布 B') });
  const previewB = await workspace.execute(teacher, courseId, { action: 'preview', requestId: randomUUID(), draftId: draftB.draftId, revision: draftB.revision, scope: 'course' });
  const releaseB = await workspace.execute(teacher, courseId, { action: 'confirm', requestId: previewB.requestId, previewId: previewB.previewId });
  const draftC = await workspace.execute(teacher, courseId, { action: 'create', requestId: randomUUID(), fields: draftFields('任务草稿 C') });

  // Student opens released task B (pinned at v1) and submits a declarative semantic reference (component-state-objects)
  const studentAct = await learning.createCourse(student, { requestId: randomUUID(), releaseId: releaseB.releaseId });
  const boundComp = studentAct.course.components[0];
  // A school upgraded in place still has v1 resources pinned directly under their manifest IDs.
  const legacyEntry = boundComp.definition.manifest.entry;
  const legacyScope = `component/${libV1.item.componentId}/1`;
  await schoolStorage.stageResource({ uploadId: legacyEntry.resourceId, scope: legacyScope,
    bytes: Buffer.from(libCreated.draft.bundle.contentBase64, 'base64'), mediaType: legacyEntry.mediaType, contentVersion: 1 });
  await schoolStorage.request({ requestId: randomUUID(), fingerprint: legacyEntry.sha256 },
    tx => tx.reference(legacyScope, legacyEntry.resourceId));
  const stateContent = { cards: [{ id: 'c1', title: '一手文献反驳' }] };
  const stateValue = JSON.stringify({
    formatVersion: 1,
    instanceId: componentInstanceId(studentAct.activityId, boundComp.key),
    componentId: boundComp.definition.manifest.componentId,
    version: boundComp.definition.manifest.version,
    definitionDigest: boundComp.definition.digest,
    stateVersion: boundComp.definition.manifest.stateVersion,
    operationId: randomUUID(),
    content: stateContent,
  });
  const stateFile = {
    objectId: randomUUID(),
    contentId: randomUUID(),
    name: componentStateName(boundComp.key),
    kind: 'state',
    encoding: 'json',
    mediaType: 'application/vnd.xunjie.component-state+json',
    value: stateValue,
  };
  await learning.works.sync(student, studentAct.activityId, { requestId: randomUUID(), baseRevision: 0, files: [stateFile] });

  const semanticRange = { kind: 'semantic', formatVersion: 1, typeId: 'component-state-objects', version: 1, target: { objectIds: ['c1'] }, start: 0, end: 1 };
  const validCopy = semanticReferenceCopy(semanticRange, stateContent, { declarations: boundComp.definition.manifest.semanticReferences });
  const semanticSource = {
    kind: 'component',
    formatVersion: 1,
    environmentId: student.environmentId,
    spaceId: student.spaceId,
    principalId: student.principalId,
    activityId: studentAct.activityId,
    instanceId: componentInstanceId(studentAct.activityId, boundComp.key),
    componentId: boundComp.definition.manifest.componentId,
    componentVersion: boundComp.definition.manifest.version,
    definitionDigest: boundComp.definition.digest,
    bindingKey: boundComp.key,
    objectId: stateFile.objectId,
    contentId: stateFile.contentId,
    origin: 'state',
    requestId: null,
    executionRef: null,
  };
  const validRef = {
    referenceId: randomUUID(),
    sourceName: '可同步论证卡',
    source: semanticSource,
    range: { ...semanticRange, end: validCopy.length },
    copy: validCopy,
    copyDigest: createHash('sha256').update(validCopy, 'utf8').digest('hex'),
  };
  await learning.drafts.verifyReferences(student, studentAct.activityId, { bases: [], references: [validRef] });
  const spoofCopy = '篡改的伪造卡片标题';
  await assert.rejects(
    learning.drafts.verifyReferences(student, studentAct.activityId, {
      bases: [],
      references: [{ ...validRef, range: { ...semanticRange, end: spoofCopy.length }, copy: spoofCopy, copyDigest: createHash('sha256').update(spoofCopy, 'utf8').digest('hex') }],
    }),
    err => err instanceof StorageError,
  );

  // Fork self next draft v2 (same stateVersion: 1) & publish
  const forkedV2 = await library.execute(teacher, { action: 'forkVersion', requestId: randomUUID(), sourceComponentId: libV1.item.componentId, sourceVersion: 1 });
  const v2Pack = packUtf8(renderAuthoredComponent({ title: '可同步论证卡', markup: '<div id="app">v2</div>', css: '', script: '' }));
  const savedV2 = await library.execute(teacher, {
    action: 'saveDraft',
    requestId: randomUUID(),
    componentId: libV1.item.componentId,
    draftId: forkedV2.draft.draftId,
    bundle: {
      ...forkedV2.draft.bundle,
      contentBase64: v2Pack.base64,
      manifest: {
        ...forkedV2.draft.bundle.manifest,
        entry: { resourceId: v2Pack.resourceId, sha256: v2Pack.sha256, byteLength: v2Pack.byteLength, mediaType: 'text/html' },
      },
    },
  });
  await library.execute(teacher, { action: 'publishVersion', requestId: randomUUID(), componentId: libV1.item.componentId, draftId: savedV2.draft.draftId });

  const usagesAtV2 = await library.execute(teacher, { action: 'listTaskUsages', componentId: libV1.item.componentId });
  assert.equal(usagesAtV2.length, 3);
  assert.deepEqual(usagesAtV2.filter(item => item.published).map(item => item.draftId), [draftB.draftId]);
  assert.ok(usagesAtV2.every(u => u.compatibility === 'compatible' && u.needsUpdate === true));

  const syncRes = await library.execute(teacher, {
    action: 'syncTaskDrafts',
    requestId: randomUUID(),
    componentId: libV1.item.componentId,
    targetVersion: 2,
    draftIds: [draftA.draftId, draftB.draftId],
  });
  assert.deepEqual(syncRes.syncedDraftIds, [draftA.draftId]);
  assert.deepEqual(syncRes.skippedDraftIds, [draftB.draftId]);

  // Verify published release B still untouched at v1
  const releaseBCheck = await courses.readRelease(student, releaseB.releaseId);
  assert.equal(releaseBCheck.components[0].definition.manifest.version, 1);

  // Publish v3 with stateVersion: 2 -> both Draft A (v2) and Draft C (v1) show state-version-changed
  const forkedV3 = await library.execute(teacher, { action: 'forkVersion', requestId: randomUUID(), sourceComponentId: libV1.item.componentId, sourceVersion: 2 });
  const savedV3 = await library.execute(teacher, {
    action: 'saveDraft',
    requestId: randomUUID(),
    componentId: libV1.item.componentId,
    draftId: forkedV3.draft.draftId,
    bundle: {
      ...forkedV3.draft.bundle,
      manifest: { ...forkedV3.draft.bundle.manifest, stateVersion: 2 },
    },
  });
  await library.execute(teacher, { action: 'publishVersion', requestId: randomUUID(), componentId: libV1.item.componentId, draftId: savedV3.draft.draftId });

  const usagesAtV3 = await library.execute(teacher, { action: 'listTaskUsages', componentId: libV1.item.componentId });
  const usageA = usagesAtV3.find(u => u.draftId === draftA.draftId);
  const usageC = usagesAtV3.find(u => u.draftId === draftC.draftId);
  assert.equal(usageA.pinnedVersion, 2);
  assert.equal(usageA.revision, 2);
  assert.equal(usageA.compatibility, 'state-version-changed');
  assert.equal(usageC.pinnedVersion, 1);
  assert.equal(usageC.compatibility, 'state-version-changed');

  const question = await learning.drafts.read(student, studentAct.activityId);
  const { copyDigest: _verifiedDigest, ...inputRef } = validRef;
  await learning.drafts.sync(student, studentAct.activityId, { requestId: randomUUID(), draftId: question.draftId,
    baseRevision: question.revision, question: '这条史料支持哪个观点？', references: [inputRef], bases: [] });
  const revision = await workspace.execute(teacher, courseId, { action: 'revise', requestId: randomUUID(), releaseId: releaseB.releaseId });
  const [oldTool] = revision.fields.activityTools;
  assert.equal(oldTool.sourceReleaseId, releaseB.releaseId);
  const chosen = useLibraryActivityVersion(oldTool, 3, savedV3.draft.bundle.manifest.entry.sha256, 4);
  const updated = await workspace.execute(teacher, courseId, { action: 'save', requestId: randomUUID(),
    draftId: revision.draftId, revision: revision.revision, fields: { ...revision.fields, activityTools: [chosen] } });
  const preview = await workspace.execute(teacher, courseId, { action: 'preview', requestId: randomUUID(),
    draftId: updated.draftId, revision: updated.revision, scope: 'course' });
  assert.deepEqual(preview.blocking, []);
  assert.equal((await courses.readRelease(student, releaseB.releaseId)).components[0].definition.manifest.version, 1);
  const next = await workspace.execute(teacher, courseId, { action: 'confirm', requestId: preview.requestId, previewId: preview.previewId });
  assert.equal(next.taskId, releaseB.taskId);
  assert.notEqual(next.releaseId, releaseB.releaseId);
  assert.equal((await courses.readRelease(student, next.releaseId)).components[0].definition.manifest.version, 3);
  assert.equal((await courses.readRelease(student, releaseB.releaseId)).components[0].definition.manifest.version, 1);
  assert.equal((await courses.readComponent(student, releaseB.releaseId, oldTool.key)).contentBase64, libCreated.draft.bundle.contentBase64);
  assert.equal((await courses.readComponent(student, next.releaseId, oldTool.key)).contentBase64, v2Pack.base64);
  await learning.drafts.verifyReferences(student, studentAct.activityId, { bases: [], references: [inputRef] });
  const afterUpdate = await library.execute(teacher, { action: 'listTaskUsages', componentId: libV1.item.componentId });
  assert.deepEqual(afterUpdate.filter(item => item.published).map(item => [item.taskId, item.pinnedVersion, item.needsUpdate]),
    [[releaseB.taskId, 3, false]]);

  const componentId = libV1.item.componentId;
  await library.execute(teacher, { action: 'archive', requestId: randomUUID(), componentId, archived: true });
  await library.execute(teacher, { action: 'delete', requestId: randomUUID(), componentId });
  assert.ok(!(await library.list(teacher)).items.some(item => item.componentId === componentId));
  await assert.rejects(library.execute(teacher, { action: 'read', componentId }), { code: 'missing' });
  await assert.rejects(library.execute(teacher, { action: 'archive', requestId: randomUUID(), componentId, archived: false }), { code: 'missing' });
  const stillUsable = await workspace.execute(teacher, courseId, { action: 'preview', requestId: randomUUID(),
    draftId: draftA.draftId, revision: usageA.revision, scope: 'course' });
  assert.deepEqual(stillUsable.blocking, []);
  assert.equal((await courses.readComponent(student, releaseB.releaseId, oldTool.key)).contentBase64, libCreated.draft.bundle.contentBase64);
  await learning.drafts.verifyReferences(student, studentAct.activityId, { bases: [], references: [inputRef] });

  await validateTeacherComponentLibrary(learningStorage);
  await validateLearningData(learningStorage);
});

test('WP10 Phase 3 real-postgres runtime: cross-machine preparation reports & C4 deployment diagnostics aggregation', async t => {
  const { openDomain } = await setupPg(t);
  const schoolStorage = await openDomain(spaceCourseMigrations);
  const learningStorage = await openDomain(learningMigrations);

  const spaces = createSpaces(schoolStorage);
  const courses = createCourses(schoolStorage, spaces);
  const teacher = await spaces.createMember({ requestId: randomUUID(), loginName: 'p3-teacher', password: randomUUID() });
  const student = await spaces.createMember({ requestId: randomUUID(), loginName: 'p3-student', password: randomUUID() });
  await spaces.setMemberPermission({ requestId: randomUUID(), principalId: teacher.principalId, permission: 'course.manage', enabled: true });

  const library = createTeacherComponentLibrary(learningStorage, {
    authorize: async () => {},
    simulateAgent: simulateComponentAgentRun,
    readPreparationReports: (_id, componentId, version) => courses.readComponentReportsByVersion(componentId, version),
    listDeployments: (_id, definitionDigest) => courses.listComponentDeployments(definitionDigest),
  });

  const c4Html = packUtf8(renderAuthoredComponent({ title: 'C4 受控累加器', markup: '<div id="app">ready</div>', css: '', script: '' }));
  const draftCreated = await library.execute(teacher, {
    action: 'createDraft',
    requestId: randomUUID(),
    origin: 'authored',
    title: 'C4 受控累加器',
    summary: '原生会话执行与跨机诊断验证组件',
    tags: ['系统', 'C4'],
    bundle: {
      requestId: randomUUID(),
      manifest: {
        formatVersion: 4,
        componentId: randomUUID(),
        version: 1,
        hostApiVersion: 1,
        preparationProtocolVersion: 2,
        title: 'C4 受控累加器',
        entry: {
          resourceId: c4Html.resourceId,
          sha256: c4Html.sha256,
          byteLength: c4Html.byteLength,
          mediaType: 'text/html',
        },
        stateVersion: 1,
        stateShape: { type: 'object', properties: { steps: { type: 'number' } } },
        initialState: { steps: 0 },
        requiredCapabilities: ['workspace.read', 'workspace.change', 'execution.submit'],
        execution: {
          kind: 'native-session',
          session: {
            adapterId: 'four-state-accumulator',
            adapterVersion: 1,
            parameters: { type: 'object', properties: {} },
            operation: {
              operationId: 'step',
              parameters: { type: 'object', properties: { value: { type: 'number' } } },
              result: { type: 'object', properties: { value: { type: 'number' } } },
            },
            budgets: {
              operationTimeoutMs: 2000,
              idleMs: 10000,
              maxMs: 60000,
              memoryMiB: 64,
              inputBytes: 1024,
              outputBytes: 4096,
              concurrentSessions: 1,
              queuedSessions: 2,
            },
          },
        },
        environment: {
          preparationType: 'browser',
          preparationProtocolVersion: 2,
          requiredFeatures: ['sandboxed-iframe', 'message-port'],
          selfTestVersion: 1,
        },
        selfTest: {
          selfTestVersion: 1,
          kind: 'state-roundtrip',
          checks: [
            { checkId: 'valid-init', description: 'valid state', sampleState: { steps: 0 }, expectValid: true },
            { checkId: 'invalid-str', description: 'reject bad state', sampleState: { steps: 'bad' }, expectValid: false },
          ],
        },
      },
      contentBase64: c4Html.base64,
    },
  });
  const published = await library.execute(teacher, {
    action: 'publishVersion',
    requestId: randomUUID(),
    componentId: draftCreated.item.componentId,
    draftId: draftCreated.draft.draftId,
  });
  assert.equal(published.item.capabilityLevel, 'C4');

  // Calling diagnostics before school registration returns empty slices cleanly (never throws missing)
  const emptyDiag = await library.execute(teacher, {
    action: 'readPreparationDiagnostics',
    componentId: published.item.componentId,
    version: 1,
  });
  assert.equal(emptyDiag.totalReports, 0);
  assert.deepEqual(emptyDiag.deploymentTargets, []);

  // Register component on school & release course
  const exported = await library.execute(teacher, {
    action: 'exportVersion',
    componentId: published.item.componentId,
    version: 1,
  });
  await courses.components.register(exported);
  await courses.components.setStatus({
    requestId: randomUUID(),
    componentId: exported.manifest.componentId,
    version: 1,
    enabled: true,
  });

  const definitionDigest = exported.digest
    ? exported.digest
    : sha256(Buffer.from(JSON.stringify(exported.manifest), 'utf8'));
  const def = await courses.components.read(exported.manifest.componentId, 1);

  const courseId = randomUUID();
  const taskId = randomUUID();
  const releaseId = randomUUID();
  const bindings = [
    {
      key: 'acc-student',
      definition: def,
      configuration: { title: '本机累加器', placement: 'step' },
      materialIds: [],
    },
    {
      key: 'acc-school',
      definition: def,
      configuration: { title: '学校累加器', placement: 'companion' },
      materialIds: [],
    },
  ];
  await courses.registerRelease({
    formatVersion: 1,
    requestId: randomUUID(),
    course: { courseId, name: '系统实验' },
    task: { taskId, title: 'C4 受控会话任务', summary: '' },
    release: {
      releaseId,
      objectives: ['理解状态转移'],
      requirements: '完成实验并记录观测。',
      materials: [],
      starterWorks: [],
      capabilities: [],
      components: bindings,
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' },
    },
    resources: [],
  });
  await courses.setAccess({ requestId: randomUUID(), courseId, principalId: student.principalId, active: true });

  const executionDesign = createCourseExecutionDesign(schoolStorage, {
    authorize: async () => {},
    prepareSchoolRuntime: async () => ({ ready: false, detail: '学校算力节点尚未启用隔离沙箱' }),
  });
  const sharedBudgets = {
    concurrentSessions: 1,
    idleMs: 10000,
    inputBytes: 1024,
    maxMs: 60000,
    memoryMiB: 64,
    operationTimeoutMs: 2000,
    outputBytes: 4096,
    queuedSessions: 2,
  };
  await executionDesign.prepareCourseDeployment(teacher, {
    requestId: randomUUID(),
    courseId,
    taskId,
    releaseId,
    components: bindings,
    plan: {
      version: 2,
      planId: 'c4-runtime-plan',
      planVersion: 1,
      components: bindings.map(b => ({
        key: b.key,
        definitionDigest: def.digest,
        configurationDigest: sha256(Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(b.configuration).sort(([a], [z]) => a.localeCompare(z, 'en')))), 'utf8')),
        operations: ['step'],
      })),
      placements: [
        {
          componentKey: 'acc-student',
          operationId: 'step',
          target: 'student-runtime',
          resources: [{ resourceId: def.manifest.entry.resourceId, sha256: def.manifest.entry.sha256, byteLength: def.manifest.entry.byteLength }],
          budgets: sharedBudgets,
        },
        {
          componentKey: 'acc-school',
          operationId: 'step',
          target: 'school-runtime',
          resources: [{ resourceId: def.manifest.entry.resourceId, sha256: def.manifest.entry.sha256, byteLength: def.manifest.entry.byteLength }],
          budgets: sharedBudgets,
        },
      ],
      capabilities: ['execution.submit', 'native-session'],
      resources: { browser: null, native: { memoryMiB: 64, operationTimeoutMs: 2000, maxMs: 60000 } },
      locations: ['native'],
      remote: null,
    },
  });

  const submitReport = async overrides => courses.submitComponentReport(student, releaseId, 'acc-student', {
    reportId: randomUUID(),
    requestId: randomUUID(),
    report: {
      formatVersion: 1,
      componentId: exported.manifest.componentId,
      version: 1,
      definitionDigest: def.digest || definitionDigest,
      preparationProtocolVersion: 2,
      selfTestVersion: 1,
      hostVersion: '1.0.0',
      capabilities: [{ capability: 'execution.submit', availability: 'available', reason: 'none', verification: 'verified' }],
      resourceBytes: def.manifest.entry.byteLength,
      ...overrides,
    },
  });

  await submitReport({
    device: { platform: 'windows-x64', browser: 'chrome', browserVersion: '132', features: ['sandboxed-frame'], preparationImplementationVersion: 1 },
    status: 'ready',
    reason: 'none',
    stage: 'activate',
    durationMs: 120,
    cacheHit: true,
    preview: false,
  });
  await submitReport({
    device: { platform: 'macos-arm64', browser: 'safari', browserVersion: '18', features: [], preparationImplementationVersion: 1 },
    capabilities: [{ capability: 'execution.submit', availability: 'unavailable', reason: 'device-feature-missing', verification: 'failed' }],
    status: 'unsupported-device',
    reason: 'device-feature-missing',
    stage: 'detect',
    durationMs: 40,
    cacheHit: false,
    preview: false,
    memoryNote: '缺少 WebAssembly SIMD',
  });
  await submitReport({
    device: { platform: 'linux-x64', browser: 'chrome', browserVersion: '132', features: ['sandboxed-frame'], preparationImplementationVersion: 1 },
    status: 'ready',
    reason: 'none',
    stage: 'activate',
    durationMs: 95,
    cacheHit: false,
    preview: true,
  });

  const diag = await library.execute(teacher, {
    action: 'readPreparationDiagnostics',
    componentId: published.item.componentId,
    version: 1,
  });
  assert.equal(diag.capabilityLevel, 'C4');
  assert.equal(diag.executionKind, 'native-session');
  assert.equal(diag.totalReports, 3);
  assert.equal(diag.classroomReports, 2);
  assert.equal(diag.previewReports, 1);
  assert.equal(diag.statusCounts.ready, 1);
  assert.equal(diag.statusCounts['unsupported-device'], 1);
  assert.equal(diag.byPlatform.length, 2);
  assert.equal(diag.failureHotspots.length, 1);
  assert.equal(diag.failureHotspots[0].stage, 'detect');
  assert.equal(diag.failureHotspots[0].reason, 'device-feature-missing');
  assert.equal(diag.failureHotspots[0].sampleNote, '缺少 WebAssembly SIMD');
  assert.equal(diag.recentReports.length, 3);
  assert.equal(diag.deploymentTargets.length, 1);
  assert.equal(diag.deploymentTargets[0].state, 'blocked');
  assert.deepEqual(diag.targetSummary, [
    { target: 'student-runtime', ready: 1, unavailable: 0 },
    { target: 'school-runtime', ready: 0, unavailable: 1 },
  ]);
  assert.ok(diag.advisoryNote.includes('不构成任何新设备的就绪凭据'));

  await validateTeacherComponentLibrary(learningStorage);
  await validateLearningData(learningStorage);
});
