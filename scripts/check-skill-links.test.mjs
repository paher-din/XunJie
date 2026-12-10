import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { checkSkillLinks } from './check-skill-links.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'xunjie-skill-links-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = path => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), '# skill\n');
  };
  return { root, write };
}

test('accepts a shared skill installed through a link into skills/', t => {
  const { root, write } = fixture(t);
  write('skills/phoenix-evals/SKILL.md');
  mkdirSync(join(root, '.agents/skills'), { recursive: true });
  symlinkSync('../../skills/phoenix-evals', join(root, '.agents/skills/phoenix-evals'));
  assert.deepEqual(checkSkillLinks(root), []);
});

test('rejects a real directory that git ignores, naming where it should live', t => {
  const { root, write } = fixture(t);
  write('.agents/skills/phoenix-evals/SKILL.md');
  const problems = checkSkillLinks(root);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /phoenix-evals/);
  assert.match(problems[0], /skills\/phoenix-evals/);
});

test('rejects dangling links, links outside skills/ and targets without SKILL.md', t => {
  const { root, write } = fixture(t);
  write('skills/empty/index.md');
  mkdirSync(join(root, '.agents/skills'), { recursive: true });
  symlinkSync('../../skills/missing', join(root, '.agents/skills/missing'));
  symlinkSync('../outside', join(root, '.agents/skills/outside'));
  mkdirSync(join(root, '.agents/outside'), { recursive: true });
  symlinkSync('../../skills/empty', join(root, '.agents/skills/empty'));
  const problems = checkSkillLinks(root);
  assert.equal(problems.length, 3);
  assert.match(problems.join('\n'), /不存在的目录/);
  assert.match(problems.join('\n'), /skills\/ 之外/);
  assert.match(problems.join('\n'), /缺少 SKILL.md/);
});

test('leaves the local-only collections alone', t => {
  const { root, write } = fixture(t);
  write('.agents/skills/shadcn/SKILL.md');
  write('.agents/skills/context-engineering-collection/README.md');
  assert.deepEqual(checkSkillLinks(root), []);
});
