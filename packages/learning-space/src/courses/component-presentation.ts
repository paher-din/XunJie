/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { ComponentAgentDryRunInput, ComponentAgentDryRunTrace, TeacherComponentDraftMetadata } from '@xunjie/contracts/teacher-component-library';
import type { BrowserContext, Frame, Locator, Page } from 'playwright-core';
import titleFontBase64 from '@xunjie/ui/course-component/title-font';
import { renderAuthoredComponent } from '@xunjie/ui/course-component';
import { manifestDependencies, componentImportSchema, type ComponentImport, type ComponentValidationReport } from '@xunjie/contracts/components';
import { validateComponentPackage, type ValidateComponentOptions } from './component-validator.js';
import { componentScenario, exercise, inspectControlText } from './component-exercise.js';
export { componentOperation, componentScenario, exercise, isAssertion, returnObservations } from './component-exercise.js';

declare const XUNJIE_PACKAGED_APPLICATION: boolean;
const previewAssets = new URL(typeof XUNJIE_PACKAGED_APPLICATION !== 'undefined' && XUNJIE_PACKAGED_APPLICATION
  ? './publication-preview/' : '../../.cache/publication-preview/', import.meta.url);
const titleFont = { base64: titleFontBase64, sha256: createHash('sha256').update(Buffer.from(titleFontBase64, 'base64')).digest('hex') };
const widths = [760, 320, 360] as const;
const schemes = ['light', 'dark'] as const;
const sample =
  '<h1>标题</h1><h2>分组</h2><h3>小节</h3><p>说明</p><span class="xj-mono">0</span>' +
  '<button>操作</button>' +
  '<button class="outline">复位</button><button class="outline" aria-pressed="true">已选复位</button>' +
  '<button class="ghost">收起</button><button class="ghost" aria-pressed="true">已选收起</button>' +
  '<button class="chip">标签</button><button class="chip" aria-pressed="true">已选标签</button>' +
  '<button class="choice">可选陈述项</button><button class="choice" aria-pressed="true">已选陈述项</button>' +
  '<div class="xj-seg"><button class="seg">分段</button><button class="seg" aria-pressed="true">当前分段</button></div>' +
  '<input><textarea></textarea><select><option>选择</option></select>';
const referenceDocument = renderAuthoredComponent({ title: '循阶控件', markup: sample, css: '', script: '' });
// A change to the shared stylesheet, theme or control adapter changes the receipt.
const uiDigest = createHash('sha256').update(referenceDocument).update(titleFont.sha256).digest('hex');

type Profiles = Record<string, Record<string, string>>;

