import assert from 'node:assert/strict';
import test from 'node:test';
import { boundedJsonResponse, courseFileResponseLimit, withDownloadDeadline, runtimeResourcePathPattern, runtimeResourceResponseBytes,
  runtimeResourceRoute,executionArtifactRoute } from '../dist/resource-response.js';

const releaseId = '11111111-1111-4111-8111-111111111111';
const resourceRoute = (path) => `releases/${releaseId}/components/alu/resources/${path}`;
test('the retained-result response bound cannot be borrowed by control, upload or unrelated routes',()=>{
  assert.equal(executionArtifactRoute.test(`executions/${releaseId}/${releaseId}/artifact`),true);
  for(const route of [`executions/${releaseId}/${releaseId}/result`,`executions/${releaseId}/${releaseId}/control`,
    `intents/${releaseId}/${releaseId}/artifact`,`executions/${releaseId}/${releaseId}/artifact/extra`])assert.equal(executionArtifactRoute.test(route),false);
});

test('the resource bound matches only the exact runtime resource route', () => {
  assert.equal(runtimeResourceRoute.test(resourceRoute('ivl.wasm')), true);
  assert.equal(runtimeResourceRoute.test(resourceRoute('nested/dir/alu-tb.sv')), true);
  // The other release payloads keep the bound they already had.
  assert.equal(runtimeResourceRoute.test(`releases/${releaseId}/components/alu/algorithm`), false);
  assert.equal(runtimeResourceRoute.test(`releases/${releaseId}/components/alu/dependencies/mark-js`), false);
  assert.equal(runtimeResourceRoute.test(`releases/${releaseId}/materials/${releaseId}`), false);
  assert.equal(runtimeResourceRoute.test(`releases/${releaseId}`), false);
  // An operation cannot borrow the ceiling by naming a resource path it is not.
  assert.equal(runtimeResourceRoute.test(`releases/${releaseId}/components/alu/resources/`), false);
  assert.equal(runtimeResourceRoute.test(`releases/${releaseId}/components/alu/resources/../escape.js`), false);
  assert.equal(runtimeResourceRoute.test(`releases/${releaseId}/components/alu/resources/ivl.wasm/`), false);
  assert.equal(runtimeResourceRoute.test(`releases/${releaseId}/components/alu/view`), false);
  assert.equal(runtimeResourceRoute.test(`manage/component-import`), false);
  assert.equal(runtimeResourceRoute.test(`executions/${releaseId}/result`), false);
});

test('a runtime resource path stays traversal-free and depth-bounded', () => {
  assert.equal(new RegExp(`^${runtimeResourcePathPattern}$`).test('../escape.js'), false);
  assert.equal(new RegExp(`^${runtimeResourcePathPattern}$`).test('a/../../etc/passwd'), false);
  assert.equal(new RegExp(`^${runtimeResourcePathPattern}$`).test('/absolute.js'), false);
  assert.equal(new RegExp(`^${runtimeResourcePathPattern}$`).test(`a/${'b/'.repeat(9)}c`), false);
});

const body = (text) => new Response(text);
const streamed = (size) => new Response(new ReadableStream({
  start(controller) {
    for (let sent = 0; sent < size; sent += 64 * 1024) {
      controller.enqueue(new Uint8Array(Math.min(64 * 1024, size - sent)).fill(32));
    }
    controller.close();
  },
}));

test('a bounded response is read in full while it fits and refused once it does not', async () => {
  const value = { resourceId: releaseId, contentBase64: 'AAAA' };
  assert.deepEqual(await boundedJsonResponse(body(JSON.stringify(value)), 1024), value);
  // A toolchain file really is larger than an ordinary release payload; that is the case this bound exists for.
  const encoded = 11_200_000;
  const large = JSON.stringify({ contentBase64: 'A'.repeat(encoded) });
  assert.equal((await boundedJsonResponse(body(large), runtimeResourceResponseBytes)).contentBase64.length, encoded);
  await assert.rejects(boundedJsonResponse(streamed(runtimeResourceResponseBytes + 1), runtimeResourceResponseBytes),
    { code: 'unavailable' });
});

