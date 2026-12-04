#!/usr/bin/env node
// Fails when a text field is given a detached focus ring.
// 文本输入框的焦点必须落在控件自身：inset 描边，或边框 + 柔光。
// A positive outline-offset draws a second rectangle around the field (blue ring,
// white gap, grey border), which is the recurring defect this check exists to stop.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const EXCLUDED_INPUT_TYPES = new Set(['checkbox', 'radio', 'range', 'file', 'color', 'submit', 'button', 'reset', 'image']);
const FORCED_COLORS = /@media[^{]*\(\s*forced-colors\s*:\s*active\s*\)/i;

export function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' '));
}

function lineAt(source, index) {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) if (source[i] === '\n') line++;
  return line;
}

/** Yields every declaration block with its at-rule ancestors. */
export function cssRules(source) {
  const css = stripComments(source);
  const rules = [];
  const stack = [];
  let bufferStart = 0;
  for (let i = 0; i < css.length; i++) {
    const char = css[i];
    if (char === '{') {
      const rawPrelude = css.slice(bufferStart, i);
      const prelude = rawPrelude.trim();
      const preludeStart = bufferStart + (rawPrelude.length - rawPrelude.trimStart().length);
      stack.push({ prelude, bodyStart: i + 1, line: lineAt(css, preludeStart), atRule: prelude.startsWith('@'), ancestors: stack.map(item => item.prelude) });
      bufferStart = i + 1;
    } else if (char === '}') {
      const block = stack.pop();
      if (block && !block.atRule) {
        rules.push({ ...block, body: css.slice(block.bodyStart, i), source });
      }
      bufferStart = i + 1;
    }
  }
  return rules;
}

function splitTopLevel(selectorText, separator) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of selectorText) {
    if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    if (char === separator && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else current += char;
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

/** The rightmost compound selector is the element the declarations actually style. */
export function subjectOf(selector) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of selector) {
    if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    if (depth === 0 && /[\s>+~]/.test(char)) {
      if (current) parts.push(current);
      current = '';
    } else current += char;
  }
  if (current) parts.push(current);
  return parts.at(-1) ?? selector;
}

function textFieldTypes(compound) {
  const positive = compound
    .replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')
    .replace(/:has\((?:[^()]|\([^()]*\))*\)/g, '');
  return [...positive.matchAll(/(?:^|[\s,(>+~])(input|textarea|select)(?![\w-])/g)].map(match => match[1]);
}

function excludedByType(compound) {
  const positive = compound.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '');
  return [...positive.matchAll(/\[type\s*=\s*['"]?([\w-]+)['"]?\]/g)].some(([, type]) => EXCLUDED_INPUT_TYPES.has(type.toLowerCase()));
}

export function isTextFieldSubject(selector) {
  const subject = subjectOf(selector);
  if (!/:focus/.test(subject)) return false;
  if (!textFieldTypes(subject).length) return false;
  return !excludedByType(subject);
}

function declarations(body) {
  return body.split(';').map(part => part.split(':')).filter(pair => pair.length >= 2).map(([property, ...value]) => [property.trim().toLowerCase(), value.join(':').trim()]);
}

export function focusViolation(rule) {
  const declarationsList = declarations(rule.body);
  const get = property => declarationsList.filter(([name]) => name === property).at(-1)?.[1];
  const outline = get('outline');
  const width = get('outline-width');
  const style = get('outline-style');
  const invisible = value => !value || /(^|\s)(none|0)(\s|$)/i.test(value);
  if (invisible(outline) && invisible(width)) return null;
  if (style && /^none$/i.test(style)) return null;
  const offsetText = get('outline-offset') ?? '0';
  const offset = Number.parseFloat(offsetText);
  if (!Number.isFinite(offset)) return null;
  if (offset < 0) return null;
  const selector = splitTopLevel(rule.prelude, ',').find(isTextFieldSubject);
  return selector ? { selector, outline: outline ?? width ?? style ?? '', offset: offsetText } : null;
}

function trackedCssFiles() {
  const output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.css'], { encoding: 'utf8' });
  return output.split('\n').filter(Boolean).filter(file => !/(^|\/)(node_modules|dist|dist-runtime|\.verification)\//.test(file));
}

function main() {
  const violations = [];
  for (const file of trackedCssFiles()) {
    for (const rule of cssRules(fs.readFileSync(file, 'utf8'))) {
      if (rule.ancestors.some(ancestor => FORCED_COLORS.test(ancestor))) continue;
      const violation = focusViolation(rule);
      if (violation) violations.push({ file, line: rule.line, ...violation });
    }
  }
  if (!violations.length) {
    console.log('input-focus: text fields keep their focus ring inside the control.');
    return 0;
  }
  console.error(`input-focus: ${violations.length} text-field focus ring(s) float outside the control:`);
  for (const item of violations) console.error(`  ${item.file}:${item.line}  ${item.selector}  outline:${item.outline}  outline-offset:${item.offset}`);
  console.error('Use `outline: none; border-color: var(--accent); box-shadow: var(--focus-glow)` for bordered fields,');
  console.error('`outline: none` plus a container treatment for borderless fields, or an inset ring (outline-offset < 0).');
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main());
}