// Runs in Chrome. Reference values come from a separate, trusted document opened
// in the same browser and theme. Subject-specific SVG/canvas pigments are not UI text.
function inspect(root: HTMLElement, comparison: { expected: Profiles; preview?: boolean } | null) {
  const profiles: Profiles = {};
  const expected = comparison?.expected;
  // Repeated controls commonly share one CSS rule. Give the author the
  // different properties to repair together, rather than four copies of one.
  const notes = new Map<string, { issue: string; count: number }>();
  const note = (key: string, issue: string) => {
    const prior = notes.get(key);
    if (prior) prior.count++;
    else if (notes.size < 8) notes.set(key, { issue: issue.slice(0, 260), count: 1 });
  };
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  for (const el of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
    if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || el.closest('svg,canvas,pre,code,kbd,samp') || !el.getClientRects().length) continue;
    const tag = el.localName;
    const isButton = el.matches('button,[data-xunjie-button],input[type=submit],input[type=button]');
    const field = el.matches('.st-input,textarea,select,input:not([type]),input:is([type=text],[type=number],[type=email],[type=search],[type=url],[type=password])');
    const headingTag = el.closest('h1,h2,h3')?.localName;
    const heading = Boolean(headingTag);
    if (!heading && !isButton && !field && !Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent?.trim())) continue;
    const role = isButton
      ? (() => {
        // A button the author deliberately wears with its own skin is judged for
        // reachability only; requiring it to look like the primary control made
        // every custom segmented/stepper control impossible to pass.
        if (el.getAttribute('data-skin') === 'custom') return 'custom';
        const variant = el.classList.contains('choice') ? 'choice'
          : el.classList.contains('chip') ? 'chip'
            : el.classList.contains('seg') ? 'seg'
              // The formal segmented control is a .xj-seg group; its buttons are
              // the seg role even when the author named their own class.
              : el.closest('.xj-seg') ? 'seg'
                : el.classList.contains('ghost') ? 'ghost'
                  : el.classList.contains('outline') ? 'secondary'
                    : 'primary';
        const pressed = variant !== 'primary' && (
          el.getAttribute('aria-pressed') === 'true'
          || el.getAttribute('aria-selected') === 'true'
          || el.getAttribute('aria-checked') === 'true'
          || el.classList.contains('is-active')
          || el.classList.contains('is-selected')
        );
        const hovered = !pressed && el.matches(':hover') && !el.matches(':disabled');
        return variant + (pressed ? ':active' : hovered ? ':hover' : '');
      })()
      : field ? tag + (el.matches(':focus') ? ':focus' : '')
        : headingTag ? headingTag
          : el.matches('.xj-mono,.xj-metric-value,.is-num') ? 'mono'
            : 'body';
    // `custom` has no reference profile on purpose: its look is the author's.
    if (role === 'custom' || (comparison?.preview && !expected?.[role])) continue;
    // Name the actionable cause instead of the next property to patch: a bare
    // <button> can never match the primary control while also keeping a custom
    // segmented/stepper skin, which is what sent authors into a repair loop.
    function controlHint(node: HTMLElement, roleName: string) {
      if (!expected || (!node.matches('button,[data-xunjie-button]') && !roleName.startsWith('primary') && !roleName.startsWith('seg')))
        return '';
      if (roleName.startsWith('seg'))
        return '；该按钮位于 .xj-seg 内，按正式分区控件比对：改用 class="seg" 且不要覆盖其外观，自定义外观请加 data-skin="custom"';
      const formal = ['choice', 'chip', 'seg', 'ghost', 'outline'].some(name => node.classList.contains(name));
      return formal ? '' : '；未使用正式控件类名时按主按钮比对：请改用 primary/outline/ghost/chip/choice/seg，自定义外观请加 data-skin="custom"';
    }
    const style = view.getComputedStyle(el);
    const props = ['font-family'];
    if (expected && (role === 'body' || role === 'mono') && ![11,12,13,15,17,20,22,28,34].includes(parseFloat(style.fontSize))) {
      const issue = (el.id ? '#' + el.id : tag) + ' 的字号 ' + style.fontSize + ' 不在底座字号阶梯内';
      if (!comparison?.preview) return { profiles, issue };
      note(role + ':size:' + style.fontSize, issue);
    }
    if (heading || field || isButton) props.push('font-size','font-weight');
    if (field || isButton) props.push('border-top-left-radius','border-top-right-radius','border-bottom-left-radius','border-bottom-right-radius',
      'background-color','color','padding-left','padding-right','box-shadow');
    if (isButton && !role.startsWith('choice')) props.push('height','border-top-width','border-top-color');
    else if (isButton) props.push('border-top-width','border-top-color');
    const values: Record<string,string> = {};
    const read = () => { for (const prop of props) values[prop] = style.getPropertyValue(prop); };
    // A click leaves the pointer on the control, and a control that moved out from
    // under it starts the reverse transition only on the next style recalc. Read
    // once to force that recalc, settle whatever transition it started, then read
    // the settled values, so the role classified above and the compared values
    // always describe one state.
    read();
    if (field || isButton) {
      for (const animation of el.getAnimations()) {
        if (!(animation instanceof CSSTransition)) continue;
        try { animation.finish(); } catch { /* infinite or idle */ }
      }
      read();
    }
    for (const prop of props) {
      const value = values[prop]!;
      if (!expected || expected[role]?.[prop] === value) continue;
      const issue = (el.id ? '#' + el.id : tag) + ' 的 ' + prop + ' 为 ' + value + '，正式控件要求 ' + expected[role]?.[prop] + controlHint(el, role);
      if (!comparison?.preview) return { profiles, issue };
      note(JSON.stringify([role, prop, value, expected[role]?.[prop]]), issue);
    }
    profiles[role] = values;
  }
  return { profiles, issue: [...notes.values()].map(({ issue, count }) =>
    count > 1 ? issue + '（共 ' + count + ' 处）' : issue).join('；') };
}

async function embeddedFrame(locator: Locator): Promise<Frame> {
  const handle = await locator.elementHandle({ timeout: 3000 });
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error('组件画面未就绪');
  return frame;
}

