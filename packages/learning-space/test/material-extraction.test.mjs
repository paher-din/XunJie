import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { extractOffice, passages } from '../dist/learning-data/material-extraction.js';

const archive = parts => zipSync(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(xml)])));
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const relationship = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

test('PowerPoint citations follow the authored slide order and exclude unreferenced slides', () => {
  const slide = text => `<a:p xmlns:a="${drawing}"><a:r><a:t>${text}</a:t></a:r></a:p>`;
  const deck = archive({ 'ppt/presentation.xml': `<p:sldIdLst xmlns:p="${presentation}" xmlns:r="${relationship}">
    <p:sldId id="80" r:id="rB"/><p:sldId id="40" r:id="rA"/></p:sldIdLst>`,
    'ppt/_rels/presentation.xml.rels': `<Relationships><Relationship Id="rA" Type="${relationship}/slide" Target="slides/slide1.xml"/>
      <Relationship Id="rB" Type="${relationship}/slide" Target="/ppt/slides/slide5.xml"/></Relationships>`,
    'ppt/slides/slide1.xml': slide('second'), 'ppt/slides/slide2.xml': slide('unused'), 'ppt/slides/slide5.xml': slide('first') });
  assert.deepEqual([...extractOffice(deck, 'pptx')].map(section => [section.slide, section.text.trim()]), [[1, 'first'], [2, 'second']]);
});

test('Word table text preserves real paragraph ranges and Unicode chunks retain valid offsets', () => {
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const doc = archive({ 'word/document.xml': `<w:body xmlns:w="${word}"><w:p><w:r><w:t>读数</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>13 &amp; 17</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>` });
  const [section] = extractOffice(doc, 'docx'), [hit] = passages(section);
  assert.equal(hit.text.trim(), '读数\n13 & 17');
  assert.deepEqual([hit.locator.paragraph, hit.locator.endParagraph], [1, 2]);
  const text = '字'.repeat(639) + '📖'.repeat(360) + '\n末行';
  const chunks = [...passages({ text, method: 'text' })];
  assert.ok(chunks.length > 2);
  for (const { text: excerpt, locator } of chunks) {
    assert.ok(excerpt.isWellFormed()); assert.ok(excerpt.length <= 640);
    assert.equal(text.slice(locator.start, locator.end), excerpt);
  }
  assert.equal(chunks.at(-1).locator.endLine, 2);
  assert.throws(() => [...extractOffice(archive({}), 'docx')], /Missing Office document part/);
});
