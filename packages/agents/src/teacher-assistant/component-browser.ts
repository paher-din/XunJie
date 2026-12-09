/// <reference lib="dom" />
import { z } from 'zod';
import type { FrameLocator, Locator, Page } from 'playwright-core';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectMaterialText } from './component-contrast.js';
import type { componentPresentationSchema, ComponentReturnPath, CourseBrowserReview } from '@xunjie/contracts/course-component-design';

const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/).describe('成品中唯一可见元素的 HTML id，不带 #');
const operation = z.enum(['drag', 'click', 'press', 'fill']);
const step = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('drag'), target: id, to: id }),
  z.strictObject({ action: z.literal('click'), target: id }),
  z.strictObject({ action: z.literal('press'), target: id, key: z.enum(['Enter','Space','Tab','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End']) }),
  z.strictObject({ action: z.literal('fill'), target: id, value: z.string().max(500) }),
  z.strictObject({ action: z.literal('text'), target: id, contains: z.string().trim().min(1).max(250) }),
  z.strictObject({ action: z.literal('inside'), target: id, to: id }),
  z.strictObject({ action: z.literal('aligned'), target: id, to: id, axis: z.enum(['x','y','either']) }),
  z.strictObject({ action: z.literal('hidden'), target: id }),
  z.strictObject({ action: z.literal('enabled'), target: id, value: z.boolean() }),
  z.strictObject({ action: z.literal('checked'), target: id, value: z.boolean() }),
  z.strictObject({ action: z.literal('value'), target: id, value: z.string().max(500) }),
]);
export const authoredComponentSchema = z.strictObject({
  title: z.string().trim().min(1).max(100), goal: z.string().trim().min(1).max(500),
  markup: z.string().trim().min(1).max(60000).describe('main 内的完整 HTML 片段，含真实课堂材料和可定位的控件。'),
  css: z.string().max(40000).describe('宿主已在 @layer foundation 注入 DESIGN.md 全套主题变量、按钮角色（默认主按钮仅限 1–2 个最终动作；outline 次按钮、ghost 安静按钮、chip 6px 筛选标签、choice 多行选项卡、seg 配 .xj-seg 分段切换，激活加 aria-pressed="true"）及布局/表面原语（.xj-header/.xj-lead/.xj-split/.xj-surface/.xj-inset/.xj-prose/.xj-callout/.xj-badge/.xj-table/.xj-metric/.xj-mono）。自定义 CSS 仅用于响应式微调和学科图形，禁止覆盖正式控件的字族/圆角/颜色/阴影或使用 [11,12,13,15,17,20,22,28,34] 阶梯外字号。'),
  script: z.string().trim().min(1).max(80000).describe('独立浏览器 JS，绑定学生动作、更新状态、反馈与修订。'),
  work: z.strictObject({ shape: z.record(z.string(), z.unknown()), initial: z.unknown() }).optional().describe(
    '可恢复作品的 shape 每层都要写 type。object 用 properties，array 用 maxItems 和 items，string 用 maxLength。例：{"shape":{"type":"object","properties":{"note":{"type":"string","maxLength":500}}},"initial":{"note":""}}。用 window.courseWork.onRestore 和 window.courseWork.save 恢复、保存。'),
  requiredActions: z.array(operation).min(1).max(4).optional().describe('从教师需求提取的操作方式。每种都要实际执行；要求拖放时包含 drag。'),
  checks: z.array(z.strictObject({ name: z.string().trim().min(1).max(100),
    steps: z.array(step).min(1).max(48) })).min(1).max(6).describe('每个情景从新页面开始。可单列初始状态；整组必须验证学生实际操作引起的可见变化。'),
});
export type AuthoredDesign = z.infer<typeof authoredComponentSchema>;
export type ComponentPresentation = z.infer<typeof componentPresentationSchema>;
type Design = AuthoredDesign;
type Step = z.infer<typeof step>;
type Assertion = Exclude<Step, {action:'click' | 'press' | 'fill' | 'drag'}>;
export function isAssertion(s: Step): s is Assertion {
  return s.action !== 'click' && s.action !== 'press' && s.action !== 'fill' && s.action !== 'drag';
}
// A promised round trip needs evidence on the same object both before and after
// two separate inputs. The browser also checks that the original predicate went false.
export function returnObservations(steps: Step[], target: string) {
  const states = new Map<string, {step:Assertion; actions:number}>();
  const observations: {original:Assertion; index:number}[] = [];
  let actions = 0;
  for (const [index, step] of steps.entries()) {
    if (!isAssertion(step)) { actions++; continue; }
    if (step.target !== target) continue;
    const key = JSON.stringify(step);
    for (const [state, before] of states) {
      if (state === key || before.actions >= actions) continue;
      let furtherInput = false;
      for (const next of steps.slice(index + 1)) {
        if (!isAssertion(next)) furtherInput = true;
        else if (furtherInput && JSON.stringify(next) === state) {
          observations.push({original:before.step,index}); break;
        }
      }
    }
    states.set(key,{step, actions});
  }
  return observations;
}
async function observed(frame: FrameLocator, s: Assertion) {
  const element = frame.locator('#' + s.target);
  if (s.action === 'hidden') return !await element.isVisible();
  if (!await element.isVisible()) return false;
  if (s.action === 'enabled') return await element.isEnabled() === s.value;
  if (s.action === 'checked') return await element.isChecked() === s.value;
  if (s.action === 'value') return await element.inputValue() === s.value;
  if (s.action === 'inside') return frame.locator('#' + s.to + ' #' + s.target).isVisible();
  if (s.action === 'aligned') {
    const other = frame.locator('#' + s.to);
    if (!await other.isVisible()) return false;
    const [a,b] = await Promise.all([center(element),center(other)]);
    const dx = Math.abs(a.x-b.x), dy = Math.abs(a.y-b.y);
    return (s.axis === 'x' ? dx : s.axis === 'y' ? dy : Math.min(dx,dy)) <= 1;
  }
  return (await element.innerText()).includes(s.contains);
}

