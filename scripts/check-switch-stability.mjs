#!/usr/bin/env node
// Fails when switching the active item makes the content beside it start over:
// a tab panel that only exists while its tab is active, an entrance animation on the
// panel itself, or a scroll reset that runs after the browser has already painted.
//
// Why this is a gate and not a style note: a remount looks like a flicker at best, but
// it also drops what the teacher or student had typed, the reading position, and the
// editor cursor. The pane is the same pane — only its contents changed.
//
// Rules:
//   1. Every `role="tabpanel"` element must carry a `hidden` prop, so switching tabs
//      hides it instead of unmounting it. Panels that are whole documents (a dialog
//      body, the legacy preview scaffold) are exempted by path.
//   2. `scrollTop = 0` / `scrollTo(0, 0)` may only run in `useLayoutEffect`, before the
//      new content is painted. In `useEffect` the user sees the old content jump first.
//   3. `animation:` is not allowed on a panel selector. Panels do not enter; they were
//      already there. State-driven motion on panels (send, drag) stays allowed through
//      a state class, which is why only the bare panel selector is checked.
//   4. The base stylesheet must force `[hidden]` off with `!important`. A component that
//      sets `display: flex` on its own container ties with a plain `[hidden]` rule when it
//      loads later, and every kept pane shows at once.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { cssRules } from './check-selection-hover.mjs';
import { parse } from '@babel/parser';

const EXCLUDED = /(^|\/)(node_modules|dist|dist-runtime|\.verification|ui-catalog)\//;
const EXCLUDED_TSX = /\.test\.tsx?$|\.spec\.tsx?$/;
/** The legacy teacher design preview: both panels are fixed sample copy and every field
    lives in props, so unmounting keeps no state. It is not part of the product shells. */
const EXEMPT_TABPANELS = new Set(['packages/ui/src/teacher-design/PreviewDesignSupport.tsx']);
const PANEL_SELECTOR = /(\[role=['"]tabpanel['"]\]|#t-panel-[\w-]+|\.ws-toolpane\b|\.product-settings-pane\b|\.alu-tabpanel\b)/;

function lineAt(source, index) {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) if (source[i] === '\n') line++;
  return line;
}

function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(') depth++;
    else if (char === ')') depth--;
    if (char === separator && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** The JSX opening tag that contains `index`, from `<` to its closing `>`. Braces and
    quoted attribute values are skipped so `>` inside an expression does not end it. */
export function jsxTagAt(source, index) {
  let start = source.lastIndexOf('<', index);
  if (start < 0) return '';
  let depth = 0;
  let quote = null;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{') depth++;
    else if (char === '}') depth--;
    else if (char === '>' && depth === 0) return source.slice(start, i + 1);
  }
  return source.slice(start, start + 240);
}

export function findTabPanelsWithoutHidden(files) {
  const issues = [];
  for (const { file, source } of files) {
    if (EXEMPT_TABPANELS.has(file)) continue;
    const pattern = /role=(?:"tabpanel"|'tabpanel')/g;
    let match;
    while ((match = pattern.exec(source))) {
      const tag = jsxTagAt(source, match.index);
      if (/\shidden(?:=|\s|>)/.test(tag)) continue;
      issues.push({ file, line: lineAt(source, match.index), tag: tag.replace(/\s+/g, ' ').slice(0, 120) });
    }
  }
  return issues;
}

function isZero(node) {
  return node?.type === 'NumericLiteral' && node.value === 0;
}

function isReset(node) {
  if (node.type === 'AssignmentExpression' && node.operator === '=') {
    const left = node.left;
    return left.type === 'MemberExpression' && !left.computed
      && left.property.type === 'Identifier' && left.property.name === 'scrollTop' && isZero(node.right);
  }
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed
    && node.callee.property.type === 'Identifier' && node.callee.property.name === 'scrollTo') {
    return node.arguments.length >= 2 && isZero(node.arguments[0]) && isZero(node.arguments[1]);
  }
  return false;
}

/** A reset is deliberate when the same or the previous lines say why it is safe. */
function allowedByComment(source, line) {
  const lines = source.split('\n');
  return /switch-stability-allow/.test([lines[line - 2], lines[line - 1], lines[line]].join('\n'));
}

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node) === false) return;
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (Array.isArray(value)) for (const child of value) child && typeof child.type === 'string' && walk(child, visit);
    else if (value && typeof value.type === 'string') walk(value, visit);
  }
}

