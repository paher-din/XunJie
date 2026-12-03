#!/usr/bin/env node
/**
 * 静态动效扫描：找布局属性动画、四档外时长、减少动效覆盖与关键帧清单。
 * 只给线索，不替代读代码。用法：
 *   node .agents/skills/xunjie-motion/scripts/scan-motion.mjs
 *   node .agents/skills/xunjie-motion/scripts/scan-motion.mjs --root apps/web/src --strict
 */
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_ROOTS = ['apps/web/src', 'packages/ui/src'];
const EXT = new Set(['.css', '.tsx', '.ts', '.jsx', '.js']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'coverage', '.verification', '.turbo']);
const ALLOWED_MS = new Set([0, 150, 240, 350, 500]);
const LAYOUT_PROPS = /\b(width|height|top|left|right|bottom|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|grid-template-[a-z]+|font-size|line-height|inset)\b/;
const DECL = /(?:^|[\s;{])(transition|transition-property|transition-duration|animation|animation-duration)\s*:\s*([^;{}]+)/;
const TIME = /(\d*\.?\d+)(ms|s)\b/g;

// 逗号分段时跳过 cubic-bezier(...) 内部的逗号
function splitSegments(value) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      out.push(value.slice(start, i));
      start = i + 1;
    }
  }
  out.push(value.slice(start));
  return out;
}

// transition/animation 简写里，每段第一个时间是时长，第二个是延迟
function durationsOf(prop, value) {
  const segments = prop.endsWith('-duration') ? [value] : splitSegments(value);
  const result = [];
  for (const segment of segments) {
    const times = [...segment.matchAll(TIME)].map((m) => {
      const n = Number(m[1]);
      return m[2] === 's' ? n * 1000 : n;
    });
    if (times.length > 0) result.push(Math.round(times[0]));
  }
  return result;
}

const opts = { roots: [], strict: false };
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === '--strict') opts.strict = true;
  else if (arg === '--root') opts.roots.push(process.argv[++i]);
  else if (arg.startsWith('--root=')) opts.roots.push(arg.slice(7));
}
if (opts.roots.length === 0) opts.roots = DEFAULT_ROOTS;

const files = [];
function walk(target) {
  if (!fs.existsSync(target)) return;
  const stat = fs.statSync(target);
  if (stat.isFile()) {
    if (EXT.has(path.extname(target))) files.push(target);
    return;
  }
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.') {
      if (SKIP_DIRS.has(entry.name)) continue;
    }
    if (SKIP_DIRS.has(entry.name)) continue;
    walk(path.join(target, entry.name));
  }
}
for (const root of opts.roots) walk(root);

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

const layoutHits = [];
const keyframeLayoutHits = [];
const offTokenHits = [];
const allHits = [];
const keyframes = new Map();
let declarations = 0;
let reducedMotion = 0;
let viewTransitions = 0;
let startingStyle = 0;
let willChange = 0;
const scanned = [];

for (const file of files) {
  const raw = fs.readFileSync(file, 'utf8');
  if (!/transition|animation|@keyframes|prefers-reduced-motion|view-transition-name|@starting-style/.test(raw)) continue;
  scanned.push(file);
  const lines = stripComments(raw).split('\n');
  const beforeReduced = (raw.match(/prefers-reduced-motion/g) || []).length;
  reducedMotion += beforeReduced;
  viewTransitions += (raw.match(/view-transition-name/g) || []).length;
  startingStyle += (raw.match(/@starting-style/g) || []).length;
  willChange += (raw.match(/will-change\s*:/g) || []).length;

  lines.forEach((line, idx) => {
    const text = line.trim();
    if (!text || text.startsWith('//') || text.startsWith('*')) return;
    const match = text.match(DECL);
    if (!match) return;
    declarations++;
    const prop = match[1];
    const value = match[2].trim();
    const at = `${file}:${idx + 1}`;
    if (/\ball\b/.test(value)) allHits.push({ at, prop, value });
    if (LAYOUT_PROPS.test(value)) layoutHits.push({ at, prop, value });

    const durs = durationsOf(prop, value);
    for (const ms of durs) {
      if (ALLOWED_MS.has(ms)) continue;
      // 20–50ms 只用于延迟与错峰，不算新时长档；长循环动画按白名单人工确认
      if (ms <= 50) continue;
      offTokenHits.push({ at, prop, value, ms });
    }
  });

  // 关键帧体内的布局属性（如 max-height 手风琴）同样会触发逐帧布局
  lines.forEach((line, idx) => {
    const start = line.match(/@keyframes\s+([\w-]+)/);
    if (!start) return;
    let depth = 0;
    let opened = false;
    for (let j = idx; j < lines.length; j++) {
      const row = lines[j];
      for (const ch of row) {
        if (ch === '{') {
          depth++;
          opened = true;
        } else if (ch === '}') {
          depth--;
        }
      }
      const prop = row.match(/^\s*(width|height|top|left|right|bottom|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|grid-template-[a-z]+|font-size|line-height|inset)\s*:/);
      if (prop) {
        keyframeLayoutHits.push({ at: `${file}:${j + 1}`, prop: `@keyframes ${start[1]} → ${prop[1]}`, value: row.trim() });
      }
      if (opened && depth === 0) break;
    }
  });

  for (const m of raw.matchAll(/@keyframes\s+([\w-]+)/g)) {
    const name = m[1];
    keyframes.set(name, (keyframes.get(name) || 0) + 1);
  }
}

const unique = (rows) => {
  const seen = new Set();
  return rows.filter((r) => {
    const k = `${r.at}|${r.value}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

function section(title, rows, render, limit = 80) {
  const list = unique(rows);
  console.log(`\n## ${title}（${list.length}）`);
  if (list.length === 0) return console.log('无');
  list.slice(0, limit).forEach((r) => console.log(`- ${render(r)}`));
  if (list.length > limit) console.log(`- …另有 ${list.length - limit} 条，见源文件`);
}

console.log('# 动效静态扫描');
console.log(`\n扫描根：${opts.roots.join(', ')}`);
console.log(`命中文件：${scanned.length} / ${files.length}；transition/animation 声明：${declarations}`);
console.log(`prefers-reduced-motion 声明：${reducedMotion}；@starting-style：${startingStyle}；view-transition-name：${viewTransitions}；will-change：${willChange}`);
console.log(`@keyframes：${keyframes.size} 个`);

section('布局属性动画（高风险）', layoutHits, (r) => `\`${r.at}\` — \`${r.prop}: ${r.value}\``);
section('关键帧里的布局属性（高风险）', keyframeLayoutHits, (r) => `\`${r.at}\` — \`${r.prop}\` — \`${r.value}\``);
section('transition: all（可能夹带布局属性）', allHits, (r) => `\`${r.at}\` — \`${r.prop}: ${r.value}\``);
section('四档外的时长（需确认是延迟还是白名单）', offTokenHits, (r) => `\`${r.at}\` — ${r.ms}ms — \`${r.prop}: ${r.value}\``);
section('关键帧', [...keyframes.entries()].map(([name, count]) => ({ at: name, value: `${count} 处` })), (r) => `\`${r.at}\`（${r.value}）`);

if (keyframes.size === 0) console.log('\n提示：没有关键帧不代表没有动效，CSS transition 与 JS FLIP 需继续读代码确认。');
if (reducedMotion === 0) console.log('\n警告：未发现 prefers-reduced-motion，确认是否存在全局降级。');

if (opts.strict && (layoutHits.length > 0 || keyframeLayoutHits.length > 0)) process.exitCode = 1;
