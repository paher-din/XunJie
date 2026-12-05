#!/usr/bin/env node
// Fails when a selectable item's hover surface and its selected surface are two
// near-identical neutrals. Three RGB points apart is not a hierarchy, it reads as a
// dirty render: the row under the pointer looks "almost selected", and the selected
// row looks "almost hovered". One neutral means one token — hover takes the selected
// surface, and `filter: none` keeps the global button dimming off it.
//
// Deliberate differences survive: an accent-tinted selection (--accent-soft) or a
// dark/white selection is a different family, not a near-miss. Hovering an already
// selected element (`:hover` on the selected marker) is also intentional.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const NEUTRAL_SPREAD = 8;
const NEAR_DELTA = 8;
const SELECTED_MARKER = /\[aria-(?:current|selected='true'|selected=true|pressed='true'|pressed=true|checked)|\.is-(?:active|current|selected|on)\b|\.active\b|\.selected\b/;
const STATE_SELECTOR = /\[aria-(?:current|selected|pressed|checked)(?:=[^\]]*)?\]|\.is-(?:active|current|selected|on)\b|\.active\b|\.selected\b|\.current\b/g;
const EXCLUDED = /(^|\/)(node_modules|dist|dist-runtime|\.verification|ui-catalog)\//;
const TOKENS_FILE = 'packages/ui/src/styles/tokens.css';

function lineAt(source, index) {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) if (source[i] === '\n') line++;
  return line;
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' '));
}

/** Declaration blocks with their selector text and line. Rules nested in @media/@supports
    are kept: a responsive override is still a real surface. At-rule preludes are skipped. */
export function cssRules(source) {
  const css = stripComments(source);
  const rules = [];
  const stack = [];
  let bufferStart = 0;
  for (let i = 0; i < css.length; i++) {
    const char = css[i];
    if (char === '{') {
      const raw = css.slice(bufferStart, i);
      const prelude = raw.trim();
      stack.push({ prelude, bodyStart: i + 1, line: lineAt(css, bufferStart + (raw.length - raw.trimStart().length)), atRule: prelude.startsWith('@') });
      bufferStart = i + 1;
    } else if (char === '}') {
      const block = stack.pop();
      if (block && !block.atRule) rules.push({ ...block, body: css.slice(block.bodyStart, i) });
      bufferStart = i + 1;
    }
  }
  return rules;
}

function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    if (char === separator && depth === 0) { parts.push(current.trim()); current = ''; } else current += char;
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

/** Token values from the light theme only: the first definition wins. */
export function tokenMap(css) {
  const tokens = new Map();
  for (const match of stripComments(css).matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)) {
    if (!tokens.has(match[1])) tokens.set(match[1], match[2].trim());
  }
  return tokens;
}

function parseColor(value) {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(text);
  if (hex) {
    const digits = hex[1];
    if (digits.length === 3 || digits.length === 4) return [0, 1, 2].map(i => Number.parseInt(digits[i] + digits[i], 16));
    if (digits.length === 6 || digits.length === 8) return [0, 2, 4].map(i => Number.parseInt(digits.slice(i, i + 2), 16));
    return null;
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(text);
  if (rgb) return rgb.slice(1, 4).map(Number);
  return null;
}

export function resolveColor(value, tokens, depth = 0) {
  if (depth > 8) return null;
  const text = value.trim();
  const variable = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)$/.exec(text);
  if (variable) {
    const next = tokens.get(variable[1]) ?? variable[2]?.trim();
    return next ? resolveColor(next, tokens, depth + 1) : null;
  }
  return parseColor(text);
}

function backgroundOf(rule) {
  let found;
  for (const declaration of rule.body.split(';')) {
    const index = declaration.indexOf(':');
    if (index < 0) continue;
    const property = declaration.slice(0, index).trim().toLowerCase();
    if (property === 'background' || property === 'background-color') found = declaration.slice(index + 1).trim();
  }
  return found ?? null;
}

/** Selector text with its state markers removed, so hover and selected twins collide. */
export function baseSelector(selector) {
  return selector
    .replace(/:hover/g, '')
    .replace(STATE_SELECTOR, '')
    .replace(/::?(?:before|after)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function neutral(color) {
  return Math.max(...color) - Math.min(...color) <= NEUTRAL_SPREAD;
}

function near(a, b) {
  return Math.max(...a.map((channel, index) => Math.abs(channel - b[index]))) <= NEAR_DELTA;
}

const format = color => `#${color.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;

/**
 * @param {{file: string, css: string}[]} files
 * @returns {{file: string, line: number, selector: string, hover: string, selected: string, selectedFile: string, selectedLine: number}[]}
 */
export function findSelectionHoverIssues(files) {
  const tokens = new Map();
  for (const file of files) if (file.file.endsWith('tokens.css')) for (const [key, value] of tokenMap(file.css)) if (!tokens.has(key)) tokens.set(key, value);
  const groups = new Map();
  for (const file of files) {
    for (const rule of cssRules(file.css)) {
      for (const selector of splitTopLevel(rule.prelude, ',')) {
        const hovering = selector.includes(':hover');
        if (!hovering && !SELECTED_MARKER.test(selector)) continue;
        const background = backgroundOf(rule);
        if (!background) continue;
        const color = resolveColor(background, tokens);
        if (!color) continue;
        const base = baseSelector(selector);
        if (!groups.has(base)) groups.set(base, []);
        groups.get(base).push({
          selector, hovering, color, background,
          // Hovering an already selected element is a deliberate variant.
          hoverOfSelected: hovering && SELECTED_MARKER.test(selector),
          file: file.file, line: rule.line,
        });
      }
    }
  }
  const issues = [];
  for (const entries of groups.values()) {
    const hovers = entries.filter(entry => entry.hovering && !entry.hoverOfSelected);
    const selected = entries.filter(entry => !entry.hovering);
    for (const hover of hovers) {
      for (const chosen of selected) {
        if (hover.color.join() === chosen.color.join()) continue;
        if (!neutral(hover.color) || !neutral(chosen.color)) continue;
        if (!near(hover.color, chosen.color)) continue;
        issues.push({
          file: hover.file, line: hover.line, selector: hover.selector, hover: format(hover.color),
          selectedFile: chosen.file, selectedLine: chosen.line, selected: format(chosen.color),
        });
      }
    }
  }
  return issues;
}

export function trackedCssFiles() {
  const output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.css'], { encoding: 'utf8' });
  return output.split('\n').filter(Boolean).filter(file => !EXCLUDED.test(file));
}

function main() {
  const files = trackedCssFiles().map(file => ({ file, css: fs.readFileSync(file, 'utf8') }));
  if (!files.some(file => file.file === TOKENS_FILE)) throw new Error(`missing ${TOKENS_FILE}`);
  const issues = findSelectionHoverIssues(files);
  if (!issues.length) {
    console.log('selection-hover: selectable items share one neutral surface between hover and selected.');
    return 0;
  }
  console.error(`selection-hover: ${issues.length} hover surface(s) differ from the selected surface by a near-miss neutral:`);
  for (const issue of issues) {
    console.error(`  ${issue.file}:${issue.line}  ${issue.selector}  ${issue.hover}`);
    console.error(`    selected is ${issue.selected} at ${issue.selectedFile}:${issue.selectedLine}`);
  }
  console.error('Give hover the selected token (var(--chip-bg)) plus `filter: none`,');
  console.error('or move the selection to a different family (accent-soft / chip-on / ink) so the two never read as a typo.');
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main());
}
