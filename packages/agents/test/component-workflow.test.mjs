import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createComponentWorkflow } from '../dist/teacher-assistant/component-workflow.js';
import { toolValidators } from '../../model-gateway/dist/chat-native.js';

const plan = { title: '史料辨析', goal: '判断一则材料可以支持什么结论', activity: '选择结论并检查',
  feedback: '提交后提示可重读的句子', evidence: '修改后可再次检查' };
const design = { materials: '教师编写的一则示意材料', layout: '引文和结论并排', narrowLayout: '先引文后选项', interaction: '提交前保留选择，答错可改' };
const checks = [{ name: '选择后只显示选择结果', steps: [{ action: 'click', target: 'choose' }, { action: 'text', target: 'selection', contains: '已选' }] }];

function session() {
  const calls = new Map(), questions = [];
  const read = async id => calls.get(id) ?? null;
  async function step({ turnId = randomUUID(), stageId, revisionId, inputId, answer, audit = false, reviewReturns = false, contractAudit = false } = {}) {
    const tools = await createComponentWorkflow(read, revisionId, stageId, inputId, audit, reviewReturns, {
      contractAudit,
      latestPart: async (turn, designId) => [...calls].reverse().find(([, c]) =>
        c.turnId === turn && c.input.designId === designId && c.result.data?.partDraft)?.[0],
    });
    const validators = toolValidators(tools.map(tool => tool.definition));
    return async (name, input) => {
      const id = randomUUID(), tool = tools.find(tool => tool.definition.name === name);
      assert.ok(validators.get(name)(input));
      const result = await tool.execute({ toolCallId: id, input }, { turnId, signal: new AbortController().signal,
        assertActive: async () => {}, ask: async ({ presentation }) => {
          questions.push(presentation); return { questionId: randomUUID(), ...answer };
        } });
      calls.set(id, { name, state: 'closed', input, result, turnId });
      return { id, result };
    };
  }
  return { step, read, questions };
}
const planner = 'design_course_component', builder = 'build_course_component';
const detail = { mode: 'detail', design, requiredActions: ['click'], checks };
const assembleBody = { mode: 'assemble', checks, requiredActions: ['click'] };

test('real answers drive discovery and only the displayed plan can be confirmed', async () => {
  const s = session();
  for (const answer of [{ kind: 'answered', answer: { kind: 'text', text: '希望第二次尝试才显示提示' } },
    { kind: 'skipped' }, { kind: 'closed' }, { kind: 'expired' }]) {
    const run = await s.step({ answer });
    const { result } = await run(planner, { mode: 'ask', question: '在什么时候给提示？', options: ['提交后', '第二次尝试后'] });
    assert.equal(result.data.state, answer.kind);
    const confirmation = await run(planner, { mode: 'confirm', plan });
    assert.equal(confirmation.result.data.view, undefined);
    assert.equal((await run(planner, { ...detail, planId: confirmation.id })).result.outcome, 'error');
  }
  assert.match(s.questions.at(-1).question, /修改后可再次检查/);
  assert.ok(s.questions[0].allowText);
});

test('new work requires a plan, the selected plan resumes across turns, and its detailed checks are pinned', async () => {
  const s = session(), first = await s.step({ answer: { kind: 'answered', answer: { kind: 'choice', optionId: 'confirm' } } });
  assert.equal((await first(planner, detail)).result.outcome, 'error');
  const confirmed = await first(planner, { mode: 'confirm', plan });
  assert.deepEqual(confirmed.result.data.view.plan, plan);
  const next = await s.step();
  assert.equal((await next(planner, { ...detail, planId: confirmed.id })).result.outcome, 'error');
  const resumed = await s.step({ stageId: confirmed.id });
  assert.deepEqual(JSON.parse(JSON.parse((await resumed(planner, { mode: 'read', field: 'view' })).result.summary).text).plan, plan);
  assert.equal((await resumed(planner, { ...detail, requiredActions: ['drag'] })).result.outcome, 'error');
  const spec = await resumed(planner, detail);
  assert.deepEqual(spec.result.data.acceptance.checks, checks);
  assert.equal(spec.result.data.planId, confirmed.id);
  const code = { markup: '<p>正文</p>', css: '', script: 'void 0' };
  assert.equal((await resumed(builder, { ...code, designId: confirmed.id })).result.outcome, 'error');
  assert.equal((await next(builder, { ...code, designId: spec.id })).result.outcome, 'error');
  assert.equal((await (await session().step({ stageId: confirmed.id }))(planner, detail)).result.outcome, 'error');
  assert.equal(s.questions.length, 1);
});

