import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createProductLearningApplication, createProductRuntimeHost, openProductRuntime, resolveCredential } from '@xunjie/product-runtime';
import { fixedPdf } from '../../apps/server/tests/fixtures/pdf-material.mjs';
import { cases as mainCases, courseRequirements as mainRequirements, freshCourseRequirements, freshHoldout, limits, model } from './cases.mjs';
import { observe, score, syntheticResponse } from './witness.mjs';

const { values: args } = parseArgs({ options: {
  arm: { type: 'string' }, revision: { type: 'string' }, mode: { type: 'string' }, repetition: { type: 'string', default: '1' },
  out: { type: 'string' }, 'credentials-file': { type: 'string' }, 'credential-runtime': { type: 'string' },
  case: { type: 'string', multiple: true }, dataset: { type: 'boolean' }, 'fresh-holdout': { type: 'boolean' },
  protocol: { type: 'string', default: 'chat-completions' },
} });
const hash = text => createHash('sha256').update(text).digest('hex');
const cases = args['fresh-holdout'] ? freshHoldout : mainCases;
const courseRequirements = args['fresh-holdout'] ? freshCourseRequirements : mainRequirements;
const dataset = { version: 1, cases, courseRequirements };
dataset.digest = hash(JSON.stringify(dataset));
class EvalError extends Error {}
const requireCondition = (value, message) => { if (!value) throw new EvalError(message); };
const terminal = new Set(['completed', 'failed', 'interrupted', 'stopped']);
const realEndpoints = {
  'chat-completions': 'https://api.deepseek.com/v1/chat/completions',
  messages: 'https://api.deepseek.com/anthropic/v1/messages',
  responses: 'https://api.deepseek.com/v1/responses',
};
const rawFetch = globalThis.fetch;

async function credential() {
  if (args.mode === 'fixture') return 'synthetic-eval-credential';
  if (process.env.DEEPSEEK_API_KEY?.trim()) return process.env.DEEPSEEK_API_KEY.trim();
  if (args['credential-runtime']) {
    // The source must already be running. Read only a connection already bound to the official provider.
    const source = new URL(args['credential-runtime']);
    requireCondition(source.protocol === 'http:' && source.hostname === '127.0.0.1', 'Credential source must be a local product endpoint.');
    const api = client(source.origin, { 'x-xj-space': 'personal' });
    const connections = await api('models/connections');
    const match = connections.find(item => item.hasCredential && item.enabled && item.dialect === 'deepseek'
      && ['https://api.deepseek.com', 'https://api.deepseek.com/v1', 'https://api.deepseek.com/anthropic'].includes(item.baseUrl.replace(/\/$/, '')));
    requireCondition(match, 'No enabled official DeepSeek connection with a credential on the local product endpoint.');
    return (await api('models/connections/' + match.connectionId + '/credential', { version: match.version })).value;
  }
  if (!args['credentials-file']) throw new EvalError('Set DEEPSEEK_API_KEY, --credentials-file or --credential-runtime for a live run.');
  const source = (await readFile(resolve(args['credentials-file']), 'utf8')).replace(/^\uFEFF/, '');
  const key = source.trimStart().startsWith('{')
    ? JSON.parse(source).providers?.find(provider => /deepseek/i.test(provider.preset ?? provider.name ?? '') && provider.key)?.key
    : /^\s*(?:export\s+)?DEEPSEEK_API_KEY\s*[:=]\s*["']?([^\s"']+)/m.exec(source)?.[1];
  requireCondition(key, 'The provided file has no DeepSeek credential.');
  return key;
}

function client(endpoint, extraHeaders = {}) {
  return async (route, body, headers = {}) => {
    const response = await rawFetch(new URL('/api/learning/' + route, endpoint), {
      headers: { 'content-type': 'application/json', 'x-xj-agent-contract': '3', ...extraHeaders, ...headers },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000),
    });
    const value = await response.json().catch(() => null);
    if (!response.ok) {
      const code = typeof value?.error === 'string' && /^[a-z-]+$/.test(value.error) ? value.error : 'error';
      throw new EvalError('Product API ' + route.replace(/[a-f0-9-]{36}/g, ':id') + ' ' + response.status + ' ' + code);
    }
    if (route === 'login') return { value, cookie: response.headers.get('set-cookie')?.split(';')[0] };
    return value;
  };
}

