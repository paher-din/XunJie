#!/usr/bin/env node
// `.gitignore` 忽略 `/.agents/skills/*`：那是本机的技能安装目录，只留软链。
// 把技能目录直接放在那里，它在 git 里根本不存在——本机看得见、别处 clone 下来没有，
// 而且日常 `git status` 干干净净，没有任何提示。Phonix 那一组技能就是这样丢的。
//
// 共享的技能放 `skills/<name>`，本机再软链回 `.agents/skills/<name>`。
// 只在本机用、不入库的第三方合集写进 LOCAL_ONLY，别让它们看起来像共享技能。
import { existsSync, lstatSync, readdirSync, readlinkSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** 只在本机安装、明确不入库的目录。共享技能不要加到这里。 */
export const LOCAL_ONLY = new Set([
  'context-engineering-collection',
  'impeccable',
  'prompt-engineering',
  'shadcn',
]);

export function checkSkillLinks(root) {
  const shared = join(root, 'skills');
  const installed = join(root, '.agents/skills');
  if (!existsSync(installed)) return [];
  const problems = [];
  for (const name of readdirSync(installed).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(installed, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      const target = resolve(dirname(path), readlinkSync(path));
      if (!existsSync(target) || !lstatSync(target).isDirectory()) {
        problems.push(`.agents/skills/${name}: 软链指向不存在的目录。`);
        continue;
      }
      const inside = relative(shared, target);
      if (inside.startsWith('..') || inside.split(sep).includes('..')) {
        problems.push(`.agents/skills/${name}: 软链指向 skills/ 之外（${target}），clone 下来不会有这个技能。`);
        continue;
      }
      if (!existsSync(join(target, 'SKILL.md'))) problems.push(`skills/${inside}: 缺少 SKILL.md。`);
      continue;
    }
    if (!stat.isDirectory()) continue;
    if (LOCAL_ONLY.has(name)) continue;
    problems.push(`.agents/skills/${name}: 只放在这里不会进 git。把技能移到 skills/${name}，再软链回 .agents/skills/${name}。`);
  }
  return problems;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const problems = checkSkillLinks(root);
  if (!problems.length) console.log('[check:skills] 技能目录与软链一致。');
  else {
    for (const problem of problems) console.error('[check:skills] ' + problem);
    process.exitCode = 1;
  }
}