async function center(element: Locator) {
  const rect = await element.boundingBox();
  if (!rect || !rect.width || !rect.height) throw new Error('拖拽对象没有可见的操作区域。');
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

async function hoverInSurface(element: Locator) {
  // Cold Chrome can route the first mouse event to the outer iframe even after
  // its child is loaded. Confirm a physical hover reached the student control
  // before pressing the mouse. Never repeat an already-dispatched student action.
  const until = Date.now() + 1500;
  do {
    await element.hover();
    if (await element.evaluate(el => el.matches(':hover'))) return;
    await delay(30);
  } while (Date.now() < until);
  throw new Error('鼠标未到达学生页面的目标，请核对遮挡和操作区。');
}

async function drag(page: Page, from: Locator, to: Locator) {
  await hoverInSurface(from);
  const start = await center(from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  let addedRoom = false;
  try {
    // A short move starts the native drag before a distant target is on screen. Chrome
    // then stops delivering the drag near the bottom of the viewport, and the page often
    // cannot scroll that target any higher. Temporary room below it lets the gesture
    // bring the target up to where the pointer still moves. The room is gone before the
    // result is read.
    const anchor = { x:start.x + 6, y:start.y + 3 };
    await page.mouse.move(anchor.x, anchor.y, { steps:4 });
    const viewport = page.viewportSize() ?? { width:1280, height:720 };
    const initial = await to.boundingBox();
    const initialCenter = initial ? initial.y + initial.height / 2 : 0;
    const reachable = !!initial && initialCenter > viewport.height * 0.2 && initialCenter < viewport.height * 0.72;
    if (!reachable) {
      await to.evaluate(el => {
        const room = el.ownerDocument.createElement('div');
        room.setAttribute('data-xj-drag-room', '');
        room.style.height = '70vh';
        el.ownerDocument.body.append(room);
      });
      addedRoom = true;
      for (let step = 0; step < 40; step++) {
        const box = await to.boundingBox();
        if (!box) break;
        const centerY = box.y + box.height / 2;
        if (centerY > viewport.height * 0.28 && centerY < viewport.height * 0.62) break;
        const delta = centerY - viewport.height * 0.45;
        await to.evaluate((_, distance: number) => scrollBy(0, distance), Math.sign(delta) * Math.min(Math.abs(delta), 140));
        await page.mouse.move(anchor.x + (step % 2), anchor.y);
        await delay(16);
      }
    }
    const end = await center(to);
    await page.mouse.move(end.x, end.y, { steps:14 });
    const settled = await center(to);
    await page.mouse.move(settled.x + 1, settled.y);
  } finally {
    await page.mouse.up();
    if (addedRoom) await to.evaluate(() => document.querySelector('[data-xj-drag-room]')?.remove()).catch(() => {});
  }
}

async function mount(page: Page, document: string) {
  // Use the same opaque embedding boundary as the actual product preview. No credentials,
  // filesystem paths, or host API are present in this fresh, offline browser context.
  await page.goto('data:text/html,<meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0}iframe{border:0;width:100vw;height:100vh;display:block}</style><iframe id="preview" sandbox="allow-scripts"></iframe>');
  await page.locator('#preview').evaluate((f, source) => { (f as HTMLIFrameElement).srcdoc = source; }, document);
  const frame = page.frameLocator('#preview').frameLocator('[data-course-surface]');
  // An iframe can briefly expose an empty about:blank body. Start the exercise
  // after the authored document has parsed its controls and attached its handlers.
  await frame.locator('body > main').evaluate(async main => {
    const doc = main.ownerDocument;
    if (doc.readyState !== 'complete') await new Promise<void>(resolve => doc.defaultView!.addEventListener('load', () => resolve(), {once:true}));
  });
  return frame;
}

async function inspectPresentation(page: Page, document: string, visual: ComponentPresentation, width: number) {
  const frame = await mount(page, document);
  for (const id of [visual.materialId, visual.entryId]) {
    const element = frame.locator('#' + id);
    if (await element.count() !== 1 || !await element.isVisible()) throw new Error('开场必须有唯一、可见的 #' + id);
    const fits = await element.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.right <= el.ownerDocument.documentElement.clientWidth + 1;
    });
    if (!fits) throw new Error('#' + id + ' 横向超出学习区或没有可见尺寸。');
  }
  const entry = frame.locator('#' + visual.entryId);
  if (!await entry.isEnabled()) throw new Error('起步控件 #' + visual.entryId + ' 进入活动时不可用。');
  // Use Chrome's accessible name and role computation, including labels and aria-labelledby.
  const roles = ['button','link','textbox','searchbox','radio','checkbox','combobox','slider','spinbutton',
    'switch','tab','option','listbox','treeitem','menuitem','menuitemcheckbox','menuitemradio','gridcell','application'] as const;
  let named = false;
  for (const role of roles) {
    named = await frame.getByRole(role, {name:/\S/}).evaluateAll((els, id) => els.some(el => el.id === id), visual.entryId);
    if (named) break;
  }
  if (!named)
    throw new Error('起步控件 #' + visual.entryId + ' 需要有可访问名称和操作角色。');
  const tabStops = await frame.locator('body *').evaluateAll(els => els.filter(el => (el as HTMLElement).tabIndex >= 0).length);
  const focused = () => entry.evaluate(el => el === el.ownerDocument.activeElement);
  for (let i = 0; i < Math.min(tabStops + 5, 256) && !await focused(); i++) await page.keyboard.press('Tab');
  if (!await focused()) throw new Error('从页面按 Tab 无法到达起步控件 #' + visual.entryId + '。');
  await entry.scrollIntoViewIfNeeded();
  const box = await entry.evaluate(el => {
    const labels = el instanceof HTMLInputElement && ['radio','checkbox'].includes(el.type) ? Array.from(el.labels ?? []) : [];
    const boxes = [el, ...labels].map(target => {
      const rect = target.getBoundingClientRect();
      const hit = el.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return { width:rect.width, height:rect.height, hit:target.contains(hit) };
    });
    return boxes.find(b => b.hit && b.width >= 32 && b.height >= 32) ?? boxes[0]!;
  });
  if (!box.hit || box.width < 32 || box.height < 32) throw new Error('#' + visual.entryId + ' 中心需能命中控件，起步操作区应至少 32 × 32 CSS px，当前 ' + Math.round(box.width) + ' × ' + Math.round(box.height) + '。');
  const {count, minRatio, problems} = await frame.locator('#' + visual.materialId).evaluate(inspectMaterialText);
  if (problems.length) throw new Error('材料文字对比度：' + problems.join('；'));
  return { width, entryWidth: Math.floor(box.width), entryHeight: Math.floor(box.height), contrastSamples:count, minContrast:minRatio };
}

