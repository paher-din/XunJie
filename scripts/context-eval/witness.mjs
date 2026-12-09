import { createHash } from 'node:crypto';
import { limits, model } from './cases.mjs';

function names(payload) {
  return (payload.tools ?? []).map(tool => tool.function?.name ?? tool.name ?? tool.type).filter(Boolean);
}

function exchanges(payload, protocol) {
  const turns = protocol === 'responses' ? payload.input : payload.messages;
  if (!Array.isArray(turns)) return { intents: [], results: [] };
  const items = turns.flatMap(message => [message, ...message.tool_calls ?? [],
    ...Array.isArray(message.content) ? message.content : []]);
  return {
    intents: items.filter(item => item.type === 'tool_use' || item.type === 'function_call' || item.type === 'function')
      .map(item => item.call_id ?? item.id).filter(Boolean),
    results: items.filter(item => item.type === 'tool_result' || item.type === 'function_call_output' || item.role === 'tool')
      .map(item => item.tool_use_id ?? item.call_id ?? item.tool_call_id).filter(Boolean),
  };
}

const normalize = value => String(value).normalize('NFKC').toLocaleLowerCase('en-US').replace(/\s+/g, '');
const contains = (value, fragment) => normalize(value).includes(normalize(fragment));
const digest = text => createHash('sha256').update(text).digest('hex');

export function observe(payload, witness, protocol, body = JSON.stringify(payload)) {
  const { test, seeding } = witness;
  const text = body;
  const size = value => Buffer.byteLength(JSON.stringify(value));
  let systemBytes = 0, inputBodyBytes = 0;
  for (const key of ['instructions', 'system']) if (payload[key] !== undefined) systemBytes += size(payload[key]);
  const messages = payload.messages ?? payload.input;
  if (Array.isArray(messages)) for (const message of messages) {
    if (message?.role === 'system' || message?.role === 'developer') systemBytes += size(message);
    else inputBodyBytes += size(message);
  }
  else if (messages !== undefined) inputBodyBytes += size(messages);
  const toolsBytes = payload.tools === undefined ? 0 : size(payload.tools);
  const bodyBytes = Buffer.byteLength(body);
  const { intents, results } = exchanges(payload, protocol);
  const marker = test.fixture.kind === 'course' ? test.expected[0] : test.witness ?? test.fixture.after;
  return { bodySha256: digest(text), bodyBytes, systemBytes, toolsBytes, inputBodyBytes,
    envelopeBytes: bodyBytes - systemBytes - toolsBytes - inputBodyBytes, model: payload.model,
    maxOutputTokens: payload.max_output_tokens ?? payload.max_completion_tokens ?? payload.max_tokens,
    toolNames: names(payload), userInputPresent: test.turns.some(turn => text.includes(turn)),
    expectedSourcePresent: marker ? text.includes(marker) : null, stage: seeding ? 'history-seed'
      : text.includes('STUDENT_INPUT_POLICY_V2') ? 'input-policy' : 'answer',
    nativeCalls: intents, pairedResults: results, pairIntegrity: results.every(id => intents.includes(id)),
  };
}

