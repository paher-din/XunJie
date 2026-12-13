/// <reference lib="dom" />
import { z } from 'zod';
import type { Page } from 'playwright-core';
import { componentOperation, componentScenario, exercise, isAssertion, createPreviewStyleCheck } from '@xunjie/learning-space/component-presentation';
export { isAssertion, returnObservations } from '@xunjie/learning-space/component-presentation';
import { inspectMaterialText } from './component-contrast.js';
import type { componentPresentationSchema, ComponentReturnPath, CourseBrowserReview } from '@xunjie/contracts/course-component-design';

export const authoredComponentSchema = z.strictObject({
  title: z.string().trim().min(1).max(100), goal: z.string().trim().min(1).max(500),
  markup: z.string().trim().min(1).max(60000).describe('main 内的完整 HTML 片段，含真实课堂材料和可定位的控件。'),
  css: z.string().max(40000).describe('宿主已在 @layer foundation 注入循阶主题变量、按钮角色（默认主按钮仅限 1–2 个最终动作；outline 次按钮、ghost 安静按钮、chip 6px 筛选标签、choice 多行选项卡、seg 配 .xj-seg 分段切换，激活加 aria-pressed="true"，组内按钮建议直接写 class="seg"）及布局/表面原语（.xj-header/.xj-lead/.xj-split/.xj-surface/.xj-inset/.xj-prose/.xj-callout/.xj-badge/.xj-table/.xj-metric/.xj-mono）。自定义 CSS 仅用于响应式微调和学科图形，禁止覆盖正式控件的字族/圆角/颜色/阴影或使用 [11,12,13,15,17,20,22,28,34] 阶梯外字号。自绘控件（自定义分段、滑块、画布按钮）加 data-skin="custom"，只校验可达性与语义，不再与主按钮比对外观。'),
  script: z.string().trim().min(1).max(80000).describe('独立浏览器 JS，绑定学生动作、更新状态、反馈与修订。'),
  work: z.strictObject({ shape: z.record(z.string(), z.unknown()), initial: z.unknown() }).optional().describe(
    '可恢复作品的 shape 每层都要写 type。object 用 properties，array 用 maxItems 和 items，string 用 maxLength。例：{"shape":{"type":"object","properties":{"note":{"type":"string","maxLength":500}}},"initial":{"note":""}}。用 window.courseWork.onRestore 和 window.courseWork.save 恢复、保存。'),
  requiredActions: z.array(componentOperation).min(1).max(4).optional().describe('从教师需求提取的操作方式。每种都要实际执行；要求拖放时包含 drag。'),
  checks: z.array(componentScenario).min(1).max(6).describe('每个情景从新页面开始。可单列初始状态；整组必须验证学生实际操作引起的可见变化。'),
});
export type AuthoredDesign = z.infer<typeof authoredComponentSchema>;
export type ComponentPresentation = z.infer<typeof componentPresentationSchema>;
type Design = AuthoredDesign;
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

// Executed in the student frame. Radio/checkbox labels may be the actual hit target.
function entryHit(el: Element) {
  const labels = el instanceof HTMLInputElement && ['radio','checkbox'].includes(el.type) ? Array.from(el.labels ?? []) : [];
  const boxes = [el, ...labels].map(target => {
    const rect = target.getBoundingClientRect();
    const hit = el.ownerDocument.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { width:rect.width, height:rect.height, hit:target.contains(hit),
      atCenter: hit ? hit.localName + (hit.id ? '#' + hit.id : '') : '操作区外' };
  });
  return boxes.find(b => b.hit && b.width >= 32 && b.height >= 32) ?? boxes.find(b => b.hit) ?? boxes[0]!;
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
  const box = await entry.evaluate(entryHit);
  const size = (n: number) => Math.floor(n * 100) / 100;
  const problemsAtEntry = [
    ...(!box.hit ? ['中心未命中控件，实际命中 ' + box.atCenter + '，请检查遮挡或 SVG 命中区'] : []),
    ...(box.width < 32 || box.height < 32 ? ['操作区至少 32 × 32 CSS px，当前 ' + size(box.width) + ' × ' + size(box.height)] : []),
  ];
  if (problemsAtEntry.length) throw new Error('起步控件 #' + visual.entryId + ' ' + problemsAtEntry.join('；') + '。');
  const {count, minRatio, problems} = await frame.locator('#' + visual.materialId).evaluate(inspectMaterialText);
  if (problems.length) throw new Error('材料文字对比度：' + problems.join('；'));
  const body = frame.locator('body');
  const checkStyle = await createPreviewStyleCheck(body);
  return { width, entryWidth: Math.floor(box.width), entryHeight: Math.floor(box.height), contrastSamples:count, minContrast:minRatio,
    checkStyle, styleNotes: await checkStyle(body) };
}