export function findPostPaintScrollResets(files) {
  const issues = [];
  for (const { file, source } of files) {
    let ast;
    try {
      ast = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'], errorRecovery: true });
    } catch (error) {
      // 解析不了就等于没查过；静默跳过会让门禁假通过。
      issues.push({ file, line: 1, unparsed: error instanceof Error ? error.message : String(error) });
      continue;
    }
    walk(ast, node => {
      if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'useEffect') return;
      let hit = null;
      walk(node, child => {
        if (hit) return false;
        if (isReset(child) && !allowedByComment(source, child.loc.start.line)) hit = child;
        return undefined;
      });
      if (hit) issues.push({ file, line: node.loc.start.line });
    });
  }
  return issues;
}

export function findMissingHiddenRule(files) {
  for (const { css } of files) {
    for (const rule of cssRules(css)) {
      if (!splitTopLevel(rule.prelude, ',').some(selector => selector === '[hidden]')) continue;
      if (/display\s*:\s*none\s*!important/.test(rule.body)) return [];
    }
  }
  return [{ file: 'base stylesheet' }];
}

export function findPaneEntranceAnimations(files) {
  const issues = [];
  for (const { file, css } of files) {
    for (const rule of cssRules(css)) {
      for (const selector of splitTopLevel(rule.prelude, ',')) {
        if (!PANEL_SELECTOR.test(selector)) continue;
        const animation = /(?:^|;)\s*animation\s*:\s*([^;]+)/.exec(rule.body);
        const shorthand = animation?.[1].trim();
        if (shorthand && !/^none\b/.test(shorthand)) issues.push({ file, line: rule.line, selector, animation: shorthand });
        const named = /(?:^|;)\s*animation-name\s*:\s*([^;]+)/.exec(rule.body)?.[1].trim();
        if (named && !/^none\b/.test(named) && !shorthand) issues.push({ file, line: rule.line, selector, animation: named });
      }
    }
  }
  return issues;
}

function tracked(files) {
  const output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...files], { encoding: 'utf8' });
  return output.split('\n').filter(Boolean).filter(file => !EXCLUDED.test(file));
}

export function trackedTsxFiles() {
  return tracked(['*.tsx']).filter(file => !EXCLUDED_TSX.test(file));
}

export function trackedCssFiles() {
  return tracked(['*.css']);
}

function main() {
  const tsx = trackedTsxFiles().map(file => ({ file, source: fs.readFileSync(file, 'utf8') }));
  const css = trackedCssFiles().map(file => ({ file, css: fs.readFileSync(file, 'utf8') }));
  const panels = findTabPanelsWithoutHidden(tsx);
  const resets = findPostPaintScrollResets(tsx);
  const animations = findPaneEntranceAnimations(css);
  const hiddenRule = findMissingHiddenRule(css);
  if (!panels.length && !resets.length && !animations.length && !hiddenRule.length) {
    console.log('switch-stability: tab panes stay mounted, hidden wins over component display, scroll resets run before paint, panels do not animate in.');
    return 0;
  }
  if (panels.length) {
    console.error(`switch-stability: ${panels.length} tab panel(s) unmount when their tab switches:`);
    for (const issue of panels) console.error(`  ${issue.file}:${issue.line}  ${issue.tag}`);
    console.error('  Keep the panel mounted and give it `hidden={tab !== id}`; reset state in an effect, not by remounting.');
  }
  const unparsed = resets.filter(issue => issue.unparsed);
  const painted = resets.filter(issue => !issue.unparsed);
  if (unparsed.length) {
    console.error(`switch-stability: ${unparsed.length} file(s) could not be parsed, so their effects were not checked:`);
    for (const issue of unparsed) console.error(`  ${issue.file}:1  ${issue.unparsed}`);
  }
  if (painted.length) {
    console.error(`switch-stability: ${painted.length} scroll reset(s) run in useEffect, after paint:`);
    for (const issue of painted) console.error(`  ${issue.file}:${issue.line}`);
    console.error('  Move the reset to useLayoutEffect so the old content never shows at the top.');
  }
  if (hiddenRule.length) {
    console.error('switch-stability: no base rule forces [hidden] off:');
    console.error('  Add `[hidden] { display: none !important; }` to packages/ui/src/styles/app.css.');
    console.error('  Without it, a later `display: flex` on the same container shows every kept pane at once.');
  }
  if (animations.length) {
    console.error(`switch-stability: ${animations.length} panel(s) animate in on mount/switch:`);
    for (const issue of animations) console.error(`  ${issue.file}:${issue.line}  ${issue.selector}  ${issue.animation}`);
    console.error('  Panels do not enter; a state class (is-sending, is-dragging) may still animate.');
  }
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main());
}