test('a truncated or malformed response is an upstream failure, never partial data', async () => {
  await assert.rejects(boundedJsonResponse(body('{"resourceId":'), 1024), { code: 'unavailable' });
  await assert.rejects(boundedJsonResponse(body(''), 1024), { code: 'unavailable' });
});

test('only published file reads get progress-based download deadlines', () => {
  for (const suffix of [`materials/${releaseId}`, `materials/${releaseId}/parts/0`, 'components/alu',
    'components/alu/algorithm', 'components/alu/dependencies/reader', 'components/alu/resources/nested/ivl.wasm'])
    assert.ok(courseFileResponseLimit(`releases/${releaseId}/${suffix}`) > 0);
  for (const route of ['courses', 'course-activities', 'study-transfer', 'activities/' + releaseId,
    `releases/${releaseId}`, `releases/${releaseId}/components/alu/preparation-report`, resourceRoute('../ivl.wasm')])
    assert.equal(courseFileResponseLimit(route), 0);
});

test('real download progress earns time, while a stall, a trickle and the absolute limit release the connection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  t.mock.method(performance, 'now', () => Date.now());
  const MiB = 1024 * 1024;
  function transfer() {
    let stream, signal;
    const result = withDownloadDeadline((deadline, progress) => {
      signal = deadline;
      const response = new Response(new ReadableStream({ start(controller) {
        stream = controller;
        deadline.addEventListener('abort', () => controller.error(deadline.reason), { once: true });
      } }));
      return boundedJsonResponse(response, runtimeResourceResponseBytes, progress);
    });
    async function receiveAfter(ms, bytes) {
      t.mock.timers.tick(ms);
      assert.equal(signal.aborted, false);
      stream.enqueue(Buffer.alloc(bytes, 32));
      await new Promise(setImmediate);
    }
    return { stream, signal, result, receiveAfter };
  }
  const file = transfer();
  for (let seconds = 0; seconds < 200; seconds += 20) await file.receiveAfter(20_000, MiB);
  file.stream.enqueue(Buffer.from('{"ready":true}'));
  file.stream.close();
  assert.deepEqual(await file.result, { ready: true });

  const slow = transfer();
  for (let chunk = 0; chunk < 3; chunk++) await slow.receiveAfter(25_000, MiB / 4);
  slow.stream.enqueue(Buffer.from('true'));
  slow.stream.close();
  assert.equal(await slow.result, true);

  for (const partial of [false, true]) {
    const stalled = transfer();
    if (partial) { stalled.stream.enqueue(Buffer.from('{')); await new Promise(setImmediate); }
    t.mock.timers.tick(25_000);
    stalled.stream.enqueue(new Uint8Array());
    await new Promise(setImmediate);
    t.mock.timers.tick(5_000);
    await assert.rejects(stalled.result, { code: 'unavailable' });
  }
  // The same trickle must stop after roughly a minute even if several MiB arrived in the first burst.
  for (const firstBurst of [0, 6 * MiB]) {
    const trickle = transfer();
    if (firstBurst) await trickle.receiveAfter(10_000, firstBurst);
    await trickle.receiveAfter(25_000, 1);
    await trickle.receiveAfter(25_000, 1);
    t.mock.timers.tick(9_999);
    assert.equal(trickle.signal.aborted, false);
    t.mock.timers.tick(2);
    assert.equal(trickle.signal.aborted, true);
    await assert.rejects(trickle.result, { code: 'unavailable' });
  }
  const capped = transfer();
  for (let seconds = 20; seconds < 240; seconds += 20) await capped.receiveAfter(20_000, MiB);
  t.mock.timers.tick(19_999);
  assert.equal(capped.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(capped.signal.aborted, true);
  await assert.rejects(capped.result, { code: 'unavailable' });
});
