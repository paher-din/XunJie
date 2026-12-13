/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { z } from 'zod';
import { setTimeout as delay } from 'node:timers/promises';
import type { Frame, FrameLocator, Locator, Page } from 'playwright-core';
import type { ComponentReturnPath } from '@xunjie/contracts/course-component-design';

const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/).describe('成品中唯一可见元素的 HTML id，不带 #');
export const componentOperation = z.enum(['drag', 'click', 'press', 'fill']);
const step = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('drag'), target: id, to: id }),
  z.strictObject({ action: z.literal('click'), target: id }),
  z.strictObject({ action: z.literal('press'), target: id, key: z.enum(['Enter','Space','Tab','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End']) }),
  z.strictObject({ action: z.literal('fill'), target: id, value: z.string().max(500) }),
  z.strictObject({ action: z.literal('text'), target: id, contains: z.string().trim().min(1).max(250) }),
  z.strictObject({ action: z.literal('drawn'), target: id }).describe('目标 SVG 数据线或几何图元实际可见且具有非零长度；target 直接指向图元'),
  z.strictObject({ action: z.literal('inside'), target: id.describe('子元素 ID'), to: id.describe('容器 ID') }),
  z.strictObject({ action: z.literal('aligned'), target: id, to: id, axis: z.enum(['x','y','either']) }),
  z.strictObject({ action: z.literal('hidden'), target: id }),
  z.strictObject({ action: z.literal('enabled'), target: id, value: z.boolean() }),
  z.strictObject({ action: z.literal('checked'), target: id, value: z.boolean() }),
  z.strictObject({ action: z.literal('value'), target: id, value: z.string().max(500) }),
]);

export const componentScenario = z.strictObject({
  name: z.string().trim().min(1).max(100),
  steps: z.array(step).min(1).max(48),
});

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
// innerText is an HTMLElement API. SVG graphs use <text> / <tspan> for
// distances and labels. Read the rendered node after the same visibility check.
function labelText(element: Locator) {
  return element.evaluate(el => el instanceof HTMLElement ? el.innerText : el.textContent ?? '');
}
async function observed(frame: Frame | FrameLocator, s: Assertion) {
  const element = frame.locator('#' + s.target);
  if (s.action === 'hidden') return !await element.isVisible();
  if (s.action === 'drawn') {
    if (await element.count() !== 1) return false;
    return element.evaluate(el => {
      if (!(el instanceof SVGGeometryElement) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      const viewport = el.getBoundingClientRect();
      if (!viewport.width && !viewport.height) return false;
      const style = getComputedStyle(el);
      const box = el.getBBox();
      return el.getTotalLength() > 0 && ((style.stroke !== 'none' && Number(style.strokeOpacity) > 0 && parseFloat(style.strokeWidth) > 0) ||
        (style.fill !== 'none' && Number(style.fillOpacity) > 0 && box.width > 0 && box.height > 0));
    });
  }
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
  // innerText inserts line breaks around block/grid children. Treat a run of
  // whitespace as a separator without joining adjacent words or numbers.
  return (await labelText(element)).replace(/\s+/gu, ' ').includes(s.contains.replace(/\s+/gu, ' '));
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
    try { await element.hover(); }
    catch (error) {
      // Diagnose the hit after Chrome has scrolled. Never force a drag through an overlay.
      const blocker = await element.evaluate(el => {
        const r = el.getBoundingClientRect();
        const hit = el.ownerDocument.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        if (!hit || !r.width || !r.height || el.contains(hit)) return null;
        return hit.localName + (hit.id ? '#' + hit.id : '');
      }, undefined, { timeout: 300 }).catch(() => null);
      if (blocker) throw new Error('鼠标未命中目标中心，实际命中 ' + blocker + '，请检查遮挡、pointer-events 或 SVG 命中区。');
      throw error;
    }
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
    // Native drop zones need a second dragover. A one-pixel nudge here can
    // select the neighbouring tick on a scaled SVG or canvas.
    await page.mouse.move(settled.x, settled.y);
  } finally {
    await page.mouse.up();
    if (addedRoom) await to.evaluate(() => document.querySelector('[data-xj-drag-room]')?.remove()).catch(() => {});
  }
}

