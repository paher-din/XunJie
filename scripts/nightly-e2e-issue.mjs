import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const summaryPath = resolve(repoRoot, process.env.XUNJIE_E2E_SUMMARY?.trim() || 'apps/web/test-results/nightly-e2e-summary.json');
const runUrl = process.env.RUN_URL?.trim() || '';
const acceptanceOutcome = process.env.ACCEPTANCE_OUTCOME?.trim() || 'missing';
const summaryOutcome = process.env.SUMMARY_OUTCOME?.trim() || 'missing';
const uploadOutcome = process.env.UPLOAD_OUTCOME?.trim() || 'missing';
const dryRun = process.argv.includes('--dry-run');
const title = '[nightly-e2e] 红灯';

function readSummary() {
  if (!existsSync(summaryPath)) return undefined;
  try {
    return JSON.parse(readFileSync(summaryPath, 'utf8'));
  } catch (error) {
    return { ok: false, errors: [`摘要无法读取: ${error.message}`] };
  }
}

function gh(args) {
  return execFileSync('gh', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 16 * 1024 * 1024,
    env: process.env,
  }).trim();
}

function openIssues() {
  try {
    const output = gh(['issue', 'list', '--state', 'open', '--limit', '100', '--json', 'number,title']);
    return JSON.parse(output).filter(issue => issue.title === title);
  } catch (error) {
    if (dryRun) {
      console.warn(`Could not read issues in dry-run: ${error.message}`);
      return [];
    }
    throw error;
  }
}

function failureBody(summary) {
  const environment = summary?.environment ?? {};
  const stats = summary?.stats ?? {};
  const lines = [
    'nightly-e2e 最近一次运行失败。',
    '',
    `- 运行: ${runUrl || 'unknown'}`,
    `- 阶段: acceptance=${acceptanceOutcome}, summary=${summaryOutcome}, upload=${uploadOutcome}`,
    `- 提交: \`${environment.commit ?? 'unknown'}\``,
    `- 用例: ${stats.expected ?? 0} 通过, ${stats.unexpected ?? 0} 失败, ${stats.skipped ?? 0} 跳过, ${stats.flaky ?? 0} flaky`,
    `- 环境: ${environment.runner ?? 'unknown'} / ${environment.arch ?? 'unknown'} / ${environment.os ?? 'unknown'}`,
    `- 版本: Node ${environment.node ?? 'unknown'}, ${environment.chrome ?? 'Chrome unknown'}, ${environment.postgres ?? 'PostgreSQL unknown'}`,
    '',
  ];
  if (summary?.failed?.length) {
    lines.push('失败用例:', '');
    for (const test of summary.failed.slice(0, 20)) {
      lines.push(`- \`${test.file}\` › ${test.title} (\`${test.project}\`)`);
      if (test.error) lines.push(`  - ${String(test.error).replace(/\s+/g, ' ').slice(0, 300)}`);
    }
    lines.push('');
  }
  if (summary?.errors?.length) {
    lines.push('错误:', '');
    for (const error of summary.errors.slice(0, 10)) lines.push(`- ${String(error).replace(/\s+/g, ' ').slice(0, 300)}`);
    lines.push('');
  }
  if (!summary) lines.push('摘要未生成，请查看运行日志。', '');
  lines.push('完整报告和 trace 在运行页的 nightly-e2e-results artifact。');
  return lines.join('\n');
}

const summary = readSummary();
const failed = acceptanceOutcome !== 'success' || summaryOutcome !== 'success'
  || uploadOutcome !== 'success' || summary?.ok === false;
const issues = openIssues();

if (!failed) {
  if (!issues.length) {
    console.log('nightly-e2e is green; no open issue to close.');
    process.exitCode = 0;
  } else {
    for (const issue of issues) {
      if (dryRun) {
        console.log(`[dry-run] close issue #${issue.number}`);
      } else {
        gh(['issue', 'close', String(issue.number), '--comment', `nightly-e2e 已恢复: ${runUrl || 'unknown'}`]);
        console.log(`Closed issue #${issue.number}.`);
      }
    }
  }
} else {
  const body = failureBody(summary);
  if (issues.length) {
    const issue = issues[0];
    if (dryRun) {
      console.log(`[dry-run] update issue #${issue.number}`);
      console.log(body);
    } else {
      gh(['issue', 'edit', String(issue.number), '--body', body]);
      console.log(`Updated issue #${issue.number}.`);
    }
  } else if (dryRun) {
    console.log('[dry-run] create issue');
    console.log(body);
  } else {
    gh(['issue', 'create', '--title', title, '--body', body]);
    console.log('Created nightly-e2e issue.');
  }
}