async function mount(page: Page, html: string, bundle?: ComponentImport) {
  await page.route('http://127.0.0.1/review', route => route.fulfill({ contentType:'text/html', body:'<meta charset=utf-8><style>*{box-sizing:border-box}body{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style><iframe sandbox="allow-scripts"></iframe>' }));
  await page.goto('http://127.0.0.1/review');
  const surface = page.locator('iframe');
  await surface.evaluate(async (el, source) => {
    await new Promise<void>(resolve => {
      el.addEventListener('load', () => resolve(), { once: true });
      (el as HTMLIFrameElement).srcdoc = source;
    });
  }, html);
  const outer = await embeddedFrame(surface);
  const nested = outer.locator('iframe[data-course-surface]');
  const frame = await nested.count() ? await embeddedFrame(nested) : outer;
  if (frame !== outer) await frame.locator('body > main').first().waitFor({ state: 'attached' });
  if (!bundle && frame !== outer) {
    await outer.locator('iframe[data-course-surface]').evaluate((el, font) => {
      (el as HTMLIFrameElement).contentWindow!.postMessage({type:'course-title-font',font}, '*');
    }, titleFont);
  }
  if (bundle) {
    const { manifest } = bundle;
    const dependencies = manifestDependencies(manifest).map(dep => ({ dependencyId: dep.dependencyId,
      scriptBase64: bundle.dependencies?.find(item => item.resourceId === dep.resourceId)?.contentBase64 }));
    // Exercise the normal work-enabled startup without access to real student data.
    await surface.evaluate((el, {manifest: m, dependencies, digest, titleFont}) => {
      const connectionId = crypto.randomUUID();
      const instanceId = crypto.randomUUID();
      const loadId = crypto.randomUUID();
      const message = { hostApiVersion:1, connectionId, instanceId };
      const channel = new MessageChannel();
      let content = m.initialState;
      channel.port1.onmessage = ({data}) => {
        if (data.replyTo === loadId) {
          el.setAttribute('data-preparation', data.observation?.kind === 'loaded' && dependencies.every(d =>
            data.observation.loaded?.some((item: {dependencyId:string}) => item.dependencyId === d.dependencyId)) ? 'ready' : 'failed');
          return;
        }
        if (!data.messageId) return;
        if (data.method === 'component.ready' && dependencies.length) {
          channel.port1.postMessage({ preparationProtocolVersion:1, connectionId, instanceId, messageId:loadId,
            request:{method:'preparation.load',payload:{dependencies}} });
        }
        if (data.method === 'workspace.change') content = data.payload.content;
        channel.port1.postMessage({ ...message, messageId:crypto.randomUUID(), method:data.method, replyTo:data.messageId,
          payload:{content, contentId:null} });
      };
      (el as HTMLIFrameElement).contentWindow!.postMessage({ ...message, messageId:crypto.randomUUID(), method:'host.initialize',
        payload:{binding:{key:'preview', definition:{manifest:m,digest}, configuration:{title:m.title,placement:'step'},materialIds:[]},
          theme:{}, titleFont, materials:[{title:'课堂材料',text:'在操作区观察并比较两次操作的结果。'}], readOnly:false,
          preparation:{preparationProtocolVersion:1,mode:'production'}} }, '*', [channel.port2]);
    }, {manifest,dependencies,titleFont,digest:createHash('sha256').update(JSON.stringify(manifest)).digest('hex')});
    if (dependencies.length) {
      await page.locator('iframe[data-preparation]').waitFor({state:'attached'});
      if (await surface.getAttribute('data-preparation') !== 'ready') throw new Error('组件依赖未加载完成');
    }
    if (frame !== outer && manifest.requiredCapabilities.includes('workspace.read')) {
      await outer.waitForFunction(() => !document.querySelector<HTMLElement>('iframe[data-course-surface]')?.inert);
    }
  }
  if (frame !== outer && await frame.locator('html[data-title-font]').count() && await frame.locator('h1,h2,h3').count()) {
    await frame.locator('html[data-title-font=ready]').waitFor({state:'attached'});
  }
  await frame.locator('body').waitFor({ state: 'attached' });
  return frame;
}

const actionable = 'button:visible,[role=button]:visible,input[type=button]:visible,input[type=submit]:visible';