function modelInput(connectionId, url, key, overrides = {}) {
  const path = { 'chat-completions': '/chat/completions', messages: '/v1/messages', responses: '/responses' }[args.protocol];
  return { requestId: randomUUID(), connectionId, expectedVersion: 0, name: 'Synthetic context evaluation',
    protocol: args.protocol, baseUrl: url.href.slice(0, -path.length), path, modelId: model,
    dialect: args.mode === 'live' ? 'deepseek' : 'standard', parameterMode: 'plain', enabled: true,
    contextWindow: limits.contextWindow, maxOutputTokens: limits.maxOutputTokens,
    credential: { action: 'replace', value: key }, ...overrides };
}

async function prepareTeacher(root, endpoint, config) {
  const bare = client(endpoint);
  const admin = client(endpoint, { authorization: 'Bearer ' + await resolveCredential(root, 'control') });
  const courseId = randomUUID(), taskId = randomUUID(), releaseId = randomUUID();
  await admin('manage/course-import', { formatVersion: 1, requestId: randomUUID(),
    course: { courseId, name: '合成数字逻辑课程' },
    task: { taskId, title: '边沿检测验收', summary: '核对一个固定的合成任务。' },
    release: { releaseId, objectives: ['测量并记录边沿'], requirements: courseRequirements, materials: [], starterWorks: [], capabilities: [],
      helpPolicy: { version: 1, questions: 'allowed', scope: 'course' } }, resources: [] });
  const loginName = 'context-eval-teacher', password = randomUUID();
  const member = await admin('manage/members', { requestId: randomUUID(), loginName, password });
  await admin('manage/member-permissions', { requestId: randomUUID(), principalId: member.principalId, permission: 'course.manage', enabled: true });
  await admin('manage/course-teaching-roster', { requestId: randomUUID(), courseId, teacherId: member.principalId, studentIds: [], active: true });
  await writeFile(join(root, 'teacher-chat.json'), JSON.stringify({
    grants: [{ spaceId: member.spaceId, principalId: member.principalId, courseId }],
  }), { mode: 0o600 });
  const login = await bare('login', { loginName, password });
  const api = client(endpoint, { cookie: login.cookie, 'x-xj-space': 'school', 'x-xj-teacher-agent': '1' });
  await api('models/connections', config);
  await api('models/teacher-selection', { requestId: randomUUID(), expectedVersion: 0,
    source: { kind: 'personal', connectionId: config.connectionId, owner: 'self' } });
  return { api, courseId, taskId, releaseId };
}

async function createWorkspace(api, title) {
  const activity = await api('activities', { requestId: randomUUID(), goal: title, question: '', references: [] });
  const session = await api('agent-sessions/workspace', { activityId: activity.activityId, target: activity.target });
  return { activity, session };
}

async function workContext(api, context, text, file) {
  const { activity, session } = context;
  const { environmentId, spaceId, principalId } = activity.identity;
  const references = file ? [{ referenceId: randomUUID(), sourceName: file.name, copy: file.value,
    source: { kind: 'work', objectId: file.objectId, contentId: file.contentId },
    range: { kind: 'code', start: 0, end: file.value.length } }] : [];
  return { action: { requestId: randomUUID(), scope: { environmentId, spaceId, principalId, activityId: activity.activityId },
    receiver: { receiverId: 'teaching-agent:' + session.owner.target.serviceId, location: 'local', kind: 'question' },
    draft: { token: randomUUID(), question: text, references, bases: [] }, works: file ? [file] : [], evidence: [] } };
}

async function ask(api, session, text, context, witness) {
  const path = 'agent-sessions/' + session.sessionId;
  const from = witness.requests.length, started = performance.now();
  const { turnId } = await api(path + '/inputs', { requestId: randomUUID(), sessionId: session.sessionId, text, context });
  const deadline = Date.now() + limits.turnTimeoutMs;
  while (Date.now() < deadline) {
    const conversation = await api(path + '/conversation');
    const turn = conversation.turns.find(item => item.turnId === turnId);
    if (turn && terminal.has(turn.state)) {
      const messages = conversation.messages.filter(item => item.role === 'assistant' && item.turnId === turnId);
      const final = messages.at(-1);
      const user = conversation.messages.find(item => item.role === 'user' && item.turnId === turnId);
      const toolCalls = conversation.tools.filter(item => item.turnId === turnId);
      return { turnId, sessionId: session.sessionId, elapsedMs: Math.round(performance.now() - started),
        state: turn.state, reason: turn.reason, answer: final?.text ?? '', citations: conversation.citations ?? [],
        userMessageId: user?.messageId, toolCalls: toolCalls.map(item => ({ name: item.toolName ?? item.name, state: item.state, outcome: item.outcome })),
        requests: witness.requests.slice(from) };
    }
    await sleep(120);
  }
  await api(path + '/runs/' + turnId + '/stop', { requestId: randomUUID() }).catch(() => {});
  return { turnId, sessionId: session.sessionId, elapsedMs: Math.round(performance.now() - started),
    state: 'timeout', answer: '', citations: [], toolCalls: [], requests: witness.requests.slice(from) };
}

