import { connectCourseHost, courseDocument, scriptValue } from './document.mjs';
import { authoredStyles } from './authored-styles.mjs';
import { courseTheme } from './styles.mjs';
import controlsCss, { tokensCss } from '#course-controls-css';

// Native elements keep their event handlers and accessible semantics. Apply the same
// classes as foundation/Button and the product's form fields, also for later updates.
function installControls() {
  document.documentElement.dataset.titleFont = 'pending';
  const appearance = window.matchMedia('(prefers-color-scheme: dark)');
  const matchTheme = () => {
    if (document.documentElement.dataset.themeSource === 'host') return;
    document.documentElement.dataset.theme = appearance.matches ? 'dark' : 'light';
  };
  matchTheme();
  appearance.addEventListener('change', matchTheme);
  const fields = 'textarea,select,input:not([type]),input:is([type=text],[type=number],[type=email],[type=search],[type=url],[type=password])';
  function apply(el) {
    if (el.matches('button,input[type=submit],input[type=button]')) {
      el.setAttribute('data-xunjie-button', '');
      if (!['outline', 'ghost', 'chip', 'choice', 'seg'].some(name => el.classList.contains(name))) {
        el.classList.add('primary');
      }
    } else if (el.matches(fields)) el.classList.add('st-input');
  }
  const selector = 'button,input,select,textarea';
  function scan(root) {
    if (root.matches(selector)) apply(root);
    root.querySelectorAll(selector).forEach(apply);
  }
  scan(document.body);
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1) scan(node);
  }).observe(document.body, { childList: true, subtree: true });
}