// One trusted reference per viewport, reused after actions in fresh frames.
// Publication also samples hover/focus and both themes.
export async function createPreviewStyleCheck(body: Locator) {
  const page = await body.page().context().newPage();
  try {
    const viewport = body.page().viewportSize();
    if (viewport) await page.setViewportSize(viewport);
    const reference = await mount(page, referenceDocument);
    const { profiles } = await reference.locator('body').evaluate(inspect, null);
    return async (subject: Locator) => (await subject.evaluate(inspect, { expected: profiles, preview: true })).issue;
  } finally { await page.close(); }
}

class ScenarioIssues extends Error {
  constructor(readonly issues: string[]) { super(issues[0]); }
}

async function reviewSize(context: BrowserContext, html: string, bundle: ComponentImport, expected: Profiles, width: number,
  scenarios: ReturnType<typeof componentScenario.parse>[]) {
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width, height: 720 });
    let scriptError = '';
    page.on('pageerror', error => { scriptError ||= error.message; });
    const check = async (frame: Frame, state: string) => {
      await frame.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
      if (scriptError) throw new Error(state + '，组件脚本错误：' + scriptError);
      const body = frame.locator('body');
      const issue = await body.evaluate(inspectControlText) || (await body.evaluate(inspect, { expected })).issue;
      if (issue) throw new Error(state + '，' + issue);
    };
    // Replay a discovered path from a fresh state. Resolve by stable ID or accessible
    // name on each click so rerendering a button doesn't terminate its scenario.
    type Action = { id: string; label: string; occurrence: number };
    const queue: Action[][] = [];
    const seen = new Set<string>();
    const discover = async (frame: Frame, path: Action[]) => {
      const candidates = frame.locator(actionable);
      const actions = await candidates.evaluateAll(elements => {
        const counts = new Map<string, number>();
        return elements.map(el => {
          const label = (el.getAttribute('aria-label') || el.textContent || (el as HTMLInputElement).value || '').trim();
          const occurrence = counts.get(label) ?? 0;
          counts.set(label, occurrence + 1);
          return { id: el.id, label, occurrence };
        });
      });
      for (const [index, action] of actions.entries()) {
        const key = action.id || JSON.stringify([action.label, action.occurrence]);
        // Use the same native and ARIA enabled check as replay. A locked button
        // may first become reachable after a prediction or another selection.
        if (seen.has(key) || !await candidates.nth(index).isEnabled({ timeout: 1500 })) continue;
        seen.add(key);
        queue.push([...path, action]);
      }
    };
    const buttonFor = (frame: Frame, action: Action) => action.id
      ? frame.locator('[id=' + JSON.stringify(action.id) + ']').first()
      : frame.getByRole('button', { name: action.label, exact: true }).nth(action.occurrence);
    let frame = await mount(page, html, bundle);
    await check(frame, '打开组件');
    // A single-button crawl cannot unlock steps that require multiple selections.
    // Exercise the saved plan in isolation, in addition to the independent crawl.
    const failures = new Map<string, string>();
    for (const scenario of scenarios) {
      const trial = await context.newPage();
      try {
        await trial.setViewportSize({ width, height: 720 });
        const surface = await mount(trial, html, bundle);
        await exercise(trial, async () => surface, scenario, [], async index => {
          if (!index) return;
          const { issue } = await surface.locator('body').evaluate(inspect, { expected });
          if (issue && !failures.has(issue)) failures.set(issue, '「' + scenario.name + '」第 ' + index + ' 步，' + issue);
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : '未完成';
        const key = reason.replace(/^第 \d+ 步 [^：]+：/, '');
        if (!failures.has(key)) failures.set(key, '「' + scenario.name + '」' + reason);
      } finally { await trial.close(); }
    }
    if (failures.size) throw new ScenarioIssues([...failures.values()]);
    await discover(frame, []);
    for (const [index, path] of queue.entries()) {
      if (index) frame = await mount(page, html, bundle);
      for (const previous of path.slice(0,-1)) await buttonFor(frame, previous).click();
      const action = path.at(-1)!;
      const button = buttonFor(frame, action);
      for (let n = 1; n <= 10; n++) {
        if (!await button.isVisible() || !await button.isEnabled()) {
          if (n === 1) throw new Error('无法复现操作「' + action.label + '」');
          break;
        }
        await button.click({ timeout: 1500 });
        await check(frame, '「' + action.label + '」第 ' + n + ' 次');
        await discover(frame, [...path.slice(0,-1), ...Array<Action>(n).fill(action)]);
      }
    }
  } finally { await page.close(); }
}

type AgentPreview = (input: ComponentAgentDryRunInput) => ComponentAgentDryRunTrace;

