import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { modelToolSchema } from '@xunjie/contracts/model-connections';
import test from 'node:test';
import { createComponentWorkflow } from '../dist/teacher-assistant/component-workflow.js';
import { createAuthoredComponentTool } from '../dist/teacher-assistant/component-tool.js';
import { validateForPublication } from '@xunjie/learning-space/component-presentation';
import { createTeacherComponentPluginTools } from '../dist/teacher-assistant/component-plugin-tools.js';
import { readComponentDesign, repairedSubmission } from '../dist/teacher-assistant/component-revision.js';
import { componentFrameFeedback } from '../dist/teacher-assistant/component-frames.js';
import { preflight } from '../dist/teacher-assistant/component-preflight.js';
import { renderOpeningProof } from '../dist/teacher-assistant/component-browser.js';
import { renderAuthoredComponent } from '@xunjie/ui/course-component';

test('opening proof distinguishes offscreen height, horizontal overflow and intercepted controls', {
  skip: process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome',
}, async () => {
  const proof = css => renderOpeningProof(renderAuthoredComponent({title:'地形',
    markup:'<p id="map">剖面</p><button id="pick">选 A</button><div id="cover">图例</div>',
    css:'#pick{position:absolute;top:100px;left:100px;width:100px;height:44px}' + css,script:''}),
    {entryId:'pick',materialId:'map'}, new AbortController().signal);
  await assert.rejects(proof('#pick{top:814px}'), e => /#pick.*首屏下方.*760/.test(e.message) && !/宽度/.test(e.message));
  await assert.rejects(proof('#pick{left:1100px}'), /#pick.*横向.*1120/);
  await assert.rejects(proof('#cover{position:absolute;inset:0;z-index:3}'), /#pick.*遮挡.*#cover/);
  assert.equal((await proof('#cover{position:absolute;inset:0;pointer-events:none}')).bounds.length,2);
});

test('a component can be previewed after student checks while full publication still rejects visual defects', { skip: process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome; set XUNJIE_COMPONENT_CHROME_TEST=1' }, async () => {
  const tool = createAuthoredComponentTool(true, {
    direction: '材料在先，操作后显示结果', materialId: 'material', entryId: 'start',
  }, [], { checkDraftPackage: true });
  const result = await tool.execute({
    toolCallId: randomUUID(), name: tool.definition.name,
    input: {
      title: '测试组件', goal: '观察点击后的反馈',
      markup: '<p id="material">课堂材料</p><button class="primary" id="start">观察</button><p id="result">尚未操作</p>',
      css: '#material { font-size: 14px; }',
      script: "document.getElementById('start').onclick = () => { document.getElementById('result').textContent = '观察完成'; };",
      requiredActions: ['click'],
      checks: [{ name: '观察', steps: [{ action: 'click', target: 'start' }, { action: 'text', target: 'result', contains: '观察完成' }] }],
    },
  }, { signal: new AbortController().signal, assertActive: async () => {} });
  assert.equal(result.outcome, 'success', result.summary);
  assert.match(result.summary, /草稿预览/);
  assert.match(result.summary, /760 \/ 320 px #material 的字号 14px/);
  assert.deepEqual(result.data.browserReview.widths, [760, 320]);
  const report = await validateForPublication(result.data.bundle);
  assert.equal(report.valid, false);
  assert.match(report.errors.map(issue => issue.message).join(' '), /字号 14px/);
});

test('publication discovers an ARIA-locked point only after it is enabled and still inspects its click', { skip: process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome' }, async () => {
  const tool = createAuthoredComponentTool(true, {
    direction: '提交预测后移动点', materialId: 'material', entryId: 'start',
  }, [], { checkDraftPackage: true });
  for (const broken of [false, true]) {
    const result = await tool.execute({ toolCallId: randomUUID(), name: tool.definition.name, input: {
      title: '移动点', goal: '提交预测再移动点',
      markup: '<p id="material">坐标</p><button class="primary" id="start">提交预测</button><button id="point" aria-disabled="true">点 A</button><p id="result">等待预测</p>',
      css: broken ? '#result.moved { font-size: 14px; }' : '',
      script: "document.getElementById('start').onclick = () => { document.getElementById('point').setAttribute('aria-disabled','false'); document.getElementById('result').textContent = '可以移动'; }; document.getElementById('point').onclick = () => { document.getElementById('result').classList.add('moved'); };",
      requiredActions: ['click'],
      checks: [{ name: '解锁', steps: [{ action: 'click', target: 'start' }, { action: 'text', target: 'result', contains: '可以移动' }] }],
    } }, { signal: new AbortController().signal, assertActive: async () => {} });
    assert.equal(result.outcome, 'success', result.summary);
    const report = await validateForPublication(result.data.bundle);
    assert.equal(report.valid, !broken, JSON.stringify(report.errors));
    if (broken) assert.match(report.errors.map(issue => issue.message).join(' '), /字号 14px/);
  }
});

test('preview reports a formal button override visible only after selection', {skip:process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome'}, async () => {
  const tool = createAuthoredComponentTool(true, {direction:'选择坡段',materialId:'title',entryId:'seg2'});
  const build = css => tool.execute({toolCallId:randomUUID(),name:tool.definition.name,input:{
    title:'坡度',goal:'选出最陡段',requiredActions:['click'],
    markup:'<h1 id="title">坡度</h1><button id="seg2" class="choice" aria-pressed="false">第二段</button><p id="out">待选</p>',
    css,script:"document.getElementById('seg2').onclick=function(){this.setAttribute('aria-pressed','true');document.getElementById('out').textContent='已选'}",
    checks:[{name:'选中',steps:[{action:'click',target:'seg2'},{action:'text',target:'out',contains:'已选'}]}],
  }},{signal:new AbortController().signal,assertActive:async()=>{}});
  const draft = await build('.choice[aria-pressed=true]{border-color:var(--accent)}');
  assert.equal(draft.outcome,'success',draft.summary);
  assert.match(draft.summary,/选中.*第 1 步.*#seg2.*border-top-color/);
  const repaired = await build('');
  assert.equal(repaired.outcome,'success',repaired.summary);
  assert.doesNotMatch(repaired.summary,/样式与发布要求不符/);
});

test('opening review flags a title and its inline annotation together, then clears them after repair', { skip: process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome' }, async () => {
  const tool = createAuthoredComponentTool(true, {direction:'选择轮次', materialId:'title', entryId:'start'});
  const build = css => tool.execute({toolCallId:randomUUID(), name:tool.definition.name, input:{
    title:'读图', goal:'观察提示', requiredActions:['click'],
    markup:'<h1 id="title">读图</h1><h3>时间轴<span id="note">当前轮次</span></h3><button id="start">开始</button><button id="another">下一轮</button><p id="out">待选</p>',
    css, script:"document.getElementById('start').onclick=()=>document.getElementById('out').textContent='已选'",
    checks:[{name:'选中',steps:[{action:'click',target:'start'},{action:'text',target:'out',contains:'已选'}]}],
  }}, {signal:new AbortController().signal, assertActive:async()=>{}});
  const draft = await build('h1{font-size:22px}#note{font-size:11px}button{font-size:12px;padding-left:5px}');
  assert.equal(draft.outcome,'success', draft.summary);
  assert.match(draft.summary, /#title 的 font-size 为 22px.*#note 的 font-size 为 11px/);
  assert.match(draft.summary, /#start 的 font-size 为 12px.*共 2 处.*#start 的 padding-left 为 5px/);
  const fixed = await build('');
  assert.equal(fixed.outcome,'success',fixed.summary);
  assert.doesNotMatch(fixed.summary,/样式与发布要求不符/);
});

test('preview and publication both detect clipped multiline controls after dependent actions', { skip: process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome' }, async () => {
  const tool = createAuthoredComponentTool(true);
  const setup = [{ action: 'click', target: 'first' }, { action: 'text', target: 'status', contains: '已选' }];
  const checks = [{ name: '选好之后再打开', steps: [...setup,
    { action: 'click', target: 'second' }, { action: 'text', target: 'option', contains: '说明' }] }];
  const build = (steps, css) => tool.execute({
    toolCallId: randomUUID(), name: tool.definition.name, input: {
      title: '选择实验', goal: '读取选项说明', requiredActions: ['click'], checks: steps,
      markup: '<button id="first">选择</button><button id="second">展开</button><p id="status">待选择</p>' +
        '<h3 id="stage" hidden>已选材料</h3><div id="choices" hidden><button class="choice" id="option"><span>标题</span><span>一段说明</span><span>操作提示</span></button></div>',
      css: '#option span{display:block;line-height:24px}#option{display:block}#stage{font-size:13px}' + css,
      script: "let chosen=false;document.getElementById('first').onclick=()=>{chosen=!chosen;document.getElementById('stage').hidden=!chosen;document.getElementById('status').textContent=chosen?'已选':'待选择'};document.getElementById('second').onclick=()=>{if(chosen)document.getElementById('choices').hidden=false}",
    },
  }, { signal: new AbortController().signal, assertActive: async () => {} });
  const clipped = '#option{height:36px;overflow:hidden}';
  const preview = await build(checks, clipped);
  assert.equal(preview.outcome, 'error', preview.summary);
  assert.match(preview.summary, /#option.*文字/);
  const legacy = await build([{ name: '选择', steps: setup }], clipped);
  assert.equal(legacy.outcome, 'success', legacy.summary);
  const report = await validateForPublication(legacy.data.bundle, { checks });
  assert.equal(report.valid, false);
  assert.equal(report.errors.length, 2);
  assert.ok(report.errors.some(e => /选好之后再打开.*#stage.*13px/.test(e.message)));
  assert.ok(report.errors.some(e => /选好之后再打开.*#option.*文字/.test(e.message)));
  const readable = await build(checks, '#option{height:auto;position:relative;overflow:visible}#option span:last-child{position:absolute;top:100%}');
  assert.equal(readable.outcome, 'success', readable.summary);
});

test('SVG labels are readable in a real interaction, including the failed assertion diagnostic', { skip: process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome' }, async () => {
  const tool = createAuthoredComponentTool(true);
  const play = contains => tool.execute({ toolCallId: randomUUID(), name: tool.definition.name, input: {
    title: '读图', goal: '核对图中距离', requiredActions: ['click'],
    markup: '<button id="next">推进</button><svg><text id="distance" x="8" y="30">0</text></svg>', css: '',
    script: "document.querySelector('#next').onclick=()=>document.querySelector('#distance').textContent='42 km'",
    checks: [{name:'读取图示', steps:[{action:'click',target:'next'},{action:'text',target:'distance',contains}]}],
  } }, { signal: new AbortController().signal, assertActive: async () => {} });
  const good = await play('42 km');
  assert.equal(good.outcome, 'success', good.summary);
  assert.match((await play('43 km')).summary, /应含「43 km」，当前为「42 km」/);
});

test('an edge label must keep the digits of a single measurement together', { skip: process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome' }, async () => {
  const tool = createAuthoredComponentTool(true);
  const play = css => tool.execute({ toolCallId:randomUUID(), name:tool.definition.name, input:{
    title:'读数',goal:'读取末端刻度',requiredActions:['click'],
    markup:'<div id="axis"><span>16</span></div><button id="run">读取</button><p id="out">未读</p>',
    css:'#axis{position:relative;height:60px}#axis span{position:absolute;right:0;overflow-wrap:anywhere;width:1px;' + css + '}',
    script:"document.getElementById('run').onclick=()=>document.getElementById('out').textContent='已读'",
    checks:[{name:'读数',steps:[{action:'click',target:'run'},{action:'text',target:'out',contains:'已读'}]}],
  } }, {signal:new AbortController().signal,assertActive:async()=>{}});
  assert.match((await play('')).summary,/#axis.*16.*多行/);
  const fixed = await play('width:max-content;white-space:nowrap');
  assert.equal(fixed.outcome,'success',fixed.summary);
});

test('a drag lands at the exact tick, and grid labels tolerate line breaks without changing order', { skip: process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome' }, async () => {
  const tool = createAuthoredComponentTool(true);
  const play = (contains, extra = '') => tool.execute({ toolCallId: randomUUID(), name: tool.definition.name, input: {
    title: '刻度与队列', goal: '命中中心刻度', requiredActions: ['drag'],
    markup: '<div id="start">移动</div><div id="tick">20</div><div id="queue">待放置</div>' + extra,
    css: '#start,#tick{position:absolute;top:200px;left:24px;width:40px;height:40px}#tick{left:200px}#queue{display:grid}',
    script: "document.onmouseup=e=>{const b=document.getElementById('tick').getBoundingClientRect();document.getElementById('queue').innerHTML=Math.abs(e.clientX-b.left-b.width/2)<0.5?'<span>P3</span><span>→</span><span>P1</span>':'未命中'}",
    checks: [{name:'放置', steps:[{action:'drag',target:'start',to:'tick'},{action:'text',target:'queue',contains}]}],
  } }, { signal: new AbortController().signal, assertActive: async () => {} });
  const correct = await play('P3 → P1');
  assert.equal(correct.outcome, 'success', correct.summary);
  assert.equal(correct.data.browserReview.cases[0].verifiedDrags, 1);
  assert.equal((await play('P1 → P3')).outcome, 'error');
  const blocked = await play('P3 → P1', '<div id="mask" style="position:absolute;inset:0;z-index:3"></div>');
  assert.match(blocked.summary, /#start.*#mask.*遮挡/);
});

test('visual walkthrough uses an observed intermediate result with a later student action', () => {
  const name = '分两次观察';
  const checks = [{ name, steps: [{action:'click',target:'start'}, {action:'drawn',target:'curve'},
    {action:'click',target:'advance'}, {action:'text',target:'depth',contains:'0.20 m'}] }];
  const coverage = {activity:name, feedback:name, evidence:name};
  const presentation = {direction:'观察数据曲线', materialId:'plot', entryId:'start'};
  const review = middleStep => preflight(checks, ['click'], coverage,
    {...presentation, walkthrough:{scenario:name,middleStep}});
  assert.doesNotThrow(() => review(2));
  for (const step of [undefined, 1, 3, 4, 5]) assert.throws(() => review(step), /middleStep/);
  assert.throws(() => preflight([{name,steps:[
    {action:'drag',target:'start',to:'tick'}, {action:'drag',target:'second',to:'tick'},
    {action:'text',target:'result',contains:'完成'},
  ]}], ['drag'], coverage, {...presentation,walkthrough:{scenario:name}}), /第 1 步拖放 #start/);
});

test('rendered screenshots only travel on the producing session’s verified image route', async () => {
  const sessionId = randomUUID(), segmentId = randomUUID();
  const ctx = {sessionId, segmentId, identity:{}, toolCallId:randomUUID(), assertActive:async () => {}};
  const frames = [{label:'开场', png:Buffer.from('sample')}];
  const sent = [];
  let segment = {sessionId, segmentId, connection:{imageInput:false}};
  const models = {segments:{read:async () => segment}, images:{upload:async (...args) => sent.push(args)}};
  const textOnly = await componentFrameFeedback(frames, ctx, models);
  assert.deepEqual(textOnly.images, []);
  assert.match(textOnly.note, /视觉观感待复核/);
  assert.equal(sent.length, 0);
  segment.connection.imageInput = true;
  const visual = await componentFrameFeedback(frames, ctx, models);
  assert.equal(visual.images[0].imageId, sent[0][1].imageId);
  assert.deepEqual(sent[0][1].attachmentScope, {kind:'session',sessionId});
  assert.equal(sent[0][2], segmentId);
  segment = {...segment, sessionId:randomUUID()};
  await assert.rejects(componentFrameFeedback(frames, ctx, models));
  assert.equal(sent.length, 1);
});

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

test('new designs exclude workspace-only tools and reject a build id in detail', async () => {
  const s = createMemorySession();
  const plan = async extra => (await createComponentWorkflow(s.read, undefined, undefined, randomUUID(), true, true,
    { contractAudit: true, ...extra }))[0];
  const fresh = await plan({});
  assert.doesNotMatch(JSON.stringify(fresh.definition.inputSchema), /workspaceSource/);
  assert.match(JSON.stringify((await plan({ workspaceSource: async () => '' })).definition.inputSchema), /workspaceSource/);
  assert.match((await s.run(fresh, { mode:'detail', designId:randomUUID() })).result.summary, /designId.*planId.*retryId/);
  assert.equal(fresh.definition.progress.kind, 'argument-length');
});

test('post-review corrections use the last passing source and retain the same library draft across steps', { skip: process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome' }, async () => {
  const s = createMemorySession(), turnId = randomUUID(), originId = randomUUID(), designId = randomUUID();
  const checks = [{name:'检验', steps:[{action:'click',target:'start'},{action:'text',target:'status',contains:'已选'}]}];
  const design = { materials:'观察对象', layout:'单栏', narrowLayout:'上下排列', interaction:'选择后显示结果' };
  s.calls.set(designId, { name:'design_course_component', state:'closed', input:{}, result:{ kind:'completed', outcome:'success', data:{
    turnId, originId, baseId:null, planId:randomUUID(), acceptance:{ requiredActions:['click'], checks }, returnPaths:[],
    view:{ stage:'detail', title:'观察', goal:'验证点击', design, scenarios:['检验'] },
    presentation:{ materialId:'status', entryId:'start', direction:'先看对象再操作', walkthrough:{ scenario:'检验' } },
  } } });
  let latest;
  const draft = {componentId:randomUUID(),draftId:randomUUID(),updatedAt:new Date().toISOString()}, writes = [];
  const run = async input => {
    const [, build] = await createComponentWorkflow(s.read, undefined, undefined, originId, true, true, {
      contractAudit:true, latestBuild:async () => latest,
      onSavedComponent:async payload => { writes.push(payload); return draft; },
    });
    const saved = await s.run(build, {designId,...input}, turnId);
    if (saved.result.data?.componentDraft || saved.result.data?.browserReview)
      latest = {id:saved.id, saved:saved.result.data.libraryDraft ? {...draft,sourceToolCallId:saved.id} : latest?.saved};
    return saved;
  };
  const first = await run({ markup:'<p id="status">未选</p><button id="start">观察</button>', css:'',
    script:"document.getElementById('start').onclick=()=>document.getElementById('status').textContent='已选'",
    work:{shape:{type:'object',properties:{}},initial:42} });
  assert.equal(first.result.data.componentDraft, true);
  const pass = await run({mode:'repair',draftId:first.id,edits:[],work:{shape:{type:'object',properties:{}},initial:{}}});
  assert.equal(pass.result.outcome, 'success', pass.result.summary);
  assert.ok(pass.result.summary.includes(pass.id));
  assert.match(pass.result.summary, /1120 px，右 320 px/);
  const polish = await run({mode:'repair',draftId:first.id,edits:[{field:'markup',before:'观察',after:'仔细观察'}]});
  assert.equal(polish.result.outcome, 'success', polish.result.summary);
  assert.equal(polish.result.data.sourceDraftId, pass.id);
  assert.equal(polish.result.data.rebasedFrom, first.id);
  assert.equal(writes.length,2);
  assert.equal(writes[0].previous,undefined);
  assert.deepEqual(writes[1].previous,{...draft,sourceToolCallId:pass.id});
  const read = await readComponentDesign(polish.id, s.read, new AbortController().signal);
  assert.match(read.markup,/仔细观察/);
  assert.deepEqual(read.work.initial,{});
  const revisedId = randomUUID(), detail = structuredClone(s.calls.get(designId));
  detail.result.data.baseId = polish.id;
  s.calls.set(revisedId,detail);
  let revisedSource;
  const [, revise] = await createComponentWorkflow(s.read,polish.id,undefined,originId,true,true,{
    contractAudit:true, onSavedComponent:async payload => {revisedSource=payload.authoredSource;return draft;},
  });
  const edited = await s.run(revise,{mode:'edit',designId:revisedId,edits:[{field:'markup',before:'仔细观察',after:'对照观察'}]},turnId);
  assert.equal(edited.result.outcome,'success',edited.result.summary);
  assert.deepEqual(revisedSource,{markup:read.markup.replace('仔细观察','对照观察'),css:read.css,script:read.script,work:read.work});
  const excerpt = await run({mode:'read',designId,draftId:first.id,field:'markup',find:'start'});
  assert.equal(excerpt.result.outcome,'success');
  assert.equal(JSON.parse(excerpt.result.summary).draftId,polish.id);
  assert.match(JSON.parse(excerpt.result.summary).text,/仔细观察/);
  const inferred = await run({ field:'markup', find:'start', draftId: first.id });
  assert.equal(JSON.parse(inferred.result.summary).draftId,polish.id);
  const bounded = await run({ mode:'read', field:'markup', length:8 });
  assert.equal(JSON.parse(bounded.result.summary).text,read.markup.slice(0,8));
  assert.equal(JSON.parse(bounded.result.summary).nextOffset,8);
  assert.match((await run({ mode:'read', field:'css', find:'仔细观察' })).result.summary,/出现在 markup/);
  assert.match((await run({ field:'script', edits:[] })).result.summary,/不可混入修改/);
  assert.match((await run({ mode:'repair', draftId: polish.id, edits:[{field:'markup',before:'不存在',after:'x'}] })).result.summary,/未找到 before.*mode=read、field=markup/);
  assert.equal((await run({mode:'read',draftId:randomUUID(),field:'script'})).result.outcome,'error');
  assert.match((await run({mode:'repair',draftId:randomUUID(),edits:[]})).result.summary,/最新修订链/);
  assert.equal(writes.length,2);
});

test('same-plan changes reuse a verified opening and checks, revalidate changed layout and reject stale receipts', {
  skip: process.env.XUNJIE_COMPONENT_CHROME_TEST !== '1' && 'requires installed Chrome',
}, async () => {
  const s = createMemorySession(), turn = randomUUID(), origin = randomUUID();
  let latest;
  const run = async input => {
    const [tool] = await createComponentWorkflow(s.read, undefined, undefined, origin, true, true,
      { contractAudit:true, visualProof:true, latestDetail: async () => latest });
    return s.run(tool, input, turn);
  };
  const {id:planId} = await run({mode:'confirm',plan:{title:'预测',goal:'观察',activity:'点击',feedback:'显示',evidence:'记录'}});
  const amend = {mode:'detail',planId};
  const design = {materials:'材料',layout:'先读后做',narrowLayout:'单列',interaction:'点击'};
  const checks = ['预测','复核'].map(name => ({name,steps:[{action:'click',target:'go'},{action:'text',target:'result',contains:'已选择'}]}));
  const incomplete = await run(amend);
  assert.match(incomplete.result.summary,/design.*requiredActions.*checks.*coverage.*presentation.*returnPaths.*proof/);
  const first = await run({...amend,design,checks,requiredActions:['click'],returnPaths:[],
    coverage:{activity:'预测',feedback:'预测',evidence:'复核'},
    presentation:{materialId:'result',entryId:'go',direction:'观察后选择',walkthrough:{scenario:'预测'}},
    proof:{markup:'<p id="result">观察</p><button id="go">开始</button>',css:''}});
  assert.equal(first.result.outcome,'success',first.result.summary);
  latest = first.id;
  const changed = await run({...amend,checks:[checks[0]]});
  assert.equal(changed.result.outcome,'success',changed.result.summary);
  assert.deepEqual(changed.result.data.acceptance.checks,checks);
  assert.deepEqual(changed.result.data.view.design,design);
  assert.equal(changed.result.images,undefined);
  assert.match((await run({mode:'detail',retryId:incomplete.id,design})).result.summary,/已保存新设计/);
  latest = changed.id;
  assert.match((await run({...amend,design:{...design,layout:'两栏'}})).result.summary,/proof/);
  const other = await run({mode:'confirm',plan:{title:'另一份',goal:'观察',activity:'点击',feedback:'显示',evidence:'记录'}});
  assert.match((await run({...amend,planId:other.id})).result.summary,/仅可沿用本轮同一方案/);
});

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
  const turn = randomUUID();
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
  }, turn);
  assert.equal(badDetail.result.outcome, 'error');
  assert.match(badDetail.result.summary, /wrongPath/);
  assert.ok(badDetail.result.summary.includes('retryId=' + badDetail.id));
  const amendment = {mode:'detail', retryId:badDetail.id, semanticReferences:[]};
  assert.equal((await s.run(planner, amendment)).result.outcome, 'error', 'cannot use another turn’s draft');
  assert.equal((await s.run(planner, {...amendment,planId:randomUUID()},turn)).result.outcome, 'error');
  const another = await s.run(planner, {...amendment, requiredActions:['drag']}, turn);
  assert.match(another.result.summary, /必做操作/);
  const amended = await s.run(planner, {mode:'detail',retryId:another.id,planId,requiredActions:['click','fill']}, turn);
  assert.equal(amended.result.outcome, 'success', amended.result.summary);
  assert.ok(amended.result.summary.includes(baseDesign.materials));
  assert.equal(amended.result.data.planId, planId);
  assert.deepEqual(amended.result.data.acceptance.checks, baseChecks);
  assert.deepEqual(amended.result.data.view.design, baseDesign);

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
  assert.ok(builder.deferUntilSkillsRead);
  assert.ok(!('checks' in builder.definition.inputSchema.properties), 'avoid duplicating the planner schema on every build');
  const full = { designId: goodDetail.id, markup:'<p>阅读片段</p>', css:'', script:'void 0;',
    checks:baseChecks, requiredActions:['click'], work:{ shape:baseAudit.stateShape, initial:{cards:'wrong type'} } };
  for (const submission of [full, { ...full, mode:'assemble' }]) {
    const attempt = await s.run(builder, submission);
    assert.match(attempt.result.summary, /work\.initial/);
    assert.equal((await repairedSubmission(attempt.id, [], s.read)).code.markup, full.markup);
  }
  assert.equal((await s.run(builder, {...full,mode:'assemble',draftId:randomUUID()})).result.outcome,'error');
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
  const [continuedBuild] = await createTeacherComponentPluginTools({
    resumedInput: { inputId: goodDetail.result.data.originId, context: { pluginRefs: [{ pluginId: 'teacher-component-design', version: '6.2.0' }] } },
  }, new Set(['build_course_component']), {
    readComponentCall: s.read,
    componentLibrary: { latestStage: async () => ({ stageId: goodDetail.id, draft: { id: fixed.id, issue: '作品契约校验失败' } }) },
  });
  assert.ok(continuedBuild.definition.description.includes(fixed.id));
  assert.ok(continuedBuild.definition.description.includes(goodDetail.id));
  const source = await s.run(continuedBuild, { mode:'read', designId:goodDetail.id, draftId:fixed.id, field:'markup', find:'片段' });
  assert.equal(JSON.parse(source.result.summary).text,'<p>阅读片段</p>');
  const next = await repairedSubmission(fixed.id, [{field:'markup',before:'阅读片段',after:'观察材料'}], s.read);
  assert.deepEqual(next.code.work.shape, baseAudit.stateShape);
  assert.equal(next.code.markup, '<p>观察材料</p>');
});

test('Continue restores the confirmed stage for its original teacher input', async () => {
  const s = createMemorySession(), inputId = randomUUID();
  const [planner] = await createComponentWorkflow(s.read, undefined, undefined, inputId, true, true);
  const plan = { title: '课堂实验', goal: '比较两轮实验', activity: '学生预测并观察实验', feedback: '对照预测与实测结果', evidence: '记录观察证据' };
  const saved = await s.run(planner, { mode: 'confirm', plan }, randomUUID(), inputId);
  const [resumed] = await createTeacherComponentPluginTools({
    resumedInput: { inputId, context: { pluginRefs: [{ pluginId: 'teacher-component-design', version: '6.2.0' }] } },
  }, new Set(['design_course_component']), {
    readComponentCall: s.read,
    componentLibrary: { latestStage: async origin => { assert.equal(origin, inputId); return { stageId: saved.id }; } },
  });
  const read = await s.run(resumed, { mode: 'read', field: 'view' }, randomUUID(), inputId);
  assert.equal(read.result.outcome, 'success');
  assert.deepEqual(JSON.parse(JSON.parse(read.result.summary).text).plan, plan);
});

test('selecting a detailed design restores only that design’s unfinished source and its pinned targets', async () => {
  const s = createMemorySession(), originId = randomUUID(), selected = randomUUID(), draft = randomUUID();
  const design = {materials:'史料卡',layout:'单栏',narrowLayout:'单栏',interaction:'排列'};
  const checks = [{name:'核对', steps:[{action:'click',target:'go'},{action:'text',target:'result',contains:'通过'}]}];
  s.calls.set(selected, {name:'design_course_component',state:'closed',result:{kind:'completed',outcome:'success',data:{
    turnId:randomUUID(),originId,baseId:null,planId:randomUUID(),acceptance:{requiredActions:['click'],checks},
    presentation:{materialId:'cards',entryId:'go',direction:'先读史料'},returnPaths:[],
    view:{stage:'detail',title:'史料时间轴',goal:'排列',design,scenarios:['核对']},
  }}});
  const descriptions = async (stageId, saved = false) => {
    const tools = await createTeacherComponentPluginTools({originInput:{inputId:randomUUID(),context:{componentStageId:selected,
      pluginRefs:[{pluginId:'teacher-component-design',version:'6.3.3'}]}}},new Set(['design_course_component','build_course_component']),{
      readComponentCall:s.read,componentLibrary:{latestStage:async id=>{
        assert.equal(id,originId);
        return {stageId,draft:{id:draft,issue:'反馈'.repeat(120),saved}};
      }},
    });
    for (const tool of tools) modelToolSchema.parse(tool.definition);
    return tools.find(t=>t.definition.name==='build_course_component').definition.description;
  };
  const resumed = await descriptions(selected);
  assert.ok(resumed.includes(draft));
  assert.match(resumed,/#cards.*#go.*result/);
  assert.ok(!(await descriptions(randomUUID())).includes(draft));
  assert.ok(!(await descriptions(selected,true)).includes(draft));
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
