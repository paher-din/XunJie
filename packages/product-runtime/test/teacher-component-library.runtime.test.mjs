import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { renderAuthoredComponent } from '@xunjie/ui/course-component';
import { createFileBackend, openStorage, provisionStorage, StorageError } from '@xunjie/storage';
import {
  collectLearningSources,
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
  const entry = packUtf8(`<!doctype html><html><head><style>body{font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif}</style></head><body><p>c2</p><script>
    addEventListener('message', event => {
      if (event.data.method !== 'host.initialize') return;
      const port = event.ports[0], { connectionId, instanceId } = event.data;
      port.onmessage = ({ data }) => {
        if (data.request?.method !== 'preparation.load') return;
        for (const dep of data.request.payload.dependencies) {
          const script = document.createElement('script');
          script.textContent = atob(dep.scriptBase64);
          document.body.append(script);
        }
        port.postMessage({ preparationProtocolVersion:1, connectionId, instanceId, replyTo:data.messageId,
          observation:{kind:'loaded',loaded:window.PinHelper?.ready ? [{dependencyId:'pin-helper',globals:['PinHelper']}] : []} });
      };
      port.postMessage({hostApiVersion:1,connectionId,instanceId,messageId:crypto.randomUUID(),method:'component.ready',payload:{}});
    });
    </script></body></html>`);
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
        kind: 'state-roundtrip',
        checks: [
          { checkId: 'valid', description: 'ok', sampleState: { text: 'a' }, expectValid: true },
          { checkId: 'invalid', description: 'reject', sampleState: { text: 123 }, expectValid: false },
        ],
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
  const library = createTeacherComponentLibrary(storage, { authorize: async () => {} });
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

test('teacher component library lifecycle: migration v46, L1 publish block, SHA-256 dedup, immutable versions, fork/archive/import & source-closure', async t => {
  const { openDomain } = await setupPg(t);
  const learningStorage = await openDomain(learningMigrations);
  assert.equal(learningMigrations.at(-1)?.version, 46);

  const identity = {
    environmentId: learningStorage.owner.environmentId,
    spaceId: randomUUID(),
    principalId: randomUUID(),
    kind: 'school',
    name: '林老师',
  };
  const library = createTeacherComponentLibrary(learningStorage, { authorize: async () => {} });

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
        entry: { resourceId: v2Pack.resourceId, sha256: v2Pack.sha256, byteLength: v2Pack.byteLength, mediaType: 'text/html' },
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

  const library = createTeacherComponentLibrary(learningStorage, { authorize: async () => {} });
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