function reviewAgent(bundle: ComponentImport, simulate?: AgentPreview) {
  const iface = bundle.manifest.formatVersion === 4 && bundle.manifest.agentInterface;
  if (!iface) return;
  if (!simulate) throw new Error('工作区助手试跑服务不可用');
  const base = { version: 1 as const, questions: 'allowed' as const, scope: 'course' as const,
    predictionGate: { formatVersion: 1 as const, hideResultsBeforePrediction: true } };
  const operations = [...new Set(iface.observationViews?.flatMap(view => view.operationIds))];
  for (const submitted of [false, true]) {
    const probes = operations.length ? operations : [null];
    for (const operationId of probes) {
      const trace = simulate({ bundle, sampleState: bundle.manifest.initialState, predictionSubmitted: submitted,
        sampleObservations: operationId ? [{ operationId, initiator: 'student', status: 'failed',
          output: { probe: true }, diagnostics: ['preview'] }] : [],
        helpPolicy: { ...base, workspaceOps: submitted ? 'allowed' : 'disabled' } });
      if (operationId) {
        const observation = trace.projectedObservations.find(item => item.operationId === operationId);
        if (!observation || (submitted ? observation.statusOnly || observation.output?.probe !== true
          : !observation.statusOnly || observation.output !== null || observation.diagnostics.length > 0)) throw new Error('执行观察与课程预测策略不一致');
      }
      if (!submitted && trace.exposedTools.length) throw new Error('禁止工作区操作时仍向助手提供工具');
      if (submitted && iface.exposedOperations?.some(op => !trace.exposedTools.some(tool => tool.operationId === op.operationId))) throw new Error('组件声明的助手操作不可用');
      if (iface.stateViews?.some(view => !trace.projectedStateViews.some(item => item.viewId === view.viewId
        && item.redacted === Boolean(!submitted && view.redactInPredictionGate)))) throw new Error('状态视图与课程预测策略不一致');
    }
  }
}

async function reviewPreparation(context: BrowserContext, bundle: ComponentImport) {
  const page = await context.newPage();
  const origin = 'http://127.0.0.1';
  try {
    await page.route(origin + '/preview', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
    await context.route(/^http:\/\/127\.0\.0\.1\/publication-preview\/(?:review|assets\/worker-[\w-]+)\.js$/, async route => {
      const path = new URL(route.request().url()).pathname.slice('/publication-preview/'.length);
      try { await route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(path, previewAssets)) }); }
      catch { await route.abort().catch(() => {}); }
    });
    await page.goto(origin + '/preview');
    await page.evaluate(async ({ bundle, url }) => {
      const runner = await import(url);
      await runner.reviewPreparation(bundle);
    }, { bundle, url: origin + '/publication-preview/review.js' });
  } finally { await page.close(); }
}

