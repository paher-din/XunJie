import { connectCourseHost, courseDocument, scriptValue } from './document.mjs';
import { courseTheme } from './styles.mjs';

// Only this shell speaks to the course host. The authored page always runs in an opaque
// child frame, including when the exported file is opened directly from disk.
function openSurface(title, source, connect, attachWork) {
  const surface = document.createElement('iframe');
  surface.setAttribute('data-course-surface', '');
  surface.setAttribute('sandbox', 'allow-scripts');
  surface.referrerPolicy = 'no-referrer';
  surface.title = title;
  function syncTheme() {
    const style = document.documentElement.style;
    const colors = Object.fromEntries(Array.from(style).filter(key => key.startsWith('--'))
      .map(key => [key, style.getPropertyValue(key)]));
    surface.contentWindow?.postMessage({ type: 'course-appearance', colors }, '*');
  }
  surface.addEventListener('load', syncTheme);
  surface.srcdoc = source;
  document.querySelector('main').append(surface);
  const work = attachWork?.(surface);
  connect(readOnly => {
    surface.inert = readOnly || !!(work && !work.ready);
    if (work) work.readOnly = readOnly;
    if (readOnly) surface.blur();
    syncTheme();
  }, work?.open);
}

// The authored frame only exchanges its own semantic snapshot. The host owns the
// instance identity, version checks, write receipts and conflict handling.
function attachWorkspace(surface) {
  let owner, restored, contentId, pending, saving = false, failed = false;
  const session = { ready: false, readOnly: true, open: async api => {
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
  let listener, hasRestored = false, content;
  window.courseWork = {
    onRestore(callback) { listener = callback; if (hasRestored) callback(content); },
    save(value) { if (hasRestored) parent.postMessage({ type: 'course-work-save', value }, '*'); },
  };
  window.addEventListener('message', event => {
    if (event.source !== parent) return;
    if (event.data?.type === 'course-work-restore') {
      hasRestored = true; content = event.data.value; listener?.(content);
    } else if (event.data?.type === 'course-work-saved') window.dispatchEvent(new Event('courseworksaved'));
  });
}

function receiveAppearance(event) {
  if (event.source !== parent || event.data?.type !== 'course-appearance') return;
  for (const [key, color] of Object.entries(event.data.colors)) {
    if (key.startsWith('--') && typeof color === 'string' && CSS.supports('color', color))
      document.documentElement.style.setProperty(key, color);
  }
}

export function renderAuthoredComponent({ title, markup, css, script, work }) {
  const escaped = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const base = 'main{max-width:68rem;margin:auto;padding:clamp(14px,3vw,32px);overflow-wrap:anywhere}' +
    'h1,h2,h3,p{margin:0}h1,h2{font-family:"LXGW WenKai","STKaiti","KaiTi",Georgia,serif}' +
    'button,input,select,textarea{font:inherit;color:inherit}button{cursor:pointer}' +
    ':focus-visible{outline:2px solid var(--accent-deep);outline-offset:2px}[hidden]{display:none!important}';
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
  const source = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '"><title>' + escaped + '</title><style>' +
    courseTheme + base + css + '</style></head><body><main>' + markup + '</main><script>addEventListener("message",' +
    receiveAppearance.toString() + ');' + (work ? '(' + installWorkClient.toString() + ')();' : '') + '<\/script><script>' + script + '\n<\/script></body></html>';
  return courseDocument(title, '(' + openSurface.toString() + ')(' + scriptValue(title) + ',' +
    scriptValue(source) + ',' + connectCourseHost.toString() + (work ? ',' + attachWorkspace.toString() : '') + ')',
  'html,body,body>main{margin:0;padding:0;height:100%;max-width:none}iframe[data-course-surface]{display:block;width:100%;height:100%;border:0}');
}