// Only this shell speaks to the course host. The authored page always runs in an opaque
// child frame, including when the exported file is opened directly from disk.
function openSurface(title, source, connect, attachWork) {
  const surface = document.createElement('iframe');
  surface.setAttribute('data-course-surface', '');
  surface.setAttribute('sandbox', 'allow-scripts');
  surface.referrerPolicy = 'no-referrer';
  surface.title = title;
  let titleFont;
  let hostContext = { materials: [], configuration: {}, selectReference: null };
  const locateWaiters = new Map();
  const prepWaiters = new Map();
  const loadedGlobals = new Map();
  let markSurfaceReady;
  const surfaceReady = new Promise(resolve => { markSurfaceReady = resolve; });
  function syncTheme() {
    const style = document.documentElement.style;
    const colors = Object.fromEntries(Array.from(style).filter(key => key.startsWith('--'))
      .map(key => [key, style.getPropertyValue(key)]));
    const themeMode = document.documentElement.dataset.theme || '';
    surface.contentWindow?.postMessage({ type: 'course-appearance', colors, themeMode }, '*');
  }
  function syncHostContext() {
    surface.contentWindow?.postMessage({
      type: 'course-host-context',
      materials: hostContext.materials,
      configuration: hostContext.configuration,
    }, '*');
  }
  surface.addEventListener('load', () => {
    markSurfaceReady();
    syncTheme();
    syncHostContext();
    if (titleFont) surface.contentWindow.postMessage({type:'course-title-font',font:titleFont}, '*');
  });
  surface.srcdoc = source;
  document.querySelector('main').append(surface);
  const work = attachWork?.(surface);
  window.addEventListener('message', async event => {
    if (event.source !== surface.contentWindow) return;
    if (event.data?.type === 'course-preparation-loaded') {
      const settle = prepWaiters.get(event.data.requestId);
      if (settle) {
        prepWaiters.delete(event.data.requestId);
        settle(event.data);
      }
      return;
    }
    if (event.data?.type === 'course-reference-locate-reply') {
      const resolve = locateWaiters.get(event.data.requestId);
      if (resolve) {
        locateWaiters.delete(event.data.requestId);
        resolve(event.data.located === true);
      }
      return;
    }
    if (event.data?.type === 'course-reference-select') {
      const requestId = event.data.requestId;
      try {
        if (!hostContext.selectReference || (work && (!work.ready || work.readOnly))) {
          surface.contentWindow?.postMessage({ type: 'course-reference-selected', requestId, ok: false, error: 'unavailable' }, '*');
          return;
        }
        const expectedContentId = work?.getContentId?.() ?? event.data.value?.expectedContentId;
        await hostContext.selectReference({ ...event.data.value, expectedContentId });
        surface.contentWindow?.postMessage({ type: 'course-reference-selected', requestId, ok: true }, '*');
      } catch (reason) {
        surface.contentWindow?.postMessage({ type: 'course-reference-selected', requestId, ok: false, error: reason instanceof Error ? reason.message : 'failed' }, '*');
      }
    }
  });
  connect(readOnly => {
    surface.inert = readOnly || !!(work && !work.ready);
    if (work) work.readOnly = readOnly;
    if (readOnly) surface.blur();
    syncTheme();
  }, work?.open, {
    onUpdate(next) {
      if (next.titleFont && titleFont?.sha256 !== next.titleFont.sha256) {
        titleFont = next.titleFont;
        surface.contentWindow?.postMessage({type:'course-title-font',font:titleFont}, '*');
      }
      hostContext = { materials: next.materials ?? [], configuration: next.configuration ?? {}, selectReference: next.selectReference ?? null };
      syncHostContext();
    },
    onLocate(payload) {
      if (!surface.contentWindow) return Promise.resolve(false);
      const requestId = crypto.randomUUID();
      return new Promise(resolve => {
        const timer = setTimeout(() => { locateWaiters.delete(requestId); resolve(false); }, 1500);
        locateWaiters.set(requestId, located => { clearTimeout(timer); resolve(located); });
        surface.contentWindow.postMessage({ type: 'course-reference-locate', requestId, payload }, '*');
      });
    },
    async onPreparation(message, manifest) {
      const req = message?.request;
      if (!req || typeof req.method !== 'string') return { error: { code: 'invalid-input' } };
      if (req.method === 'preparation.reset') return { observation: { kind: 'reset', reset: true } };
      if (req.method === 'preparation.step') {
        const step = req.payload?.step;
        if (step?.kind === 'dependency-loads' && Array.isArray(step.dependencyIds)) {
          return {
            observation: {
              kind: 'loaded',
              loaded: step.dependencyIds.map(id => ({ dependencyId: id, globals: loadedGlobals.get(id) ?? [] })),
            },
          };
        }
        return { error: { code: 'invalid-input' } };
      }
      if (req.method !== 'preparation.load') return { error: { code: 'invalid-input' } };
      const reqDeps = Array.isArray(req.payload?.dependencies) ? req.payload.dependencies : [];
      const declared = Array.isArray(manifest?.dependencies) ? manifest.dependencies : [];
      const scripts = [];
      for (const item of reqDeps) {
        const decl = declared.find(entry => entry.dependencyId === item?.dependencyId);
        if (!decl || typeof item.scriptBase64 !== 'string') return { error: { code: 'invalid-input' } };
        const bytes = Uint8Array.from(atob(item.scriptBase64), ch => ch.charCodeAt(0));
        if (bytes.length !== decl.byteLength) return { error: { code: 'resource-unavailable' } };
        const rawDigest = await crypto.subtle.digest('SHA-256', bytes);
        const hexDigest = [...new Uint8Array(rawDigest)].map(b => b.toString(16).padStart(2, '0')).join('');
        if (hexDigest !== decl.sha256) return { error: { code: 'resource-unavailable' } };
        scripts.push({ dependencyId: decl.dependencyId, code: new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
      }
      await surfaceReady;
      const requestId = crypto.randomUUID();
      const loadedReply = await new Promise(resolve => {
        const timer = setTimeout(() => { prepWaiters.delete(requestId); resolve({ error: 'outcome-unknown' }); }, 10000);
        prepWaiters.set(requestId, reply => { clearTimeout(timer); resolve(reply); });
        surface.contentWindow?.postMessage({ type: 'course-preparation-load', requestId, dependencies: scripts }, '*');
      });
      if (loadedReply?.error || !Array.isArray(loadedReply?.loaded)) {
        return { error: { code: loadedReply?.error === 'outcome-unknown' ? 'outcome-unknown' : 'invalid-input' } };
      }
      for (const entry of loadedReply.loaded) loadedGlobals.set(entry.dependencyId, entry.globals ?? []);
      return { observation: { kind: 'loaded', loaded: loadedReply.loaded } };
    },
  });
}

// The authored frame only exchanges its own semantic snapshot. The host owns the
// instance identity, version checks, write receipts and conflict handling.
function attachWorkspace(surface) {
  let owner, restored, contentId, pending, saving = false, failed = false;
  const session = { ready: false, readOnly: true, getContentId: () => contentId, open: async api => {
    owner = api;
    try {
      const value = await owner.read();
      restored = value.content; contentId = value.contentId; session.ready = true;
      surface.inert = session.readOnly;
      send('course-work-restore', restored);
    } catch { problem('作品暂时无法读取，请重新打开活动。'); }
  } };
  function send(type, value) { surface.contentWindow?.postMessage({ type, value }, '*'); }
  function problem(message) {
    failed = true;
    const alert = document.createElement('p');
    alert.setAttribute('role', 'alert'); alert.textContent = message;
    document.querySelector('main').prepend(alert);
  }
  surface.addEventListener('load', () => { if (session.ready) send('course-work-restore', restored); });
  window.addEventListener('message', async event => {
    if (event.source !== surface.contentWindow || event.data?.type !== 'course-work-save' || !session.ready || session.readOnly || failed) return;
    pending = event.data;
    if (saving) return;
    saving = true;
    try {
      while (pending) {
        const value = pending.value; pending = undefined;
        const receipt = await owner.write(contentId, value);
        if (receipt.superseded) throw new Error('conflict');
        contentId = receipt.contentId; restored = value;
      }
      send('course-work-saved', contentId);
    } catch { problem('本次更改尚未保存，请保留当前输入，在作品中核对。'); }
    finally { saving = false; }
  });
  return session;
}

function installWorkClient() {
  let listener, locateHandler, hasRestored = false, content;
  let materials = [], configuration = {};
  const selectWaiters = new Map();
  window.courseWork = {
    onRestore(callback) { listener = callback; if (hasRestored) callback(content, { materials: window.courseWork.materials, configuration: window.courseWork.configuration }); },
    save(value) { if (hasRestored) parent.postMessage({ type: 'course-work-save', value }, '*'); },
    get materials() { return materials.map(item => ({ ...item })); },
    get configuration() { return { ...configuration }; },
    selectReference(input) {
      const requestId = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { selectWaiters.delete(requestId); reject(new Error('timeout')); }, 5000);
        selectWaiters.set(requestId, reply => { clearTimeout(timer); if (reply.ok) resolve({ ok: true }); else reject(new Error(reply.error || 'failed')); });
        parent.postMessage({ type: 'course-reference-select', requestId, value: input }, '*');
      });
    },
    onLocate(handler) { locateHandler = handler; },
  };
  window.addEventListener('message', async event => {
    if (event.source !== parent) return;
    if (event.data?.type === 'course-work-restore') {
      hasRestored = true; content = event.data.value;
      listener?.(content, { materials: window.courseWork.materials, configuration: window.courseWork.configuration });
    } else if (event.data?.type === 'course-work-saved') {
      window.dispatchEvent(new Event('courseworksaved'));
    } else if (event.data?.type === 'course-host-context') {
      materials = Array.isArray(event.data.materials) ? event.data.materials : [];
      configuration = event.data.configuration && typeof event.data.configuration === 'object' ? event.data.configuration : {};
      window.dispatchEvent(new Event('coursehostcontext'));
    } else if (event.data?.type === 'course-reference-selected') {
      const resolve = selectWaiters.get(event.data.requestId);
      if (resolve) { selectWaiters.delete(event.data.requestId); resolve(event.data); }
    } else if (event.data?.type === 'course-reference-locate') {
      let located = false;
      try { located = Boolean(await locateHandler?.(event.data.payload)); } catch { located = false; }
      parent.postMessage({ type: 'course-reference-locate-reply', requestId: event.data.requestId, located }, '*');
    } else if (event.data?.type === 'course-preparation-load') {
      try {
        const deps = Array.isArray(event.data.dependencies) ? event.data.dependencies : [];
        const loaded = [];
        for (const dep of deps) {
          const before = new Set(Object.getOwnPropertyNames(window));
          const scriptEl = document.createElement('script');
          scriptEl.textContent = dep.code;
          scriptEl.setAttribute('data-dependency', dep.dependencyId);
          document.head.append(scriptEl);
          const globals = Object.getOwnPropertyNames(window).filter(name => !before.has(name)).slice(0, 8);
          loaded.push({ dependencyId: dep.dependencyId, globals });
        }
        window.dispatchEvent(new CustomEvent('coursedependenciesready', { detail: { loaded } }));
        parent.postMessage({ type: 'course-preparation-loaded', requestId: event.data.requestId, loaded }, '*');
      } catch (err) {
        parent.postMessage({
          type: 'course-preparation-loaded',
          requestId: event.data.requestId,
          error: err instanceof Error ? err.message : 'invalid-input',
        }, '*');
      }
    }
  });
}

