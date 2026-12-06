import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pathFromRoot = (value, fallback) => resolve(repoRoot, value?.trim() || fallback);
const reportPath = pathFromRoot(process.env.XUNJIE_E2E_JSON, 'apps/web/test-results/report.json');
const summaryPath = pathFromRoot(process.env.XUNJIE_E2E_SUMMARY, 'apps/web/test-results/nightly-e2e-summary.json');
const markdownPath = summaryPath.replace(/\.json$/i, '') + '.md';
const runUrl = process.env.RUN_URL?.trim() || '';
const minTests = Number(process.env.XUNJIE_E2E_MIN_TESTS) || 0;

function command(binary, args) {
  try {
    return execFileSync(binary, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim().split('\n')[0];
  } catch {
    return 'unknown';
  }
}

function readJson(path) {
  try {
    return { value: JSON.parse(readFileSync(path, 'utf8')) };
  } catch (error) {
    return { error: error.message };
  }
}

function collectTests(suite, file, tests) {
  const currentFile = suite.file ?? file;
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      const results = test.results ?? [];
      const failed = results.find(result => result.status === 'failed');
      const errors = failed?.errors ?? (failed?.error ? [failed.error] : []);
      tests.push({
        file: currentFile ?? 'unknown',
        title: spec.title ?? 'untitled',
        project: test.projectName ?? 'unknown',
        status: test.status ?? 'unknown',
        duration: results.reduce((sum, result) => sum + (result.duration ?? 0), 0),
        error: errors.map(error => error?.message).filter(Boolean).join('\n'),
      });
    }
  }
  for (const child of suite.suites ?? []) collectTests(child, currentFile, tests);
}

function formatDuration(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return '0s';
  const seconds = milliseconds / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

function displayFile(file) {
  return relative(repoRoot, resolve(repoRoot, file)).split(sep).join('/');
}

function truncate(value, length = 240) {
  const line = String(value ?? '').replace(/\s+/g, ' ').trim();
  return line.length > length ? line.slice(0, length - 1) + '…' : line;
}

const playwrightVersion = (() => {
  const loaded = readJson(join(repoRoot, 'node_modules/@playwright/test/package.json'));
  return loaded.value?.version ?? 'unknown';
})();
const chrome = process.platform === 'darwin'
  ? command('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--version'])
  : command('google-chrome', ['--version']);
const postgresBinary = process.env.XUNJIE_PRODUCT_POSTGRES_BIN
  ? join(process.env.XUNJIE_PRODUCT_POSTGRES_BIN, process.platform === 'win32' ? 'postgres.exe' : 'postgres')
  : 'postgres';
const environment = {
  commit: process.env.GITHUB_SHA?.slice(0, 12) || command('git', ['rev-parse', '--short', 'HEAD']),
  os: process.platform === 'darwin' ? `macOS ${command('sw_vers', ['-productVersion'])}` : command('uname', ['-sr']),
  runner: process.env.ImageOS || process.env.RUNNER_OS || process.platform,
  arch: process.env.RUNNER_ARCH || process.arch,
  node: process.version,
  npm: command('npm', ['-v']),
  playwright: playwrightVersion,
  chrome,
  postgres: command(postgresBinary, ['--version']),
};

const loaded = readJson(reportPath);
const parseError = loaded.error ? `Playwright JSON 报告无法读取: ${loaded.error}` : '';
const report = loaded.value;
const tests = [];
const globalErrors = [];
if (report) {
  for (const suite of report.suites ?? []) collectTests(suite, '', tests);
  for (const error of report.errors ?? []) {
    if (error?.message) globalErrors.push(error.message);
  }
}
const stats = report?.stats ?? {};
const failed = tests.filter(test => test.status === 'unexpected');
const skipped = tests.filter(test => test.status === 'skipped');
const flaky = tests.filter(test => test.status === 'flaky');
const unexpected = Math.max(Number(stats.unexpected) || 0, failed.length);
const skippedCount = Math.max(Number(stats.skipped) || 0, skipped.length);
const flakyCount = Math.max(Number(stats.flaky) || 0, flaky.length);
const expectedCount = Number(stats.expected) || 0;
const total = expectedCount + unexpected + skippedCount + flakyCount;
const passed = expectedCount || Math.max(0, total - unexpected - skippedCount - flakyCount);
const coverageOk = total >= minTests;
const ok = Boolean(report) && !parseError && globalErrors.length === 0
  && unexpected === 0 && skippedCount === 0 && flakyCount === 0 && total > 0 && coverageOk;
