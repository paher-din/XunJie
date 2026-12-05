#!/usr/bin/env node
// 浏览器验收只允许打构建出来的产品运行时。
// 旧版准备夹具曾经让 465 条用例挂在一个没有用户的界面上，页面一删全部失效；这道检查拦住第二套入口回来。
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = process.cwd();
const failures = [];

/** 开发服务器与旧夹具的痕迹；出现在验收配置或用例里即视为又接了一套并行界面。 */
const banned = [
  { pattern: /dev:prep/, reason: '旧版准备夹具脚本' },
  { pattern: /PREP_BUILD/, reason: '旧版准备构建开关' },
  { pattern: /XUNJIE_E2E_(?:PREP|REAL|RESTART)_PORT/, reason: '开发服务器端口覆盖' },
  { pattern: /(?:localhost|127\.0\.0\.1):(?:5180|5601|5602|5611)/, reason: '开发服务器地址' },
];

/** 缺文件视为这一项不适用：检查脚本也会跑在只含部分目录的夹具树上。 */
function read(relative) {
  const absolute = path.join(root, relative);
  return fs.existsSync(absolute) ? fs.readFileSync(absolute, 'utf8') : '';
}

function listFiles(directory) {
  const absolute = path.join(root, directory);
  if (!fs.existsSync(absolute)) return [];
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap(entry => {
    const relative = path.posix.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(relative) : [relative];
  });
}

const config = read('apps/web/playwright.config.ts');
if (/webServer\s*:/.test(config)) failures.push('apps/web/playwright.config.ts: 验收配置又拉起了 webServer，浏览器验收必须直接打 dist-runtime');

for (const manifest of ['package.json', 'apps/web/package.json']) {
  if (/\"dev:prep\"\s*:/.test(read(manifest))) failures.push(`${manifest}: 又出现了 dev:prep 脚本`);
}

for (const file of listFiles('apps/web/e2e')) {
  if (!/\.(?:ts|tsx|mjs|js)$/.test(file)) continue;
  const source = read(file);
  for (const { pattern, reason } of banned) {
    const matched = pattern.exec(source);
    if (matched) failures.push(`${file}: 出现${reason}（${matched[0]}）`);
  }
}

// 产品验收只养在夜间任务里：常规 CI 每次提交都跑一遍会让反馈变慢，也挡不住真正的漂移。
const nightlyWorkflow = '.github/workflows/nightly-e2e.yml';
for (const file of listFiles('.github/workflows')) {
  if (!/\.ya?ml$/.test(file)) continue;
  if (!/test:e2e|playwright\s+test/.test(read(file))) continue;
  if (file === nightlyWorkflow) continue;
  failures.push(`${file}: 浏览器验收只允许在 ${nightlyWorkflow} 里跑，常规 CI 不跑 E2E`);
}
if (/^\s{2}(?:push|pull_request):/m.test(read(nightlyWorkflow))) {
  failures.push(`${nightlyWorkflow}: 夜间任务不得被 push / pull_request 触发，否则等于给常规 CI 加负担`);
}

if (failures.length) {
  console.error('check:e2e-surface 失败：');
  for (const failure of failures) console.error(`  ${failure}`);
  process.exitCode = 1;
} else console.log('check:e2e-surface: 浏览器验收只打产品运行时。');