test('a large design resumes with one pending source section, without restarting a partial draft', async () => {
  const s = session(), turnId = randomUUID();
  const step = await s.step({ turnId, answer: { kind: 'answered', answer: { kind: 'choice', optionId: 'confirm' } } });
  const planId = (await step(planner, { mode: 'confirm', plan })).id;
  const small = await step(planner, { ...detail, planId });
  assert.equal(small.result.outcome, 'success');
  const extra = Array.from({ length: 10 }, (_, i) => ({ action:'text', target:'observation-line-' + i, contains:'已选' }));
  const big = await step(planner, { ...detail, planId, checks:[{ name:checks[0].name, steps:[...checks[0].steps, ...extra] }] });
  assert.equal(big.result.outcome, 'success', big.result.summary);
  const resumed = randomUUID(), designId = big.id;
  const readNext = async (id, turn = resumed) => {
    const run = await s.step({ turnId:turn, stageId:id, contractAudit:true });
    const { result } = await run(planner, { mode:'read', field:'targets' });
    return JSON.parse(JSON.parse(result.summary).text).nextBuild;
  };
  assert.equal(await readNext(small.id), undefined);
  let draftId;
  for (const section of ['markup', 'css', 'script']) {
    const next = await readNext(designId);
    assert.deepEqual(next, { mode:'part', designId, section, ...(draftId ? { draftId } : {}) });
    const run = await s.step({ turnId:resumed, stageId:designId });
    const saved = await run(builder, { ...next, text:'section ' + section });
    assert.equal(saved.result.outcome, 'success');
    draftId = saved.id;
  }
  assert.deepEqual(await readNext(designId), { mode:'assemble', designId, draftId });
  assert.deepEqual(await readNext(designId, randomUUID()), { mode:'part', designId, section:'markup' });
});

test('a large page is written in parts and only assembled once every section is present', async () => {
  const s = session(), step = await s.step({ answer: { kind: 'answered', answer: { kind: 'choice', optionId: 'confirm' } } });
  const confirmed = await step(planner, { mode: 'confirm', plan });
  const next = await s.step({ stageId: confirmed.id });
  const spec = await next(planner, detail);
  assert.equal(spec.result.outcome, 'success');
  // Omitting draftId still appends to the draft this turn started.
  const markup = await next(builder, { mode: 'part', designId: spec.id, section: 'markup', text: '<p>正文</p>' });
  assert.equal(markup.result.outcome, 'success');
  assert.deepEqual(markup.result.data.missing, ['css', 'script']);
  const cssEmpty = await next(builder, { mode: 'part', designId: spec.id, section: 'css', text: '' });
  assert.notEqual(cssEmpty.result.outcome, 'success');
  const css = await next(builder, { mode: 'part', designId: spec.id, section: 'css', text: 'p{color:red}' });
  assert.deepEqual(css.result.data.missing, ['script']);
  // Assembling before the script exists must fail and name only what is still missing.
  const early = await next(builder, { ...assembleBody, designId: spec.id });
  assert.equal(early.result.outcome, 'error');
  assert.match(early.result.summary, /还缺 script/);
  const script = await next(builder, { mode: 'part', designId: spec.id, section: 'script', text: 'void 0' });
  assert.deepEqual(script.result.data.missing, []);
  assert.equal(script.result.data.parts.length, 3);
  // A part that belongs to another design is rejected before it can join the draft chain.
  const stray = await next(builder, { mode: 'part', designId: randomUUID(), draftId: script.result.data.draftId, section: 'script', text: 'void 0' });
  assert.equal(stray.result.outcome, 'error');
});

test('separate model steps append to the same design but never mix different designs or turns', async () => {
  const s = session(), turnId = randomUUID();
  const confirm = await s.step({ turnId, answer: { kind: 'answered', answer: { kind: 'choice', optionId: 'confirm' } } });
  const planId = (await confirm(planner, { mode: 'confirm', plan })).id;
  const next = async (name, input) => (await s.step({ turnId, stageId: planId }))(name, input);
  const designId = (await next(planner, detail)).id;
  const other = (await next(planner, detail)).id;
  const first = await next(builder, { designId, mode: 'part', section: 'markup', text: '<p>材料</p>' });
  const mismatch = await next(builder, { designId: other, mode: 'part', draftId: first.id, section: 'css', text: 'p{}' });
  assert.equal(mismatch.result.outcome, 'error');
  const css = await next(builder, { designId, mode: 'part', section: 'css', text: 'p{}' });
  assert.deepEqual(css.result.data.missing, ['script']);
  const otherTurn = await s.step({ stageId: designId });
  assert.match((await otherTurn(builder, { designId, mode: 'assemble' })).result.summary, /还没有提交/);
  assert.match((await next(builder, { designId, mode: 'assemble' })).result.summary, /还缺 script/);
  const script = await next(builder, { designId, mode: 'part', section: 'script', text: 'void 0' });
  assert.deepEqual(script.result.data.missing, []);
  assert.equal(script.result.data.parts.length, 3);
});