async function exercise(page: Page, document: string, scenario: Design['checks'][number], returnPaths:ComponentReturnPath[]) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('dialog', dialog => { errors.push('页面弹出了对话框'); void dialog.dismiss().catch(() => {}); });
  const frame = await mount(page, document), body = frame.locator('body');
  const assertions = scenario.steps.filter(isAssertion);
  const actions = scenario.steps.length - assertions.length;
  if (!isAssertion(scenario.steps[scenario.steps.length - 1]!))
    throw new Error('用可见结果断言收尾。');
  const baseline = new Map<Assertion, boolean>();
  for (const assertion of assertions) baseline.set(assertion, await observed(frame, assertion));
  let acted = false, changed = false, lastDrag = -1;
  const verifiedSteps: number[] = [];
  const dragEvidence = new Set<Assertion>();
  const returns = returnPaths.map(path => ({path, checks:returnObservations(scenario.steps,path.target), departed:false}));
  async function checkPage() {
    if (errors.length) throw new Error('页面运行错误：' + errors[0]?.slice(0,240));
    const overflow = await body.evaluate(b => b.ownerDocument.documentElement.scrollWidth - b.ownerDocument.documentElement.clientWidth);
    if (overflow > 1) throw new Error('页面横向溢出 ' + overflow + ' px。');
  }
  await checkPage();
  for (const [index, s] of scenario.steps.entries()) {
    try {
      const element = frame.locator('#' + s.target);
      if (isAssertion(s)) {
        const until = Date.now() + 1200;
        let matches = await observed(frame, s);
        while (!matches && Date.now() < until) {
          await delay(50);
          matches = await observed(frame, s);
        }
        if (!matches) {
          const actual = !await element.isVisible() ? '未显示' : s.action === 'value' ? (await element.inputValue()).slice(0,120) :
            s.action === 'checked' ? String(await element.isChecked()) : (await element.innerText()).slice(0,120);
          const expected = s.action === 'text' ? '应含「' + s.contains + '」' :
            s.action === 'inside' ? '应位于 #' + s.to : s.action === 'enabled' ? (s.value ? '应可用' : '应禁用') :
            s.action === 'checked' || s.action === 'value' ? '应为「' + s.value + '」' : s.action;
          throw new Error(expected + '，当前为「' + actual + '」');
        }
        if (acted && !baseline.get(s)) changed = true;
        for (const item of returns) {
          for (const check of item.checks) {
            if (!item.departed && check.index === index && !await observed(frame,check.original)) item.departed = true;
          }
        }
        if (dragEvidence.has(s)) {
          verifiedSteps.push(lastDrag);
          changed = true;
          dragEvidence.clear();
        }
      } else {
        dragEvidence.clear();
        if (s.action === 'drag') {
          lastDrag = index;
          // Only observations between release and the next input can credit this gesture.
          for (const next of scenario.steps.slice(index + 1)) {
            if (!isAssertion(next)) break;
            if (!await observed(frame, next)) dragEvidence.add(next);
          }
          await drag(page, element, frame.locator('#' + s.to));
        } else if (s.action === 'click') {
          await hoverInSurface(element);
          await element.click();
        }
        else if (s.action === 'fill') await element.fill(s.value);
        else await element.press(s.key);
        acted = true;
      }
      await checkPage();
    } catch (error) {
      const ids = await frame.locator('[id]').evaluateAll(nodes => nodes.map(node => node.id)).catch(():string[] => []);
      const missing = ('to' in s ? [s.target,s.to] : [s.target]).find(id => !ids.includes(id));
      const near = missing ? ids.filter(id => id.endsWith('-' + missing) || missing.endsWith('-' + id)).slice(0,4) : [];
      const message = missing ? '当前未找到 #' + missing + (near.length ? '，页面有 #' + near.join('、#') : '') :
        (error instanceof Error ? error.message.split('Call log:')[0]!.trim().slice(0,250) : '操作失败');
      throw new Error('第 ' + (index + 1) + ' 步 ' + s.action + ' #' + s.target + '：' + message);
    }
  }
  if (actions && !changed) throw new Error('所有验收结果在首次操作前就已成立。请验证学生操作产生的可见变化。');
  for (const item of returns) if (!item.departed) throw new Error('尚未观察到「' + item.path.promise + '」在恢复前确实离开了原态。');
  return { name: scenario.name, actions, drags: scenario.steps.filter(s => s.action === 'drag').length, verifiedSteps, assertions: assertions.length };
}