export type RenderedFrame = { label: string; png: Buffer };

// Two images fit the model's tool-result channel. Keep the intermediate
// observation and put both final viewports side by side in the second image.
// Only Chrome's own static PNGs enter this blank document.
async function compareViewports(page: Page, wide: RenderedFrame, narrow: RenderedFrame) {
  const sheet = await page.context().newPage();
  try {
    await sheet.setViewportSize({ width: 1448, height: 760 });
    await sheet.setContent('<body style="display:flex;align-items:start;gap:8px;margin:0;background:#ddd">' +
      '<img width="1120" height="760" src="data:image/png;base64,' + wide.png.toString('base64') + '">' +
      '<img width="320" height="720" src="data:image/png;base64,' + narrow.png.toString('base64') + '">');
    await sheet.evaluate(() => Promise.all(Array.from(document.images, image => image.decode())));
    return await captureFrame(sheet, wide.label + '（左 1120 px，右 320 px）');
  } finally { await sheet.close(); }
}

async function captureFrame(page: Page, label: string): Promise<RenderedFrame> {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const session = await page.context().newCDPSession(page);
  try {
    const viewport = page.viewportSize()!;
    for (const scale of [1, 0.75, 0.5, 0.33, 0.25]) {
      const { data } = await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false,
        clip: { ...viewport, x: 0, y: 0, scale } });
      const png = Buffer.from(data, 'base64');
      if (png.length <= 262144) return { label, png };
    }
    throw new Error('审稿图超过图像通道的容量。');
  } finally { await session.detach().catch(() => {}); }
}

export async function renderOpeningProof(document: string, visual: ComponentPresentation, signal: AbortSignal) {
  const { chromium } = await import('playwright-core');
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  lifetime.throwIfAborted();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true, timeout: 12000 });
  const stop = () => { void browser.close().catch(() => {}); };
  lifetime.addEventListener('abort', stop, { once: true });
  try {
    lifetime.throwIfAborted();
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block', acceptDownloads: false, viewport: {width: 1120, height: 760} });
    context.setDefaultTimeout(2200);
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();
    const frame = await mount(page, document);
    const bounds = [];
    const {width, height} = page.viewportSize()!;
    for (const id of [visual.materialId, visual.entryId]) {
      const el = frame.locator('#' + id);
      if (await el.count() !== 1) throw new Error('打样中必须有且仅有一个 #' + id + '，请核对 id。');
      const box = await el.boundingBox();
      if (!box || !await el.isVisible() || !box.width || !box.height)
        throw new Error('打样 #' + id + ' 被隐藏或没有可见尺寸，请检查显示状态和尺寸。');
      const {x,y} = box;
      const issues = [];
      if (y >= height || y + box.height <= 0)
        issues.push('位于首屏' + (y >= height ? '下' : '上') + '方，纵向范围 ' + Math.floor(y) + '–' +
          Math.ceil(y + box.height) + ' px，首屏高 ' + height + ' px，请调整纵向位置或前置内容高度');
      if (x < -1 || x + box.width > width + 1)
        issues.push('横向越界，左右边缘为 ' + Math.floor(x) + '、' + Math.ceil(x + box.width) + ' px，可用范围 0–' + width + ' px');
      if (issues.length) throw new Error('打样 #' + id + ' ' + issues.join('；') + '。');
      if (id === visual.entryId) {
        const center = y + box.height / 2;
        if (center < 0 || center >= height) throw new Error('打样 #' + id + ' 中心纵坐标 ' + Math.round(center) +
          ' px 超出首屏高度 ' + height + ' px，请把操作区移入首屏。');
        const hit = await el.evaluate(entryHit);
        if (!hit.hit) throw new Error('打样 #' + id + ' 中心未命中，请检查遮挡或 SVG 命中区，实际命中 ' + hit.atCenter + '。');
      }
      bounds.push({id, x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height)});
    }
    const opening = await captureFrame(page, '开场打样');
    await page.setViewportSize({ width: 320, height: 720 });
    const { overflow, elements } = await frame.locator('body').evaluate(body => {
      const root = body.ownerDocument.documentElement, width = root.clientWidth;
      const elements = Array.from(body.querySelectorAll('*')).flatMap(el => {
        const box = el.getBoundingClientRect();
        if (!box.width || box.right <= width + 1) return [];
        const name = el.id ? '#' + el.id : el.localName + (el.classList[0] ? '.' + el.classList[0] : '');
        return [{ name: name.slice(0, 60), right: Math.round(box.right), width: Math.round(box.width) }];
      }).sort((a,b) => b.right - a.right).slice(0,3);
      return { overflow: root.scrollWidth - width, elements };
    });
    if (overflow > 1) throw new Error('320 px 开场打样横向溢出 ' + overflow + 'px，请先修正 proof 的自适应布局。' +
      elements.map(el => el.name + ' 宽 ' + el.width + 'px，右缘 ' + el.right + 'px').join('；'));
    return { bounds, frame: await compareViewports(page, opening, await captureFrame(page, '开场打样')) };
  } finally { lifetime.removeEventListener('abort', stop); await browser.close(); }
}