const slowest = [...tests].filter(test => test.duration > 0)
  .sort((left, right) => right.duration - left.duration).slice(0, 5);
const generatedAt = new Date().toISOString();

const lines = [
  '## nightly-e2e',
  '',
  `- 结论: ${ok ? '通过' : '失败'}`,
  `- 用例: ${passed} 通过, ${unexpected} 失败, ${skippedCount} 跳过, ${flakyCount} flaky`,
  `- 覆盖: ${total} 条${minTests ? `, 下限 ${minTests} 条` : ''}`,
  `- 用时: ${formatDuration(Number(stats.duration) || tests.reduce((sum, test) => sum + test.duration, 0))}`,
  `- 提交: \`${environment.commit}\``,
  `- 运行: ${runUrl ? runUrl : '本地运行'}`,
];
if (!report) lines.push('- 报告: 未生成，测试进程可能在出报告前退出。');
if (parseError) lines.push(`- 报告: ${parseError}`);
if (!coverageOk) {
  lines.push('', `覆盖低于下限: 只跑了 ${total} 条，至少应有 ${minTests} 条。`);
}
if (globalErrors.length) {
  lines.push('', '### 全局错误', '');
  for (const error of globalErrors.slice(0, 10)) lines.push(`- ${truncate(error)}`);
}
if (failed.length) {
  lines.push('', '### 失败', '');
  for (const test of failed.slice(0, 20)) {
    lines.push(`- \`${displayFile(test.file)}\` › ${test.title} (\`${test.project}\`)`);
    if (test.error) lines.push(`  - ${truncate(test.error)}`);
  }
}
if (skipped.length) {
  lines.push('', '### 跳过', '');
  for (const test of skipped.slice(0, 20)) lines.push(`- \`${displayFile(test.file)}\` › ${test.title}`);
}
if (flaky.length) {
  lines.push('', '### flaky', '');
  for (const test of flaky.slice(0, 20)) lines.push(`- \`${displayFile(test.file)}\` › ${test.title}`);
}
if (slowest.length) {
  lines.push('', '### 最慢', '');
  for (const test of slowest) lines.push(`- ${formatDuration(test.duration)} \`${displayFile(test.file)}\` › ${test.title}`);
}
lines.push(
  '', '### 环境', '',
  `- ${environment.runner} / ${environment.arch} / ${environment.os}`,
  `- Node ${environment.node}, npm ${environment.npm}`,
  `- ${environment.chrome}`,
  `- ${environment.postgres}`,
  `- Playwright ${environment.playwright}`,
);

const markdown = lines.join('\n') + '\n';
const summary = {
  version: 1,
  ok,
  generatedAt,
  runUrl,
  environment,
  stats: {
    total,
    minTests,
    expected: passed,
    unexpected,
    skipped: skippedCount,
    flaky: flakyCount,
    duration: Number(stats.duration) || 0,
  },
  failed: failed.map(({ file, title, project, error }) => ({ file: displayFile(file), title, project, error: truncate(error, 1000) })),
  skipped: skipped.map(({ file, title, project }) => ({ file: displayFile(file), title, project })),
  flaky: flaky.map(({ file, title, project }) => ({ file: displayFile(file), title, project })),
  slowest: slowest.map(({ file, title, project, duration }) => ({ file: displayFile(file), title, project, duration })),
  errors: globalErrors.map(error => truncate(error, 1000)),
  reportPath: relative(repoRoot, reportPath).split(sep).join('/'),
};
if (!report) summary.errors.push('Playwright JSON 报告未生成');

mkdirSync(dirname(summaryPath), { recursive: true });
writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n');
writeFileSync(markdownPath, markdown);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
console.log(markdown);
console.log(`Summary: ${summaryPath}`);
if (!ok) process.exitCode = 1;