export async function verifyAuthoredComponent(document: string, design: Design, signal: AbortSignal, requireDragEvidence: boolean,
  visual?: ComponentPresentation, returnPaths:ComponentReturnPath[] = []): Promise<CourseBrowserReview> {
  const steps = design.checks.flatMap(scenario => scenario.steps);
  for (const required of design.requiredActions ?? []) {
    if (!steps.some(step => step.action === required)) throw new Error('教师要求的 ' + required + ' 操作没有出现在浏览器验收步骤中。');
  }
  if (!design.checks.some(scenario => scenario.steps.some(s => !isAssertion(s))))
    throw new Error('请增加学生实际操作及其可见结果，当前只有静态断言。');
  const { chromium } = await import('playwright-core');
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
  lifetime.throwIfAborted();
  const browser = await chromium.launch({ channel:'chrome', headless:true, chromiumSandbox:true, timeout:12000 });
  const stop = () => { void browser.close().catch(() => {}); };
  lifetime.addEventListener('abort', stop, { once:true });
  const widths = [760, 320];
  const presentation: NonNullable<CourseBrowserReview['presentation']> = [];
  const cases: Awaited<ReturnType<typeof exercise>>[] = [];
  try {
    lifetime.throwIfAborted();
    const context = await browser.newContext({ offline:true, serviceWorkers:'block', acceptDownloads:false });
    context.setDefaultTimeout(2200);
    await context.route('**/*', route => route.abort());
    for (const width of widths) {
      const issues: string[] = [];
      if (visual) {
        const page = await context.newPage();
        try {
          await page.setViewportSize({width, height:720});
          presentation.push(await inspectPresentation(page, document, visual, width));
        } catch (error) { issues.push('开场审查：' + (error instanceof Error ? error.message : '未完成')); }
        finally { await page.close().catch(() => {}); }
      }
      for (const [index, scenario] of design.checks.entries()) {
        lifetime.throwIfAborted();
        const page = await context.newPage();
        try {
          await page.setViewportSize({ width, height:720 });
          const result = await exercise(page, document, scenario, returnPaths.filter(path => path.scenario === scenario.name));
          if (width === widths[0]) cases.push(result);
          else cases[index]!.verifiedSteps = cases[index]!.verifiedSteps.filter(step => result.verifiedSteps.includes(step));
        } catch (error) {
          const failure = '「' + scenario.name + '」' + (error instanceof Error ? error.message : '无法完成浏览器验收');
          if (!visual) throw new Error(width + ' px' + failure);
          issues.push(failure);
        } finally { await page.close().catch(() => {}); }
      }
      if (issues.length) throw new Error(width + ' px\n' + issues.join('\n'));
      if (requireDragEvidence && steps.some(step => step.action === 'drag') && !cases.some(item => item.verifiedSteps.length))
        throw new Error(width + ' px 未验证拖拽结果。至少在一次有效拖拽后、下一次操作前核对刚改变的落点或可见结果。');
    }
    return { goal:design.goal, widths, ...(visual ? { presentation } : {}), ...(returnPaths.length ? {returnPaths:returnPaths.map(p=>p.promise)} : {}),
      cases:cases.map(({ verifiedSteps, ...item }) => ({ ...item, verifiedDrags:verifiedSteps.length })) };
  } finally {
    lifetime.removeEventListener('abort', stop);
    await browser.close();
  }
}
