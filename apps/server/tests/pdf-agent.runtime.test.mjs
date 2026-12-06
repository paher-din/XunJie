import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { pdfRuntime, modelReply } from './fixtures/pdf-runtime.mjs';

for (const protocol of ['chat-completions', 'responses', 'messages']) test(`${protocol}: PDF fixed reference delivers its real page image and survives a later edit`, { timeout: 180000 }, async () => {
  let referenceId;
  const f = await pdfRuntime((_payload, index, protocol) => modelReply(protocol, index === 1
    ? { id: 'pdf-read-call', name: 'read_reference', arguments: { referenceId } } : null), protocol);
  referenceId = f.reference.referenceId;
  try {
    const runId = await f.send();
    const empty = await f.api(`drafts/${f.activity.activityId}`);
    await f.api(`drafts/${f.activity.activityId}`, { requestId: randomUUID(), draftId: empty.draftId, baseRevision: 0,
      question: '接着讨论其他问题', references: [], bases: [] });
    const conversation = await f.completed(runId);
    assert.equal(f.payloads.length, 2);
    const images = [];
    const visit = value => { if (value && typeof value === 'object') {
      if (['image_url', 'input_image', 'image'].includes(value.type)) images.push(value);
      else for (const child of Object.values(value)) visit(child);
    } };
    visit(f.payloads[1]);
    assert.equal(images.length, 1, 'PDF is not visually read unless the exact page PNG reaches the model');
    const png = Buffer.from(protocol === 'messages' ? images[0].source.data
      : (protocol === 'responses' ? images[0].image_url : images[0].image_url.url).split(',')[1], 'base64');
    assert.equal(createHash('sha256').update(png).digest('hex'), f.reading.pages[0].image.sha256);
    assert.equal(conversation.tools[0].name, 'read_reference');
    assert.equal(conversation.tools[0].outcome, 'completed');
    const action = conversation.inputs.find(item => item.action?.requestId === f.input.requestId)?.action;
    assert.deepEqual(action.draft.references, [f.reference]);
    await f.restart();
    assert.deepEqual((await f.snapshot(runId)).tools, conversation.tools);
    assert.deepEqual(await f.api(`pdf/${f.activity.activityId}/reads/${f.reading.readingId}`), f.reading);
    assert.equal(f.payloads.length, 2, 'pure reads after restart do not generate or reconvert');
  } finally { await f.close(); }
});

test('Agent reads adjacent fixed PDF pages through the same Command identity', { timeout: 180000 }, async () => {
  let referenceId;
  const f = await pdfRuntime((_payload, index, protocol) => modelReply(protocol, index === 1
    ? { id: 'pdf-adjacent', name: 'read_pdf', arguments: { referenceId, pages: [1, 2], region: null } } : null));
  referenceId = f.reference.referenceId;
  try {
    const conversation = await f.completed(await f.send());
    const readingId = conversation.tools[0].commandId;
    assert.equal(conversation.tools[0].name, 'read_pdf');
    assert.equal(conversation.tools[0].outcome, 'completed');
    const retained = await f.api(`pdf/${f.activity.activityId}/reads/${readingId}`);
    assert.deepEqual(retained.requestedPages, [1, 2]);
    assert.equal(retained.documentId, f.document.documentId);
    assert.deepEqual(retained.pages.map(page => page.page), [1, 2]);
    assert.equal(retained.pages[1].image.sha256, f.reading.pages[0].image.sha256);
    await f.restart();
    assert.deepEqual(await f.api(`pdf/${f.activity.activityId}/reads/${readingId}`), retained);
    assert.equal(f.payloads.length, 2);
  } finally { await f.close(); }
});

test('Agent finds text only within explicitly selected fixed PDF pages', { timeout: 180000 }, async () => {
  let referenceId;
  const f = await pdfRuntime((_payload, index, protocol) => modelReply(protocol, index === 1
    ? { id: 'pdf-find', name: 'find_pdf', arguments: { referenceId, pages: [1, 2], query: '37 volts' } } : null));
  referenceId = f.reference.referenceId;
  try {
    const conversation = await f.completed(await f.send());
    const readingId = conversation.tools[0].commandId;
    assert.equal(conversation.tools[0].name, 'find_pdf');
    assert.equal(conversation.tools[0].outcome, 'completed');
    const retained = await f.api(`pdf/${f.activity.activityId}/reads/${readingId}`);
    assert.deepEqual(retained.requestedPages, [1, 2]);
    const page = retained.pages.find(page => page.page === 2);
    assert.equal(page.textOrigin, 'native');
    assert.equal(page.ocr, 'not-performed');
    assert.ok(page.text.includes('37 volts'));
    await f.restart();
    assert.deepEqual(await f.api(`pdf/${f.activity.activityId}/reads/${readingId}`), retained);
  } finally { await f.close(); }
});
