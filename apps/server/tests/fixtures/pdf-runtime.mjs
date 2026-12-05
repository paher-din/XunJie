import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import { openProductRuntime, createProductRuntimeHost, createProductLearningApplication } from '@xunjie/product-runtime';
import { modelMessageImageSchema } from '@xunjie/contracts/model-connections';
import { pdfRegionCopy } from '@xunjie/contracts/question-drafts';
import { fixedPdf } from './pdf-material.mjs';

export function modelReply(protocol, call, text = '只根据已经读取的固定 PDF 第 2 页解释，未读取其他页。') {
  const events = [];
  if (protocol === 'chat-completions') {
    events.push({ id: 'pdf-chat', choices: [{ index: 0, delta: { role: 'assistant', content: call ? '' : text,
      ...(call ? { reasoning_content: '读取固定页图。', tool_calls: [{ index: 0, id: call.id, type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] } : {}) }, finish_reason: null }] },
    { id: 'pdf-chat', choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] },
    { choices: [], usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 } });
  } else if (protocol === 'responses') {
    events.push({ type: 'response.completed', response: { id: 'pdf-response', object: 'response', status: 'completed',
      output: call ? [{ id: 'pdf-function', type: 'function_call', call_id: call.id, name: call.name,
        arguments: JSON.stringify(call.arguments), status: 'completed' }] : [{ id: 'pdf-text', type: 'message', role: 'assistant',
        status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
      usage: { input_tokens: 40, output_tokens: 20, total_tokens: 60 } } });
  } else {
    events.push({ type: 'message_start', message: { id: 'pdf-message', type: 'message', role: 'assistant', model: 'deepseek-flash',
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: call
      ? { type: 'tool_use', id: call.id, name: call.name, input: {} } : { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: call
      ? { type: 'input_json_delta', partial_json: JSON.stringify(call.arguments) } : { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { input_tokens: 40, output_tokens: 20 } }, { type: 'message_stop' });
  }
  return new Response(events.map(event => (protocol === 'messages' ? 'event: ' + event.type + '\n' : '')
    + 'data: ' + JSON.stringify(event) + '\n\n').join('') + (protocol === 'chat-completions' ? 'data: [DONE]\n\n' : ''),
  { headers: { 'content-type': 'text/event-stream' } });
}

export async function pdfRegionReference(api, activityId, document, page, pageNumber) {
  if (!page.image) throw new Error('PDF page image is unavailable');
  const copy = pdfRegionCopy(document.name, pageNumber);
  const value = await api('models/images', { requestId: randomUUID(), imageId: randomUUID(),
    mediaType: 'image/png', dataBase64: page.image.dataBase64, attachmentScope: { kind: 'workspace', activityId } });
  const uploaded = modelMessageImageSchema.parse({ imageId: value.imageId, version: value.version, sha256: value.sha256, name: copy });
  return { referenceId: randomUUID(), source: { kind: 'pdf-region', activityId, documentId: document.documentId,
    page: pageNumber, image: uploaded },
  range: { kind: 'text', start: 0, end: copy.length }, copy, sourceName: copy };
}

async function seedPdfReading(api, pdfBytes) {
  const activity = await api('activities', { requestId: randomUUID(), goal: 'PDF 固定依据', question: '', references: [] });
  const pdfRoute = `pdf/${activity.activityId}`;
  const document = await api(pdfRoute, { requestId: randomUUID(), documentId: randomUUID(), name: 'lesson.pdf', dataBase64: pdfBytes.toString('base64') });
  const reading = await api(pdfRoute + '/read', { requestId: randomUUID(), documentId: document.documentId, pages: [2], region: null });
  const reference = await pdfRegionReference(api, activity.activityId, document, reading.pages[0], 2);
  return { activity, document, reading, reference };
}
/** Seed fixed PDF evidence through the HTTP reader without provisioning an Agent. */
export async function pdfReadingRuntime() {
  const fixture = await pdfRuntime();
  try { return { ...fixture, ...await seedPdfReading(fixture.api, fixedPdf()) }; }
  catch (error) { await fixture.close(); throw error; }
}

/** Only the upstream fetch is controlled; every product owner, HTTP handler and PDF process is real. */
export async function pdfRuntime(answer, protocol = 'chat-completions', pdfBytes = fixedPdf()) {
  assert.ok(process.env.XUNJIE_PRODUCT_POSTGRES_BIN);
  const root = await mkdtemp(join(tmpdir(), 'xj-wp08-218-agent-'));
  const resources = { nodePath: process.execPath, nodeVersion: '24.21.0',
    postgresBin: process.env.XUNJIE_PRODUCT_POSTGRES_BIN, postgresVersion: '18.6',
    webRoot: fileURLToPath(new URL('../../../web/dist-runtime', import.meta.url)),
    windowsPrerequisitePath: fileURLToPath(new URL('../../../../scripts/windows-prereq-prepare.ps1', import.meta.url)) };
  const runtime = openProductRuntime({ root, resources }), payloads = [], transportErrors = [], originalFetch = globalThis.fetch;
  const originalLookup = dns.lookup;
  // Local proxy DNS may return a deliberately prohibited benchmark address. This controlled
  // transport has no upstream socket; provide a public classification at the DNS boundary only.
  dns.lookup = async (hostname, options) => hostname === 'api.deepseek.com'
    ? options?.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 }
    : originalLookup(hostname, options);
  syncBuiltinESMExports();
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === 'api.deepseek.com') {
      try { const payload = JSON.parse(input instanceof Request ? await input.clone().text() : init.body); payloads.push(payload);
      return await answer(payload, payloads.length, protocol); } catch(error) {transportErrors.push(String(error));throw error;}
    }
    return originalFetch(input, init);
  };
  let host;
  try {
    await runtime.install({ profile: 'local' });
    host = await createProductRuntimeHost({ root, createApplication: createProductLearningApplication });
    const request = async (route, body, headers = {}) => {
      const response = await originalFetch(new URL('/api/learning/' + route, host.endpoint), {
        headers: { 'content-type': 'application/json', 'x-xj-space': 'personal', ...headers },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
      return { status: response.status, headers: response.headers, value: await response.json() };
    };
    const api = async (route, body, headers) => {
      const response = await request(route, body, headers);
      assert.equal(response.status, 200, route + ': ' + JSON.stringify(response.value)); return response.value;
    };
    const close = async () => {
      await host.stop(); await runtime.stop(); globalThis.fetch = originalFetch;
      dns.lookup = originalLookup; syncBuiltinESMExports();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    };
    const restart = async () => { await host.stop(); host = await createProductRuntimeHost({ root, createApplication: createProductLearningApplication }); };
    if (!answer) return { root, resources, get endpoint() { return host.endpoint; }, api, request, payloads, restart, close };
    const connectionId = randomUUID(), grantId = randomUUID();
    const connection = await api('models/connections', { requestId: randomUUID(), connectionId, expectedVersion: 0,
      name: 'PDF transport fixture', protocol, baseUrl: 'https://api.deepseek.com/' + (protocol === 'messages' ? 'anthropic' : 'v1'),
      path: protocol === 'messages' ? '/v1/messages' : protocol === 'responses' ? '/responses' : '/chat/completions',
      modelId: 'deepseek-flash', dialect: 'deepseek', parameterMode: 'thinking', enabled: true,
      contextWindow: 262144, maxOutputTokens: 1024, credential: { action: 'replace', value: 'synthetic-pdf-fixture-key' } });
    assert.equal(connection.capabilities.images, 'verified');
    await api('models/grants', { requestId: randomUUID(), grantId, connectionId, owner: 'self' });
    await api('models/selection', { requestId: randomUUID(), expectedVersion: 0, source: { kind: 'personal', connectionId, grantId } });
    const { activity, document, reading, reference } = await seedPdfReading(api, pdfBytes);
    const sessionHeaders = { 'x-xj-agent-contract': '3' };
    const sessionApi = async (route, body) => {
      const response = await request(route, body, sessionHeaders);
      assert.equal(response.status, 200, route + ': ' + JSON.stringify(response.value)); return response.value;
    };
    const session = await sessionApi('agent-sessions/workspace', { activityId: activity.activityId, target: activity.target });
    const receiver = { receiverId: 'teaching-agent:' + session.owner.target.serviceId, kind: 'question', location: 'local' };
    const input = { requestId: randomUUID(), scope: { environmentId: activity.identity.environmentId, spaceId: activity.identity.spaceId,
      principalId: activity.identity.principalId, activityId: activity.activityId }, receiver,
      draft: { token: randomUUID(), question: '先读取固定第2页的页图，再解释电路。', references: [reference], bases: [] }, works: [], evidence: [] };
    const project = snapshot => ({ tools: snapshot.toolCalls.map(call => ({ commandId: call.toolCallId, toolCallId: call.toolCallId,
      name: call.name, state: call.state, input: call.input,
      outcome: call.result?.kind === 'completed' ? (call.result.outcome === 'success' ? 'completed' : 'error')
        : call.result?.kind === 'accepted' ? 'accepted' : call.result?.kind === 'not_started' ? 'not-dispatched'
        : call.result?.kind === 'interrupted' ? 'interrupted' : call.result?.kind === 'outcome_unknown' ? 'outcome-unknown' : 'pending',
      result: call.result?.kind === 'completed' ? (call.result.data ?? { summary: call.result.summary }) : call.result })),
      runs: snapshot.turns.map(turn => ({ runId: turn.turnId, state: turn.state, reason: turn.reason })),
      inputs: snapshot.inputs.map(item => ({ ...item, action: item.input.context?.action })) });
    const snapshot = async turnId => project(await sessionApi(`agent-sessions/${session.sessionId}/snapshots/${turnId}`));
    return { root, resources, runtime, api, request, payloads, activity, document, reading, reference, input, connectionId, grantId, session,
      get endpoint() { return host.endpoint; },
      async send(value = input) {
        const receipt = await sessionApi(`agent-sessions/${session.sessionId}/inputs`, { requestId: value.requestId,
          sessionId: session.sessionId, text: value.draft.question, delivery: 'steering', context: { action: value } });
        return receipt.turnId;
      },
      async completed(turnId) {
        for (let n = 0; n < 250; n++) {
          const value = await sessionApi(`agent-sessions/${session.sessionId}/snapshots/${turnId}`);
          const run = value.turns.find(run => run.turnId === turnId);
          if (run?.state === 'completed') return project(value);
          assert.ok(!['failed', 'stopped', 'interrupted'].includes(run?.state), JSON.stringify({run, sent:payloads.length, transportErrors}));
          await new Promise(resolve => setTimeout(resolve, 80));
        }
        throw new Error('PDF Agent did not complete');
      },
      snapshot, restart, close };
  } catch (error) {
    await host?.stop(); await runtime.stop(); globalThis.fetch = originalFetch;
    dns.lookup = originalLookup; syncBuiltinESMExports();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); throw error;
  }
}
