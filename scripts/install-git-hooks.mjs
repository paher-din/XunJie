#!/usr/bin/env node
// 把版本库里的 .githooks 设为 Git 的钩子目录；npm install / npm ci 的 prepare 阶段自动执行。
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const root = process.cwd();
if (process.env.CI) {
  console.log('[hooks] CI 环境不安装本地钩子。');
  process.exit(0);
}
const hooks = join(root, '.githooks');
if (!existsSync(hooks)) process.exit(0);
try {
  execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, stdio: 'ignore' });
} catch {
  process.exit(0); // 不是 Git 工作区（例如被当作依赖安装）时什么都不做。
}
execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root });
for (const hook of readdirSync(hooks)) chmodSync(join(hooks, hook), 0o755);
console.log('[hooks] core.hooksPath = .githooks');
