#!/usr/bin/env node
// Fails when a resource shelf's title or rhythm is styled outside its one shared rule set.
// 任务材料、个人 PDF、个人笔记共用 workspace-resource-library 这套标题与间距。
// 其他样式表只允许改 --library-* 变量：直接写字号、行高、内外距会让三个区块各走各的。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { cssRules, subjectOf } from './check-input-focus.mjs';

const HOME = 'packages/ui/src/workspace/workspace-resource-library.css';
const CHROME = /^\.workspace-resource-library(?:-(?:heading|intro|body|actions))?(?:[.#][\w-]+)*$/;
const CHROME_DESCENDANT = /\.workspace-resource-library-(?:heading|intro|body|actions)/;
const ELEMENT_SUBJECT = /^(?:h[1-6]|p|div|span|ul|li)$/i;
const GUARDED = /^(?:font|font-size|font-family|font-weight|line-height|letter-spacing|height|min-height|gap|row-gap|column-gap|margin(?:-[a-z]+)*|padding(?:-[a-z]+)*)$/i;

/** The shelf chrome a selector actually styles: root, heading, intro, body, actions. */
export function shelfSubject(selector) {
  const subject = subjectOf(selector)
    .replace(/\[[^\]]*\]/g, '')
    .replace(/::?[a-z-]+(?:\([^)]*\))?/gi, '')
    .trim();
  if (CHROME.test(subject)) return subject;
  if (ELEMENT_SUBJECT.test(subject) && CHROME_DESCENDANT.test(selector)) return subject;
  return '';
}

/** Declarations that pin the shelf's title or spacing outside the shared file. */
export function shelfViolations(file, source) {
  if (file === HOME) return [];
  const violations = [];
  for (const rule of cssRules(source)) {
    const shelf = rule.prelude.split(',').map(part => shelfSubject(part.trim())).find(Boolean);
    if (!shelf) continue;
    for (const declaration of rule.body.split(';')) {
      const property = declaration.split(':')[0]?.trim();
      if (!property || property.startsWith('--')) continue;
      if (!GUARDED.test(property)) continue;
      violations.push({ line: rule.line, selector: rule.prelude.trim(), property });
    }
  }
  return violations;
}

function trackedCssFiles() {
  const output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.css'], { encoding: 'utf8' });
  return output.split('\n').filter(Boolean).filter(file => !/(^|\/)(node_modules|dist|dist-runtime|\.verification)\//.test(file));
}

function main() {
  const violations = [];
  for (const file of trackedCssFiles()) {
    for (const violation of shelfViolations(file, fs.readFileSync(file, 'utf8'))) violations.push({ file, ...violation });
  }
  if (!violations.length) {
    console.log('resource-shelves: 任务材料 / 个人 PDF / 个人笔记 share one heading and spacing source.');
    return 0;
  }
  console.error(`resource-shelves: ${violations.length} shelf title or spacing declaration(s) live outside ${HOME}:`);
  for (const item of violations) console.error(`  ${item.file}:${item.line}  ${item.selector}  ${item.property}`);
  console.error('Keep the three shelves identical: override only --library-heading-size / --library-body-gap / --library-action-size.');
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main());
}