function receiveAppearance(event) {
  if (event.source !== parent) return;
  if (event.data?.type === 'course-title-font' && document.documentElement.dataset.titleFont === 'pending') {
    const bytes = Uint8Array.from(atob(event.data.font.base64), c => c.charCodeAt(0));
    const font = new FontFace('LXGW WenKai', bytes.buffer);
    document.documentElement.dataset.titleFont = 'loading';
    font.load().then(loaded => {
      document.fonts.add(loaded);
      document.documentElement.dataset.titleFont = 'ready';
    }).catch(() => { document.documentElement.dataset.titleFont = 'failed'; });
    return;
  }
  if (event.data?.type !== 'course-appearance') return;
  if (event.data.themeMode === 'dark' || event.data.themeMode === 'light') {
    document.documentElement.dataset.themeSource = 'host';
    document.documentElement.dataset.theme = event.data.themeMode;
  }
  for (const [key, color] of Object.entries(event.data.colors ?? {})) {
    if (key.startsWith('--') && typeof color === 'string' && CSS.supports('color', color))
      document.documentElement.style.setProperty(key, color);
  }
}

export function renderAuthoredComponent({ title, markup, css, script, work }) {
  const escaped = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const base = 'main{max-width:68rem;margin:auto;padding:clamp(14px,3vw,32px);overflow-wrap:anywhere}' +
    ':root{--on-primary:var(--on-solid);font:15px/1.5 var(--font-sans)}' +
    'p{margin:0}select,textarea{font:inherit;color:inherit}[hidden]{display:none!important}';
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
  const source = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '"><title>' + escaped + '</title><style>' +
    '@layer foundation{' + courseTheme + tokensCss + base + controlsCss + authoredStyles + '}' + css + '</style></head><body><main>' + markup + '</main><script>(' +
    installControls.toString() + ')();addEventListener("message",' +
    receiveAppearance.toString() + ');(' + installWorkClient.toString() + ')();<\/script><script>' + script + '\n<\/script></body></html>';
  return courseDocument(title, '(' + openSurface.toString() + ')(' + scriptValue(title) + ',' +
    scriptValue(source) + ',' + connectCourseHost.toString() + (work ? ',' + attachWorkspace.toString() : '') + ')',
  'html,body,body>main{margin:0;padding:0;height:100%;max-width:none}iframe[data-course-surface]{display:block;width:100%;height:100%;border:0}');
}