async function runCase(test, api, teacher, witness) {
  const { fixture } = test;
  const workspace = test.scene === 'workspace-assistant' ? await createWorkspace(api, test.id) : null;
  const isTeacher = test.scene === 'teacher-assistant';
  const session = workspace?.session ?? await (isTeacher ? teacher.api : api)('agent-sessions', {
    requestId: randomUUID(), sessionId: randomUUID(), scenario: test.scene, title: test.id,
    ...(isTeacher ? { courseId: teacher.courseId } : {}),
  });
  const path = 'agent-sessions/' + session.sessionId;
  let context = {}, historySeed;
  if (fixture.kind === 'pdf') {
    const doc = await api(path + '/pdf', { requestId: randomUUID(), documentId: randomUUID(),
      // Keep the longest synthetic fact inside the fixed 300-point page; equal-length
      // font substitution preserves the independently generated PDF's xref offsets.
      name: fixture.name, dataBase64: Buffer.from(fixedPdf(fixture.fact).toString('utf8').replace('/F1 18 Tf', '/F1 06 Tf')).toString('base64') });
    requireCondition(doc.state === 'ready', 'Synthetic PDF could not be opened.');
    witness.pdf = { documentId: doc.documentId, sha256: doc.sha256 };
    context = { materials: [{ kind: 'pdf', scope: { kind: 'session', sessionId: session.sessionId },
      objectId: doc.documentId, requestId: doc.requestId, version: doc.sha256, sha256: doc.sha256 }],
      attachmentNames: [{ requestId: doc.requestId, name: doc.name }] };
  } else if (fixture.kind === 'history') {
    const source = await createWorkspace(api, fixture.title);
    witness.seeding = true;
    historySeed = await ask(api, source.session, fixture.quote, await workContext(api, source, fixture.quote), witness);
    witness.seeding = false;
    requireCondition(historySeed.state === 'completed' && historySeed.userMessageId, 'Synthetic workspace history seed did not settle.');
    witness.historyMessageId = historySeed.userMessageId;
    const previousEmbeds = witness.embeds;
    await api('agent-sessions/' + source.session.sessionId + '/leave', {});
    const embedDeadline = Date.now() + 12000;
    while (witness.embeds <= previousEmbeds && Date.now() < embedDeadline) await sleep(100);
    requireCondition(witness.embeds > previousEmbeds, 'Synthetic workspace history seed was not indexed.');
  } else if (fixture.kind === 'course') {
    context = { teacherTarget: { kind: 'release', taskId: teacher.taskId, releaseId: teacher.releaseId } };
    witness.course = teacher;
  }
  const turns = [];
  const objectId = randomUUID();
  for (const [index, text] of test.turns.entries()) {
    let file;
    if (fixture.kind === 'work') {
      file = { objectId, contentId: randomUUID(), name: fixture.name, kind: 'code', encoding: 'utf8',
        mediaType: 'text/plain', value: index === 0 ? fixture.before : fixture.after };
      await api('workspaces/' + workspace.activity.activityId, { requestId: randomUUID(), baseRevision: index, files: [file] });
    }
    const input = workspace ? await workContext(api, workspace, text, file) : context;
    const result = await ask(isTeacher ? teacher.api : api, session, text, input, witness);
    turns.push(result);
    if (result.state !== 'completed') break;
  }
  return { id: test.id, scene: test.scene, split: test.split, turns, historySeed,
    checks: score(test, turns, witness), modelRequests: witness.requests.length, requestCapReached: witness.blocked };
}