export async function validateForPublication(input: unknown, options: ValidateComponentOptions & {
  simulateAgent?: AgentPreview | undefined; checks?: TeacherComponentDraftMetadata['checks'];
} = {}): Promise<ComponentValidationReport> {
  const report = validateComponentPackage(input, options);
  if (!report.valid) return report;
  const bundle = componentImportSchema.parse(input);
  const html = Buffer.from(bundle.contentBase64, 'base64').toString('utf8');
  let phase = '工作区助手试跑';
  try {
    reviewAgent(bundle, options.simulateAgent);
    phase = '核对交互情景';
    const scenarios = (options.checks ?? []).map(check => componentScenario.parse(check));
    phase = '启动 Chrome';
    const { chromium } = await import('playwright-core');
    // Simultaneous gestures on tabs in one Chrome instance can steal hover and drag
    // events from each other. Isolate themes and keep one pointer sequence per browser.
    const reviewTheme = async (colorScheme: typeof schemes[number]) => {
      const browser = await chromium.launch({ channel:'chrome', chromiumSandbox:true, timeout:12000 });
      let stage = '底座控件参照';
      let timedOut = false;
      const deadline = setTimeout(() => {
        timedOut = true;
        void browser.close().catch(() => {});
      }, 60000);
      try {
        const context = await browser.newContext({ colorScheme, offline:true, serviceWorkers:'block', acceptDownloads:false, reducedMotion:'reduce' });
        try {
          context.setDefaultTimeout(4000);
          await context.route('**/*', route => route.abort());
          if (colorScheme === schemes[0] && bundle.manifest.formatVersion !== 1) {
            stage = '准备自检';
            await reviewPreparation(context, bundle);
          }
          stage = '底座控件参照';
          const page = await context.newPage();
          const reference = await mount(page, referenceDocument);
          // Keep the pointer off controls for the baseline. Chrome can deliver
          // hover on a later frame when several independent reviews are running.
          const heading = reference.locator('h1');
          await heading.hover();
          const { profiles } = await reference.locator('body').evaluate(inspect, null);
          for (const selector of [
            'button.primary',
            'button.outline:not([aria-pressed])',
            'button.ghost:not([aria-pressed])',
            'button.chip:not([aria-pressed])',
            'button.choice:not([aria-pressed])',
            'button.seg:not([aria-pressed])',
          ]) {
            const control = reference.locator(selector);
            for (let attempt = 0; attempt < 2; attempt++) {
              if (attempt) await heading.hover();
              await control.hover();
              if (await control.evaluate(el => new Promise<boolean>(resolve =>
                requestAnimationFrame(() => resolve(el.matches(':hover')))))) break;
            }
            const hoveredSample = await reference.locator('body').evaluate(inspect, null);
            for (const [key, value] of Object.entries(hoveredSample.profiles)) {
              if (key.endsWith(':hover')) profiles[key] = value;
            }
          }
          await reference.locator('h1').hover();
          const requiredRoles = [
            'body', 'mono', 'h1', 'h2', 'h3', 'input', 'textarea', 'select',
            'primary', 'primary:hover',
            'secondary', 'secondary:hover', 'secondary:active',
            'ghost', 'ghost:hover', 'ghost:active',
            'chip', 'chip:hover', 'chip:active',
            'choice', 'choice:hover', 'choice:active',
            'seg', 'seg:hover', 'seg:active',
          ];
          const missing = requiredRoles.filter(role => !profiles[role]);
          if (missing.length) throw new Error('底座控件参照未就绪：' + missing.join('、'));
          for (const tag of ['input', 'textarea', 'select']) {
            await reference.locator(tag).focus();
            const sample = await reference.locator('body').evaluate(inspect, null);
            const key = tag + ':focus';
            if (!sample.profiles[key]) throw new Error('底座输入控件焦点参照未就绪');
            profiles[key] = sample.profiles[key];
          }
          await page.close();
          for (const width of widths) {
            stage = (colorScheme === 'light' ? '浅色' : '深色') + ' ' + width + 'px';
            deadline.refresh();
            await reviewSize(context, html, bundle, profiles, width, scenarios);
          }
        } finally { await context.close(); }
      } catch (error) {
        return { stage, error: timedOut ? new Error('实屏检查在当前阶段超过 60 秒，未取得该阶段的验收结果。') : error };
      } finally { clearTimeout(deadline); await browser.close(); }
    };
    // Wait for both processes to close, preserving the original light-first diagnostics.
    for (const result of await Promise.allSettled(schemes.map(reviewTheme))) {
      if (result.status === 'rejected') throw result.reason;
      if (result.value) {
        phase = result.value.stage;
        throw result.value.error;
      }
    }
    report.presentation = { entrySha256:bundle.manifest.entry.sha256, uiDigest };
  } catch (error) {
    report.valid = false;
    if (phase === '准备自检' || phase === '工作区助手试跑') {
      const preparation = phase === '准备自检';
      report.errors.push({ severity: 'error', category: preparation ? 'self-test' : 'agent-interface',
        code: preparation ? 'PREPARATION_CHECK_FAILED' : 'AGENT_PREVIEW_FAILED',
        location: { field: preparation ? 'manifest.selfTest' : 'manifest.agentInterface' },
        message: (phase + '：' + (error instanceof Error ? error.message : '未完成')).slice(0, 500),
        fixHint: preparation ? '核对自检样例、固定资源与实际运行结果。' : '核对助手视图、操作声明及课程帮助策略。' });
      return report;
    }
    const issues = error instanceof ScenarioIssues ? error.issues : [error instanceof Error ? error.message : '实屏校验未完成'];
    for (const issue of issues) {
      report.errors.push({ severity:'error', category:'presentation', code:'PRESENTATION_REVIEW_FAILED', location:{ file:'entry.html' },
        message:(phase + '：' + issue).slice(0,500),
        fixHint:'请使用循阶正式控件和字体，检查窄屏与重复操作后的布局，再重新检验。' });
    }
  }
  return report;
}