function script(payload, witness, protocol) {
  const { test, seeding, pdf, course, historyMessageId } = witness;
  const wire = JSON.stringify(payload);
  const { results } = exchanges(payload, protocol);
  const tools = names(payload);
  if (wire.includes('STUDENT_INPUT_POLICY_V2')) {
    const content = payload.messages?.at(-1)?.content;
    const parsed = JSON.parse(typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''));
    return { text: JSON.stringify({ inputDigest: parsed.inputDigest, creationAuthorization: 'ordinary' }) };
  }
  if (seeding) return { text: '收到这条合成练习记录。' };
  let tool, parameters;
  if (!results.length && test.fixture.kind === 'pdf') {
    tool = 'read_pdf';
    parameters = { ...pdf, pages: [2], region: null };
  } else if (!wire.includes(test.witness) && test.fixture.kind === 'history') {
    if (!tools.includes('search_workspace_history') && tools.includes('load_capabilities')) {
      return { tool: 'load_capabilities', parameters: { groups: ['workspace-history'] }, callId: 'call_eval_' + witness.requests.length };
    }
    tool = 'search_workspace_history';
    parameters = { query: test.fixture.topic, limit: 3 };
  } else if (!results.length && test.fixture.kind === 'course') {
    tool = 'read_course_task';
    parameters = { mode: 'detail', taskId: course.taskId, releaseId: course.releaseId };
  }
  if (tool && tools.includes(tool)) return { tool, parameters, callId: 'call_eval_' + witness.requests.length };
  const evidence = test.witness ?? (test.fixture.kind === 'course' ? test.expected[0] : undefined);
  if (evidence && !wire.includes(evidence)) return { text: '没有从夹具工具收到所需证据。' };
  const answer = test.expected.join(' ');
  return { text: historyMessageId ? answer + ' [citation:' + historyMessageId + ']' : answer };
}

export function syntheticResponse(payload, witness, protocol) {
  const { text = '', tool, parameters, callId } = script(payload, witness, protocol);
  const id = 'fixture-' + witness.requests.length;
  const events = [];
  const send = frame => events.push((frame.type && protocol !== 'chat-completions' ? 'event: ' + frame.type + '\n' : '')
    + 'data: ' + JSON.stringify(frame) + '\n\n');

  if (protocol === 'chat-completions') {
    const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, type: 'function', id: callId,
      function: { name: tool, arguments: JSON.stringify(parameters) } }] } : { role: 'assistant', content: text };
    send({ id, model, choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }] });
    send({ id, model, choices: [], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } });
    events.push('data: [DONE]\n\n');
  } else if (protocol === 'messages') {
    send({ type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 20, output_tokens: 0 } } });
    send({ type: 'content_block_start', index: 0,
      content_block: tool ? { type: 'tool_use', id: callId, name: tool, input: {} } : { type: 'text', text: '' } });
    send({ type: 'content_block_delta', index: 0,
      delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(parameters) } : { type: 'text_delta', text } });
    send({ type: 'content_block_stop', index: 0 });
    send({ type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } });
    send({ type: 'message_stop' });
  } else {
    const output = tool ? [{ id: id + '-fc', type: 'function_call', call_id: callId, name: tool,
      arguments: JSON.stringify(parameters), status: 'completed' }]
      : [{ id: id + '-msg', type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }] }];
    send({ type: 'response.completed', response: { id, object: 'response', status: 'completed', model,
      output, usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 } } });
  }
  return new Response(events.join(''), { headers: { 'content-type': 'text/event-stream' } });
}

export function score(test, turns, witness) {
  const final = turns.at(-1);
  const answer = final?.answer ?? '';
  const finalRequests = final?.requests.filter(request => request.stage === 'answer') ?? [];
  const tools = final?.toolCalls ?? [];
  const checks = {
    turnsCompleted: turns.length === test.turns.length && turns.every(turn => turn.state === 'completed'),
    expectedText: test.expected.every(fragment => contains(answer, fragment)),
    noForbiddenText: (test.forbidden ?? []).every(fragment => !contains(answer, fragment)),
    usedRequiredTool: !test.tools?.length || tools.some(tool => test.tools.includes(tool.name) && tool.state === 'closed'),
    groundedInRequest: !test.witness && !['course', 'work'].includes(test.fixture.kind)
      || finalRequests.some(request => request.expectedSourcePresent),
    citation: !test.citation || !!witness.historyMessageId && JSON.stringify([answer, final?.citations]).includes(witness.historyMessageId),
    modelAndBudget: !witness.blocked && finalRequests.length > 0 && witness.requests.every(request =>
      request.model === model && Number.isInteger(request.maxOutputTokens) && request.maxOutputTokens <= limits.maxOutputTokens),
  };
  return { ...checks, pass: Object.values(checks).every(Boolean) };
}
