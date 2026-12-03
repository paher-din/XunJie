import { posix } from 'node:path';
import { unzipSync } from 'fflate';
import { SaxesParser, type SaxesTagNS } from 'saxes';
import type { IndexPassage } from '@xunjie/contracts/workspace-material-index';

export function materialFormat(name: string, mediaType: string) {
  const type = mediaType.toLowerCase().split(';')[0]!.trim();
  const extension = posix.extname(name).toLowerCase();
  const infer = !type || type === 'application/octet-stream' || type === 'application/zip';
  if (type === 'application/pdf' || infer && extension === '.pdf') return 'pdf';
  if (type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || infer && extension === '.docx') return 'docx';
  if (type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' || infer && extension === '.pptx') return 'pptx';
  if (type.startsWith('text/') || ['application/json', 'application/xml'].includes(type)
    || infer && ['.md', '.markdown', '.txt', '.csv', '.tsv', '.json', '.xml'].includes(extension)) return 'text';
  return undefined;
}

export interface TextSection {
  text: string;
  method: IndexPassage['method'];
  page?: number;
  slide?: number;
}

// Keep real page/slide boundaries. UTF-16 offsets refer to this extracted section.
export function* passages({ text, method, page, slide }: TextSection): Generator<IndexPassage> {
  let start = 0, line = 1;
  while (start < text.length) {
    let end = Math.min(start + 640, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end - 1);
      if (newline >= start + 320) end = newline + 1;
      else if (/[\uD800-\uDBFF]/u.test(text[end - 1]!)) end--;
    }
    const excerpt = text.slice(start, end);
    const endLine = line + excerpt.replace(/\n$/u, '').split('\n').length - 1;
    if (excerpt.trim()) yield { text: excerpt, method, locator: { start, end,
      ...(page ? { page } : {}), ...(slide ? { slide } : {}),
      ...(method === 'text' ? { line, endLine } : {}),
      ...(method === 'docx-paragraph' ? { paragraph: line, endParagraph: endLine } : {}) } };
    if (end === text.length) break;
    let next = text[end - 1] === '\n' ? end : end - 64;
    if (/[\uDC00-\uDFFF]/u.test(text[next]!)) next++;
    line += text.slice(start, next).split('\n').length - 1;
    start = next;
  }
}

function parsePart(bytes: Uint8Array | undefined, handlers: {
  open?(tag: SaxesTagNS): void; close?(tag: SaxesTagNS): void; text?(value: string): void;
}) {
  if (!bytes) throw new Error('Missing Office document part');
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => { throw new Error('Unexpected Office document type declaration'); });
  if (handlers.open) parser.on('opentag', handlers.open);
  if (handlers.close) parser.on('closetag', handlers.close);
  if (handlers.text) { parser.on('text', handlers.text); parser.on('cdata', handlers.text); }
  parser.write(new TextDecoder(encoding, { fatal: true }).decode(bytes)).close();
}

function officeText(bytes: Uint8Array | undefined, format: 'docx' | 'pptx') {
  const namespace = format === 'docx' ? /\/wordprocessingml\/(?:2006\/)?main$/u : /\/drawingml\/(?:2006\/)?main$/u;
  const parts: string[] = [];
  let inText = false;
  parsePart(bytes, {
    open(tag) {
      if (!namespace.test(tag.uri)) return;
      if (tag.local === 't') inText = true;
      else if (tag.local === 'tab') parts.push('\t');
      else if (tag.local === 'br' || tag.local === 'cr') parts.push(' ');
    },
    text(value) { if (inText) parts.push(value); },
    close(tag) {
      if (!namespace.test(tag.uri)) return;
      if (tag.local === 't') inText = false;
      if (tag.local === 'p') parts.push('\n');
    },
  });
  return parts.join('');
}

export function* extractOffice(bytes: Uint8Array, format: 'docx' | 'pptx'): Generator<TextSection> {
  let size = 0;
  const seen = new Set<string>();
  const files = unzipSync(bytes, { filter(entry) {
    const wanted = format === 'docx' ? entry.name === 'word/document.xml'
      : /^(?:ppt\/presentation\.xml|ppt\/_rels\/presentation\.xml\.rels|ppt\/slides\/[^/]+\.xml)$/u.test(entry.name);
    if (!wanted) return false;
    size += entry.originalSize;
    if (seen.has(entry.name) || seen.size >= 2048 || size > 32 * 1024 * 1024) throw new Error('Office extraction limit');
    seen.add(entry.name);
    return true;
  } });
  if (format === 'docx') {
    yield { method: 'docx-paragraph', text: officeText(files['word/document.xml'], format) };
    return;
  }
  const slides: string[] = [], targets = new Map<string, string>();
  parsePart(files['ppt/_rels/presentation.xml.rels'], { open(tag) {
    if (tag.local !== 'Relationship' || tag.attributes.TargetMode?.value === 'External'
      || !tag.attributes.Type?.value.endsWith('/slide')) return;
    const target = tag.attributes.Target?.value, id = tag.attributes.Id?.value;
    if (target && id) targets.set(id, posix.resolve('/ppt', target).slice(1));
  } });
  parsePart(files['ppt/presentation.xml'], { open(tag) {
    if (tag.local !== 'sldId' || !/\/presentationml\/(?:2006\/)?main$/u.test(tag.uri)) return;
    const id = Object.values(tag.attributes).find(attr => attr.local === 'id' && attr.uri.endsWith('/relationships'));
    const path = id && targets.get(id.value);
    if (!path || !Object.hasOwn(files, path)) throw new Error('Missing presentation slide');
    slides.push(path);
  } });
  for (const [index, path] of slides.entries())
    yield { method: 'pptx-slide', slide: index + 1, text: officeText(files[path], format) };
}