async function run() {
  requireCondition(['A', 'B'].includes(args.arm) && /^[\da-f]{7,40}$/.test(args.revision ?? '')
    && ['live', 'fixture'].includes(args.mode) && args.out, 'Use --arm A|B --revision git-id --mode live|fixture --out report.json.');
  requireCondition(args.arm !== 'A' || ('0fffd7a539ead52bf5575e506d6614be5961fa95'.startsWith(args.revision)
    && process.env.XUNJIE_CONTEXT_LAZY_CAPABILITIES !== '1'), 'A is 0fffd7a5 with lazy capabilities disabled.');
  requireCondition(process.env.XUNJIE_PRODUCT_POSTGRES_BIN, 'Set XUNJIE_PRODUCT_POSTGRES_BIN to native PostgreSQL 18.6 bin.');
  requireCondition(Object.hasOwn(realEndpoints, args.protocol), 'Expected chat-completions, messages or responses.');
  const selected = cases.filter(test => !args.case?.length || args.case.includes(test.id));
  requireCondition(selected.length && (!args.case || new Set(args.case).size === selected.length), 'One or more unknown case IDs.');
  const key = await credential();
  const wireUrl = new URL(realEndpoints[args.protocol]);
  if (args.mode === 'fixture') { wireUrl.protocol = 'http:'; wireUrl.host = '127.0.0.1:23191'; }
  const embeddingUrl = 'http://127.0.0.1:23191/v1/xunjie';
  const temporary = await mkdtemp(join(tmpdir(), 'xj-context-eval-'));
  const root = join(temporary, 'runtime');
  const webRoot = join(temporary, 'web');
  const runtime = openProductRuntime({ root, resources: {
    nodePath: process.execPath, nodeVersion: process.versions.node, postgresVersion: '18.6',
    postgresBin: process.env.XUNJIE_PRODUCT_POSTGRES_BIN, webRoot,
    windowsPrerequisitePath: resolve('scripts/windows-prereq-prepare.ps1'),
  } });
  const report = { arm: args.arm, variant: args.arm === 'B' && process.env.XUNJIE_CONTEXT_LAZY_CAPABILITIES === '1' ? 'B-lazy' : args.arm,
    repetition: Number(args.repetition), revision: args.revision, mode: args.mode, model, protocol: args.protocol,
    lazyCapabilities: process.env.XUNJIE_CONTEXT_LAZY_CAPABILITIES === '1', limits, datasetDigest: dataset.digest,
    methodologyDigest: hash(await Promise.all(['run.mjs', 'cases.mjs', 'witness.mjs']
      .map(file => readFile(new URL(file, import.meta.url), 'utf8'))).then(files => files.join('\n'))),
    project: process.env.PHOENIX_PROJECT ?? null, startedAt: new Date().toISOString(), cases: [] };
  const out = resolve(args.out);
  async function publish() {
    await mkdir(dirname(out), { recursive: true });
    const staging = out + '.' + randomUUID() + '.tmp';
    await writeFile(staging, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    await rename(staging, out);
  }
  let witness, host, installed = false;
  const historyVectors = new Map();
  globalThis.fetch = async (input, init) => {
    const candidate = input instanceof Request ? input.url : String(input);
    if (candidate !== wireUrl.href && candidate !== embeddingUrl + '/embed') return rawFetch(input, init);
    const request = new Request(input, init);
    const body = await request.clone().text();
    const payload = JSON.parse(body);
    if (candidate !== wireUrl.href) {
      if (witness) witness.embeds++;
      const topics = [...historyVectors.keys()];
      const hit = topics.find(topic => payload.text.includes(topic));
      const vector = Array(1024).fill(0);
      vector[hit ? historyVectors.get(hit) : 0] = 1;
      const body = JSON.stringify({ modelId: 'wepocketmodel-4b', vector });
      return new Response(body, { headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } });
    }
    if (!witness || witness.requests.length >= limits.maxModelRequestsPerCase) {
      if (witness) witness.blocked = true;
      return Response.json({ error: { message: 'evaluation request cap' } }, { status: 400 });
    }
    const fact = observe(payload, witness, args.protocol, body);
    witness.requests.push(fact);
    const requestedAt = performance.now();
    const response = args.mode === 'fixture'
      ? syntheticResponse(payload, witness, args.protocol)
      : await rawFetch(request, { redirect: 'error' });
    fact.httpStatus = response.status;
    if (response.ok && args.mode === 'live') {
      const started = performance.now();
      witness.usage.push(response.clone().text().then(raw => {
        fact.streamElapsedMs = Math.round(performance.now() - started);
        fact.elapsedMs = Math.round(performance.now() - requestedAt);
        for (const line of raw.split(/\r?\n/)) {
          if (!line.startsWith('data: ')) continue;
          let frame;
          try { frame = JSON.parse(line.slice(6)); } catch { continue; }
          const usage = frame.usage ?? frame.message?.usage ?? frame.response?.usage;
          if (!usage) continue;
          fact.usage = { ...fact.usage,
            inputTokenSemantics: args.protocol === 'messages' ? 'uncached-input-excludes-cache-read-and-creation' : 'total-input-includes-cached',
            ...Number.isInteger(usage.input_tokens ?? usage.prompt_tokens) && { inputTokens: usage.input_tokens ?? usage.prompt_tokens },
            ...Number.isInteger(usage.output_tokens ?? usage.completion_tokens) && { outputTokens: usage.output_tokens ?? usage.completion_tokens },
            ...Number.isInteger(usage.prompt_cache_hit_tokens ?? usage.cache_read_input_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens) &&
              { cachedInputTokens: usage.prompt_cache_hit_tokens ?? usage.cache_read_input_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens },
            ...Number.isInteger(usage.cache_creation_input_tokens) && { cacheCreationInputTokens: usage.cache_creation_input_tokens },
          };
        }
      }, () => {}));
    }
    return response;
  };

  try {
    await mkdir(webRoot);
    await writeFile(join(webRoot, 'index.html'), '<!doctype html><title>XunJie headless evaluation fixture</title>');
    await runtime.install({ profile: 'local' });
    installed = true;
    host = await createProductRuntimeHost({ root, headless: true, createApplication: createProductLearningApplication });
    const api = client(host.endpoint, { 'x-xj-space': 'personal' });
    const connectionId = randomUUID();
    await api('models/connections', modelInput(connectionId, wireUrl, key));
    await api('models/selection', { requestId: randomUUID(), expectedVersion: 0,
      source: { kind: 'personal', connectionId, owner: 'self' } });
    if (selected.some(test => test.fixture.kind === 'history')) {
      for (const [index, test] of cases.filter(test => test.fixture.kind === 'history').entries()) {
        historyVectors.set(test.fixture.topic, index + 1);
      }
      await api('models/connections', modelInput(randomUUID(), new URL(embeddingUrl), 'synthetic-embedding-key',
        { modelId: 'wepocketmodel-4b', protocol: 'chat-completions', baseUrl: embeddingUrl, path: '/chat/completions', dialect: 'standard' }));
    }
    let teacher, teacherError;
    if (selected.some(test => test.scene === 'teacher-assistant')) {
      try { teacher = await prepareTeacher(root, host.endpoint, modelInput(randomUUID(), wireUrl, key)); }
      catch (error) { teacherError = error instanceof EvalError ? error.message : 'Teacher fixture setup failed.'; }
    }
    for (const test of selected) {
      witness = { test, requests: [], usage: [], embeds: 0, blocked: false };
      const startedAt = new Date().toISOString();
      let result;
      try {
        if (test.scene === 'teacher-assistant' && teacherError) throw new EvalError(teacherError);
        result = await runCase(test, api, teacher, witness);
      } catch (error) {
        result = { id: test.id, scene: test.scene, split: test.split, turns: [], checks: {}, executionError:
          error instanceof EvalError ? error.message : 'Case failed during product fixture or evidence collection.',
          modelRequests: witness.requests.length, requests: witness.requests };
      }
      await Promise.all(witness.usage);
      result.startedAt = startedAt;
      result.finishedAt = new Date().toISOString();
      report.cases.push(result);
      console.log(test.id, result.executionError ?? result.turns.map(turn => turn.state).join(','), result.checks.pass ?? 'unscored', result.modelRequests);
      await publish();
    }
  } finally {
    globalThis.fetch = rawFetch;
    try {
      await host?.stop();
      if (installed) await runtime.stop();
    } finally {
      await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  report.finishedAt = new Date().toISOString();
  await publish();
  if (report.cases.some(result => result.executionError || result.turns.some(turn => turn.state !== 'completed'))) process.exitCode = 1;
}

if (args.dataset) {
  console.log(JSON.stringify(dataset));
} else {
  try { await run(); } catch (error) {
    console.error(error instanceof EvalError ? error.message : 'Evaluation setup or shutdown failed. Check native build, runtime and provider configuration.');
    console.error(error?.name, error?.code ?? '', error?.stack?.split('\n').filter(line => /^\s+at /.test(line)).join('\n'));
    process.exitCode = 1;
  }
}