// This function runs inside the isolated component frame. Text can spill vertically
// from a fixed-height control even when the page itself has no horizontal overflow.
export function inspectControlText(root: HTMLElement) {
  const doc = root.ownerDocument;
  const overflow = doc.documentElement.scrollWidth - doc.documentElement.clientWidth;
  if (overflow > 1) return '页面横向溢出 ' + overflow + 'px';
  // Absolutely positioned scale labels can shrink at the right edge, splitting
  // a single number across lines without increasing the page's scrollWidth.
  const digits = doc.createRange();
  const labels = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = labels.nextNode(); node; node = labels.nextNode()) {
    const label = node.textContent?.trim();
    const el = node.parentElement;
    if (!el || !label || !/^[+−-]?\d{2,8}(?:\.\d+)?%?$/.test(label) || el.childNodes.length !== 1 ||
        !(el instanceof HTMLElement) || !el.checkVisibility({ opacityProperty:true, visibilityProperty:true })) continue;
    const style = getComputedStyle(el);
    if (style.position !== 'absolute' || style.writingMode !== 'horizontal-tb') continue;
    digits.selectNodeContents(node);
    const lines = Array.from(digits.getClientRects()).filter(rect => rect.width && rect.height);
    if (lines.some(line => Math.abs(line.top - lines[0]!.top) > 2)) {
      const id = el.closest('[id]')?.id;
      return (id ? '#' + id + ' ' : '') + '数字标签「' + label + '」被拆成多行。请保持数字不换行，并将边缘刻度向内对齐。';
    }
  }
  for (const button of root.querySelectorAll<HTMLElement>('button,[role="button"],[data-xunjie-button]')) {
    if (!button.checkVisibility({ opacityProperty:true, visibilityProperty:true })) continue;
    const box = button.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) continue;
    const control = getComputedStyle(button);
    const walker = doc.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const label = node.textContent?.trim();
      const parent = node.parentElement;
      if (!label || !parent || parent.closest('svg,canvas,script,style,template,[hidden]')) continue;
      if (!parent.checkVisibility({ opacityProperty:true, visibilityProperty:true })) continue;
      const style = getComputedStyle(parent);
      if (style.clipPath === 'inset(50%)' || style.clip !== 'auto' && parent.offsetWidth <= 1) continue;
      // Map pins and diagram nodes often put a separate caption outside the hit target.
      // An out-of-flow caption is valid only if the control does not clip it.
      if (parent !== button && (style.position === 'absolute' || style.position === 'fixed')
        && control.overflowX === 'visible' && control.overflowY === 'visible') continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (!rect.width || !rect.height) continue;
        if (rect.top < box.top - 2 || rect.bottom > box.bottom + 2 ||
            rect.left < box.left - 2 || rect.right > box.right + 2) {
          return (button.id ? '#' + button.id : button.localName) + ' 的文字「' + label.slice(0,32)
            + '」超出控件边界，可能被遮挡。多行选项请使用 choice，允许换行并按内容撑开高度。';
        }
      }
    }
  }
  return '';
}

export async function exercise(page: Page, mount: () => Promise<Frame | FrameLocator>, scenario: z.infer<typeof componentScenario>, returnPaths:ComponentReturnPath[],
  afterStep?: (step: number, body: Locator) => Promise<void>) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('dialog', dialog => { errors.push('页面弹出了对话框'); void dialog.dismiss().catch(() => {}); });
  const frame = await mount(), body = frame.locator('body');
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
    const issue = await body.evaluate(inspectControlText);
    if (issue) throw new Error(issue);
  }
  await checkPage();
  await afterStep?.(0, body);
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
          if (s.action === 'inside' && await frame.locator('#' + s.target + ' #' + s.to).isVisible())
            throw new Error('实际是 #' + s.to + ' 位于 #' + s.target + ' 内。inside 的 target 填子元素，to 填容器。请核对验收与页面。');
          const actual = !await element.isVisible() ? '未显示' : s.action === 'value' ? (await element.inputValue()).slice(0,120) :
            s.action === 'checked' ? String(await element.isChecked()) : (await labelText(element)).slice(0,120);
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
      await afterStep?.(index + 1, body);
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
