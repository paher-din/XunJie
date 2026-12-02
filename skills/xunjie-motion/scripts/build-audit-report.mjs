#!/usr/bin/env node
/**
 * 把审查候选 JSON 渲染成单文件交互页。
 * 用法：
 *   node skills/xunjie-motion/scripts/build-audit-report.mjs <candidates.json> [output.html]
 * 默认输出：tmp/循阶动效审查.html
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.join(HERE, '..', 'assets', 'audit-report-template.html');

const input = process.argv[2];
if (!input) {
  console.error('用法：node skills/xunjie-motion/scripts/build-audit-report.mjs <candidates.json> [output.html]');
  process.exit(1);
}
const output = process.argv[3] || path.join('tmp', '循阶动效审查.html');

let raw;
try {
  raw = JSON.parse(fs.readFileSync(input, 'utf8'));
} catch (error) {
  console.error(`读取 JSON 失败：${error.message}`);
  process.exit(1);
}

const data = raw && typeof raw === 'object' ? raw : {};
const meta = data.meta && typeof data.meta === 'object' ? data.meta : {};
const items = Array.isArray(data.items) ? data.items : [];
if (items.length === 0) {
  console.error('items 为空：至少给一条候选。');
  process.exit(1);
}

const ids = new Set();
try {
  items.forEach((item, index) => {
    const label = `items[${index}]`;
    if (!item || typeof item !== 'object') throw new Error(`${label} 不是对象`);
    if (!item.id) throw new Error(`${label} 缺少 id`);
    if (!item.title) throw new Error(`${label} 缺少 title`);
    if (!item.current) throw new Error(`${label} 缺少 current（现状）`);
    if (!Array.isArray(item.after) || item.after.length === 0) throw new Error(`${label} 缺少 after 数组（改动后）`);
    if (!item.benefitDetail || !String(item.benefitDetail).trim()) throw new Error(`${label} 缺少 benefitDetail（改完有什么用，用自然语言写用户收益）`);
    if (item.benefit != null && !['高', '中', '低'].includes(String(item.benefit))) throw new Error(`${label} 的 benefit 只能是 高 / 中 / 低`);
    if (!Number.isFinite(Number(item.rank))) throw new Error(`${label} 缺少数字 rank（优先级顺序）`);
    const id = String(item.id);
    if (ids.has(id)) throw new Error(`重复 id：${id}`);
    ids.add(id);
  });
} catch (error) {
  console.error(`候选校验失败：${error.message}`);
  process.exit(1);
}

const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

const normalized = {
  meta: {
    title: String(meta.title || '循阶 · 连续性动效审查'),
    subtitle: String(meta.subtitle || '逐页扫描得到的连续性改造候选；勾选后生成可粘贴回对话的施工指令。'),
    scope: String(meta.scope || 'apps/web/src + packages/ui/src'),
    generatedAt: String(meta.generatedAt || today),
    owner: String(meta.owner || ''),
    storageKey: String(meta.storageKey || 'xunjie-motion'),
    constraints: Array.isArray(meta.constraints) ? meta.constraints : []
  },
  items: items.map((item, index) => ({
    ...item,
    id: String(item.id),
    rank: Number(item.rank ?? index + 1),
    patterns: Array.isArray(item.patterns) ? item.patterns : (item.patterns ? [item.patterns] : []),
    after: Array.isArray(item.after) ? item.after : [item.after],
    acceptance: Array.isArray(item.acceptance) ? item.acceptance : (item.acceptance ? [item.acceptance] : []),
    tags: Array.isArray(item.tags) ? item.tags : (item.tags ? [item.tags] : []),
    benefit: String(item.benefit || '中'),
    benefitDetail: String(item.benefitDetail)
  }))
};

const template = fs.readFileSync(TEMPLATE, 'utf8');
const payload = JSON.stringify(normalized).replace(/</g, '\\u003c');
const title = String(normalized.meta.title).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let html = template
  .replace('<!--__AUDIT_DATA__-->', `<script>window.__AUDIT_DATA__ = ${payload};</script>`)
  .replace(/<title>.*?<\/title>/, `<title>${title}</title>`);

fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, html, 'utf8');
console.log(`已生成 ${path.resolve(output)}（${normalized.items.length} 条候选）`);