export async function verifyAuthoredComponent(document: string, design: Design, signal: AbortSignal, requireDragEvidence: boolean,
  visual?: ComponentPresentation, returnPaths:ComponentReturnPath[] = [], frames?: RenderedFrame[]): Promise<CourseBrowserReview & { styleNotes?: string }> {
  const steps = design.checks.flatMap(scenario => scenario.steps);
  for (const required of design.requiredActions ?? []) {
    if (!steps.some(step => step.action === required)) throw new Error('教师要求的 ' + required + ' 操作没有出现在浏览器验收步骤中。');
  }
  if (!design.checks.some(scenario => scenario.steps.some(s => !isAssertion(s))))
    throw new Error('请增加学生实际操作及其可见结果，当前只有静态断言。');
  const { chromium } = await import('playwright-core');
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
  lifetime.throwIfAborted();
  const widths = [760, 320];
  const notes = new Map<number, string>();
  const finalFrames = new Map<number, RenderedFrame>();
  async function captureResult(page: Page, width: number, label: string) {
    if (!frames) return;
    finalFrames.set(width, await captureFrame(page, label));
    const wide = finalFrames.get(1120), narrow = finalFrames.get(320);
    if (wide && narrow) frames.push(await compareViewports(page, wide, narrow));
  }
  // Keep the pointer and keyboard isolated. Running two pages in a shared
  // browser can lose a map click or steal a drag from the other viewport.
  const reviewWidth = async (width: number) => {
    const browser = await chromium.launch({ channel:'chrome', headless:true, chromiumSandbox:true, timeout:12000 });
    const stop = () => { void browser.close().catch(() => {}); };
    lifetime.addEventListener('abort', stop, { once:true });
    const cases: Awaited<ReturnType<typeof exercise>>[] = [];
    let presentation: NonNullable<CourseBrowserReview['presentation']>[number] | undefined;
    try {
      lifetime.throwIfAborted();
      const context = await browser.newContext({ offline:true, serviceWorkers:'block', acceptDownloads:false });
      context.setDefaultTimeout(2200);
      await context.route('**/*', route => route.abort());
      let desktopIssue = '';
      if (width === widths[0] && visual?.walkthrough) {
        const { scenario, middleStep } = visual.walkthrough;
        const check = design.checks.find(item => item.name === scenario);
        if (!check) throw new Error('找不到实屏审稿情景「' + scenario + '」。');
        const page = await context.newPage();
        try {
          await page.setViewportSize({width:1120, height:760});
          await exercise(page, () => mount(page, document), check, [], async index => {
            if (!frames) return;
            const label = scenario + (index ? ' · 第 ' + index + ' 步' : ' · 开场');
            if (index === (middleStep ?? 0)) frames.push(await captureFrame(page, label + '（1120 px）'));
            if (index === check.steps.length) await captureResult(page, 1120, label);
          });
        } catch (error) {
          desktopIssue = '1120 px「' + scenario + '」' + (error instanceof Error ? error.message : '无法完成审稿');
        } finally { await page.close(); }
      }
      const issues: string[] = [];
      let inspectState: Awaited<ReturnType<typeof createPreviewStyleCheck>> | undefined;
      if (visual) {
        const page = await context.newPage();
        try {
          await page.setViewportSize({width, height:720});
          const { styleNotes, checkStyle, ...metrics } = await inspectPresentation(page, document, visual, width);
          inspectState = checkStyle;
          presentation = metrics;
          if (styleNotes) notes.set(width, styleNotes);
        } catch (error) { issues.push('开场审查：' + (error instanceof Error ? error.message : '未完成')); }
        finally { await page.close().catch(() => {}); }
      }
      const byIssue = new Map<string, string[]>();
      for (const scenario of design.checks) {
        lifetime.throwIfAborted();
        const page = await context.newPage();
        try {
          await page.setViewportSize({ width, height:720 });
          const result = await exercise(page, () => mount(page, document), scenario, returnPaths.filter(path => path.scenario === scenario.name),
            async (index, body) => {
              const step = scenario.steps[index - 1];
              if (inspectState && step && !isAssertion(step) && !notes.has(width)) {
                const issue = await inspectState(body);
                if (issue) notes.set(width, '「' + scenario.name + '」第 ' + index + ' 步，' + issue);
              }
              if (frames && width === 320 && visual?.walkthrough?.scenario === scenario.name && index === scenario.steps.length)
                await captureResult(page, width, scenario.name);
            });
          cases.push(result);
        } catch (error) {
          const issue = error instanceof Error ? error.message : '无法完成浏览器验收';
          if (!visual) throw new Error(width + ' px「' + scenario.name + '」' + issue);
          byIssue.set(issue, [...(byIssue.get(issue) ?? []), scenario.name]);
        } finally { await page.close().catch(() => {}); }
      }
      for (const [issue, names] of byIssue) {
        issues.push('「' + names[0] + '」' + (names.length > 1 ? '等 ' + names.length + ' 个情景：' : '') + issue);
      }
      if (desktopIssue || issues.length) {
        throw new Error([desktopIssue, issues.length ? width + ' px\n' + issues.join('\n') : ''].filter(Boolean).join('\n'));
      }
      return { cases, presentation };
    } finally {
      lifetime.removeEventListener('abort', stop);
      await browser.close();
    }
  };
  const results = await Promise.allSettled(widths.map(reviewWidth));
  lifetime.throwIfAborted();
  const failures = results.flatMap(result => result.status === 'rejected'
    ? [result.reason instanceof Error ? result.reason.message : '浏览器未完成验收'] : []);
  const styleNotes = [...new Set(notes.values())].map(note =>
    widths.filter(w => notes.get(w) === note).join(' / ') + ' px ' + note).join('\n');
  if (failures.length) throw new Error([...failures, styleNotes].filter(Boolean).join('\n'));
  const reviews = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  const presentation = reviews.flatMap(review => review.presentation ?? []);
  // A drag counts only when that same gesture changed the expected state at both widths.
  const cases = reviews[0]!.cases.map(({ verifiedSteps, ...item }, index) => ({
    ...item, verifiedDrags: verifiedSteps.filter(step =>
      reviews.every(review => review.cases[index]!.verifiedSteps.includes(step))).length,
  }));
  if (requireDragEvidence && steps.some(step => step.action === 'drag') && !cases.some(item => item.verifiedDrags))
    throw new Error(widths.join(' / ') + ' px 未验证拖拽结果。至少在一次有效拖拽后、下一次操作前核对刚改变的落点或可见结果。');
  return { goal:design.goal, widths, ...(visual ? { presentation } : {}), ...(styleNotes ? { styleNotes } : {}),
    ...(returnPaths.length ? {returnPaths:returnPaths.map(p=>p.promise)} : {}), cases };
}
