import { defineConfig, devices } from '@playwright/test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { evidenceDirectory } from './e2e/evidence'

const evidence = evidenceDirectory()
const explicitOutput = process.argv.some(value => value === '--output' || value.startsWith('--output='))
const explicitTrace = process.argv.some((value, index) => value.startsWith('--trace=')
  ? value !== '--trace=off' : value === '--trace' && process.argv[index + 1] !== 'off')
const retainOutput = Boolean(evidence || explicitOutput || explicitTrace)
const outputDir = evidence ? join(evidence, 'playwright') : retainOutput
  ? resolve('test-results') : join(tmpdir(), 'xunjie-playwright-' + randomUUID())
if (!retainOutput) process.once('exit', () => {
  try { rmSync(outputDir, { recursive: true, force: true }) }
  catch (error) { console.error('Playwright temporary output cleanup failed:', error); process.exitCode ||= 1 }
})

/**
 * 正式产品 UI 的浏览器验收。
 *
 * 用例直接以 `dist-runtime` 与原生 PostgreSQL 启动产品运行时，不再拉起旧版准备夹具。
 * 组件实屏仍由 `/ui-catalog.html` 提供。
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  // 产品运行时每个文件都自带数据库与端口，串行跑避免共享浏览器资源争用。
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir,
  preserveOutput: retainOutput ? 'always' : 'never',
  use: {
    trace: retainOutput ? 'retain-on-failure' : 'off',
  },
  projects: [{
    name: 'chromium',
    // 默认用 Playwright 自带的 Chromium；验收真实 Chrome 时设 XUNJIE_E2E_BROWSER_CHANNEL=chrome。
    use: { ...devices['Desktop Chrome'], ...(process.env.XUNJIE_E2E_BROWSER_CHANNEL
      ? { channel: process.env.XUNJIE_E2E_BROWSER_CHANNEL, userAgent: undefined }
      : {}) },
  }],
})