test('the confirmed plan keeps the teacher constraints on the card and in the detailed design', async () => {
  const s = session(), step = await s.step({ answer: { kind: 'answered', answer: { kind: 'choice', optionId: 'confirm' } } });
  const constraints = ['错误清单支持导出 CSV 与 JSON，刷新后仍在', '200 个结点、600 条边时单步推进 < 100ms'];
  const confirmed = await step(planner, { mode: 'confirm', plan: { ...plan, constraints } });
  assert.deepEqual(confirmed.result.data.view.plan.constraints, constraints);
  assert.match(s.questions.at(-1).question, /必须保留（2 条/);
  assert.match(s.questions.at(-1).question, /导出 CSV/);
  const next = await s.step({ stageId: confirmed.id });
  const spec = await next(planner, detail);
  assert.equal(spec.result.outcome, 'success');
  assert.deepEqual(spec.result.data.constraints, constraints);
});

test('continuing the original teacher input preserves a design but steering onto another request does not', async () => {
  const s = session(), inputId = randomUUID(), turnId = randomUUID();
  const original = await s.step({ turnId, inputId, answer: { kind: 'answered', answer: { kind: 'choice', optionId: 'confirm' } } });
  const approval = await original(planner, { mode: 'confirm', plan });
  const continued = await s.step({ inputId });
  const sheet = await continued(planner, { ...detail, planId: approval.id });
  assert.equal(sheet.result.outcome, 'success');
  const steered = await s.step({ turnId, inputId: randomUUID() });
  assert.equal((await steered(planner, { ...detail, planId: approval.id })).result.outcome, 'error');
  const archive = await s.step({ stageId: sheet.id });
  assert.deepEqual(JSON.parse(JSON.parse((await archive(planner, { mode:'read', field:'checks' })).result.summary).text), checks);
});

test('a teacher can finish at the plan and explicitly resume it later', async () => {
  const s = session(), run = await s.step({ answer: { kind: 'answered', answer: { kind: 'choice', optionId: 'save' } } });
  const planOnly = await run(planner, { mode:'confirm', plan });
  assert.equal(planOnly.result.data.pauseAfterPlan, true);
  assert.equal((await run(planner, { ...detail, planId: planOnly.id })).result.outcome, 'error');
  assert.equal((await (await s.step({ stageId: planOnly.id }))(planner, detail)).result.outcome, 'success');
});

test('preflight reports contradictions and missing functional evidence before accepting code', async () => {
  const s = session(), first = await s.step({answer:{kind:'answered',answer:{kind:'choice',optionId:'save'}}});
  const approval = await first(planner,{mode:'confirm',plan});
  const run = await s.step({stageId:approval.id, audit:true});
  assert.match((await run(planner, detail)).result.summary,/coverage/);
  const name = checks[0].name;
  const audit = {coverage:{activity:name,feedback:name,evidence:name},presentation:{direction:'引文旁边直接选结论',materialId:'quote',entryId:'choose'}};
  const invalid = await run(planner,{...detail,...audit,coverage:{...audit.coverage,evidence:'未定义'},
    checks:[{name,steps:[{action:'enabled',target:'choose',value:false},...checks[0].steps]}]});
  assert.match(invalid.result.summary,/未定义/); assert.match(invalid.result.summary,/第 2 步 click #choose/);
  assert.equal(invalid.result.data?.view,undefined);
  const saved = await run(planner,{...detail,...audit});
  assert.equal(saved.result.outcome,'success');
  assert.deepEqual(saved.result.data.view.coverage,audit.coverage);
  const update = await s.step({stageId:saved.id,audit:true});
  const extra = {name:'键盘也能选择',steps:[{action:'press',target:'choose',key:'Enter'},checks[0].steps[1]]};
  const edited = await update(planner,{mode:'detail',design,checks:[extra]});
  assert.deepEqual(edited.result.data.view.scenarios,[name,extra.name]);
  const invalidRetirement = await update(planner,{mode:'detail',design,requiredActions:['press'],checks:[extra],retireScenarios:[{name,reason:'合入键盘路径'}]});
  assert.match(invalidRetirement.result.summary,/coverage.activity/);
  const renamed = await update(planner,{mode:'detail',design,checks:[{name,steps:[{action:'click',target:'old-choose'},checks[0].steps[1]]}]});
  assert.match(renamed.result.summary,/#choose.*#old-choose/);
  const strict = await s.step({stageId:approval.id,audit:true,reviewReturns:true});
  assert.match((await strict(planner,{...detail,...audit})).result.summary,/returnPaths/);
  const returnPaths = [{promise:'收起对照',scenario:name,target:'selection'}];
  assert.match((await strict(planner,{...detail,...audit,returnPaths})).result.summary,/恢复同一原态/);
  const hidden = {action:'hidden',target:'selection'};
  const toggle = await strict(planner,{...detail,...audit,returnPaths,checks:[{name,steps:[hidden,...checks[0].steps,checks[0].steps[0],hidden]}]});
  assert.deepEqual(toggle.result.data.returnPaths,returnPaths);
});
