import { styles } from './styles.mjs';

export const scriptValue = value => JSON.stringify(value).replaceAll('<', '\\u003c');

// Embedded by value in offline documents. All model-authored content stays in data arguments.
export function connectCourseHost(setReadOnly, onWork, onContext) {
  let connected = false;
  window.addEventListener('message', event => {
    const init = event.data, port = event.ports[0];
    if (connected || event.source !== parent || !port || init?.method !== 'host.initialize' || init.hostApiVersion !== 1) return;
    connected = true;
    const pending = new Map();
    function request(method, payload) {
      const messageId = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        pending.set(messageId, { resolve, reject });
        port.postMessage({ method, hostApiVersion: 1, connectionId: init.connectionId, instanceId: init.instanceId, messageId, payload });
      });
    }
    function apply(message) {
      if (message?.method !== 'host.initialize' || message.connectionId !== init.connectionId || message.instanceId !== init.instanceId) return;
      const theme = message.payload?.theme ?? {};
      if (theme['theme-mode'] === 'dark' || theme['theme-mode'] === 'light') {
        document.documentElement.dataset.theme = theme['theme-mode'];
      }
      for (const key of ['canvas','ink','ink-soft','muted','line','line-strong','hover','chip','primary','on-solid','accent-deep','accent','raised','faint','focus-ring']) {
        if (typeof theme[key] === 'string' && CSS.supports('color', theme[key])) document.documentElement.style.setProperty('--' + key, theme[key]);
      }
      const readOnly = message.payload?.readOnly === true;
      setReadOnly(readOnly);
      const update = typeof onContext === 'function' ? onContext : onContext?.onUpdate;
      update?.({
        readOnly,
        titleFont: message.payload?.titleFont,
        materials: Array.isArray(message.payload?.materials) ? message.payload.materials : [],
        configuration: message.payload?.binding?.configuration ?? {},
        selectReference: payload => request('reference.select', payload),
      });
    }
    apply(init);
    port.onmessage = event => {
      const reply = event.data;
      if (reply?.connectionId !== init.connectionId || reply.instanceId !== init.instanceId) return;
      if (reply?.preparationProtocolVersion === 1 && !reply.replyTo) {
        const handlePrep = typeof onContext === 'object' ? onContext?.onPreparation : undefined;
        Promise.resolve(handlePrep ? handlePrep(reply, init.payload?.binding?.definition?.manifest) : { error: { code: 'unsupported-version' } }).then(
          res => port.postMessage({
            preparationProtocolVersion: 1,
            connectionId: init.connectionId,
            instanceId: init.instanceId,
            replyTo: reply.messageId,
            ...(res?.error ? { error: res.error } : { observation: res?.observation ?? res }),
          }),
          err => port.postMessage({
            preparationProtocolVersion: 1,
            connectionId: init.connectionId,
            instanceId: init.instanceId,
            replyTo: reply.messageId,
            error: { code: err instanceof Error ? err.message : 'invalid-input' },
          }),
        );
        return;
      }
      if (!reply.replyTo) {
        if (reply.method === 'reference.locate') {
          const locate = typeof onContext === 'object' ? onContext?.onLocate : undefined;
          Promise.resolve(locate ? locate(reply.payload) : false).then(
            located => port.postMessage({ hostApiVersion: 1, connectionId: init.connectionId, instanceId: init.instanceId,
              messageId: crypto.randomUUID(), replyTo: reply.messageId, method: 'reference.locate', payload: { located: located === true } }),
            () => port.postMessage({ hostApiVersion: 1, connectionId: init.connectionId, instanceId: init.instanceId,
              messageId: crypto.randomUUID(), replyTo: reply.messageId, method: 'reference.locate', payload: { located: false } })
          );
          return;
        }
        apply(reply);
        return;
      }
      const waiter = pending.get(reply.replyTo);
      if (!waiter) return;
      pending.delete(reply.replyTo);
      if (reply.error) waiter.reject(new Error(reply.error.code)); else waiter.resolve(reply.payload);
    };
    port.postMessage({ method:'component.ready', hostApiVersion:1, connectionId:init.connectionId,
      instanceId:init.instanceId, messageId:crypto.randomUUID(), payload:{} });
    if (onWork && init.payload?.binding?.definition?.manifest?.requiredCapabilities?.includes('workspace.read')) {
      onWork({
        read: () => request('workspace.read', {}),
        write: (expectedContentId, content) => request('workspace.change',
          { operationId: crypto.randomUUID(), expectedContentId, contentId: crypto.randomUUID(), content }),
        selectReference: payload => request('reference.select', payload),
      });
    }
  });
}

export function courseDocument(title, script, extraStyles = '') {
  const safeTitle = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<title>' + safeTitle + '</title><style>' + styles + extraStyles + '</style></head><body><main></main><script>' + script + '</script></body></html>';
}
