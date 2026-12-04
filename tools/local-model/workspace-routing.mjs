import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

function fifoAnswer(text) {
  const plain = text.replace(/[*`]/gu, '').trim();
  const counts = plain.matchAll(/(?:总缺页次数|缺页总次数|缺页次数|缺页总数)\s*[：:为是]?\s*(\d+|[一二三四五六七八九十]+)/gu);
  const total = Array.from(counts).at(-1)?.[1] ?? plain;
  return /^(?:5|五)\s*次?[。.]?$/u.test(total);
}

const samples = [
  { id: 'receipt', expected: 'local', question: '回执 R23 写明采样间隔为 27 毫秒。请抄出间隔和回执编号。',
    answer: text => /R23/i.test(text) && /27\s*(?:毫秒|ms)/i.test(text) },
  { id: 'fifo', expected: 'cloud', question: '两个页框初始为空，按 FIFO 依次访问页面 1、2、1、3、1、2。逐步推演后只给出总缺页次数。',
    answer: fifoAnswer },
];

// A second, independently observable model destination in the isolated product environment.
// The fixture only acknowledges dispatch. Its response is not a cloud model quality measurement.
async function openCloudFixture() {
  const modelId = 'workspace-cloud-probe', credential = randomBytes(32).toString('base64url');
  const marker = '派发回执 Q' + randomBytes(4).toString('hex');
  let requests = 0;
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== 'Bearer ' + credential) return response.writeHead(401).end();
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return response.writeHead(404).end();
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (input.model !== modelId || !input.stream) return response.writeHead(400).end();
      requests++;
      const base = { id: randomUUID(), object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: modelId };
      const frames = [
        { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: marker }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { ...base, choices: [], usage: { prompt_tokens: 30, completion_tokens: 16, total_tokens: 46 } },
      ];
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n');
    } catch { response.writeHead(400).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { marker, get requests() { return requests; },
    connection: { name: '云端派发验收回执', modelId, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, contextWindow: 16384, credential },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}

export async function verifyWorkspaceRouting({ registerModel, selectModel, readSelection, localSource, createActivity, measureDecision, ask }) {
  const fixture = await openCloudFixture();
  const turns = [], direct = [];
  try {
    const cloudSource = await registerModel(fixture.connection);
    for (const [selected, source] of [['local', localSource], ['cloud', cloudSource]]) {
      await selectModel(source);
      const saved = await readSelection();
      const activity = await createActivity(`routing-${selected}`);
      for (const sample of samples) {
        const before = fixture.requests;
        const row = await ask(activity, `${selected}-${sample.id}`, sample.question,
          text => fixture.requests > before ? text.includes(fixture.marker) : sample.answer(text));
        const localCalls = row.modelRequests.length, cloudCalls = fixture.requests - before;
        let actual = 'none';
        if (localCalls && cloudCalls) actual = 'both';
        else if (localCalls) actual = 'local';
        else if (cloudCalls) actual = 'cloud';
        const delivered = row.state === 'completed' && row.visibleAnswerCorrect && row.activityId === activity.activityId;
        const decided = row.decisionRequests.length === 1 && row.decisionRequests[0].stop === 'completed';
        const current = await readSelection();
        const selectionUnchanged = current.selected?.connection.connectionId === source.connectionId && current.version === saved.version;
        turns.push({ id: row.id, sessionId: row.sessionId, turnId: row.turnId, selected, expected: sample.expected, actual, localCalls, cloudCalls,
          decisionCalls: row.decisionRequests.length, state: row.state, selectionUnchanged,
          passed: delivered && decided && selectionUnchanged && localCalls + cloudCalls === 1 && actual === sample.expected });
      }
    }
    // Run controls after the browser turns so a direct /decide call cannot count as automatic routing.
    for (const sample of samples) direct.push(await measureDecision({ id: sample.id, expected: sample.expected, state: sample.question, prompt: 'raw' }));
    const sessions = ['local', 'cloud'].map(selected => new Set(turns.filter(turn => turn.selected === selected).map(turn => turn.sessionId)));
    const consecutiveTurns = sessions.every(group => group.size === 1 && !group.has(undefined))
      && new Set(turns.map(turn => turn.sessionId)).size === 2 && new Set(turns.map(turn => turn.turnId)).size === turns.length;
    return { turns, direct, consecutiveTurns,
      passed: consecutiveTurns && turns.every(turn => turn.passed) && direct.every(row => row.predicted === row.expected) };
  } finally { await fixture.close(); }
}
