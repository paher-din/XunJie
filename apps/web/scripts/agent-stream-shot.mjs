import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * 开发模拟信息流的截图与帧率驱动。
 * 用法：node scripts/agent-stream-shot.mjs <outDir> [动作...]
 * 动作：student|workspace|teacher 场景名；play:<index> 播放剧本；wait:<ms>；shot:<name>；metrics:<name>
 */
const out = process.argv[2] ?? 'tmp/agent-stream'
const actions = process.argv.slice(3)
mkdirSync(out, { recursive: true })

const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
const errors = []
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
page.on('pageerror', error => errors.push(String(error)))

await page.goto('http://127.0.0.1:5180/#/dev/agent-stream', { waitUntil: 'networkidle' })
await page.waitForSelector('.agent-stream-lab', { timeout: 30000 })

const side = page.locator('.agent-stream-lab-side')
const clickSide = async label => {
  const button = side.getByRole('button', { name: label, exact: true })
  if (await button.count()) await button.first().click()
  else console.log('missing side button:', label)
}

for (const action of actions) {
  const [kind, ...rest] = action.split(':')
  const value = rest.join(':')
  if (kind === 'scenario') await clickSide(value)
  else if (kind === 'history') await clickSide(value)
  else if (kind === 'scale') await clickSide(value)
  else if (kind === 'script') { await clickSide(value); }
  else if (kind === 'play') { await clickSide(value); await page.waitForTimeout(200) }
  else if (kind === 'wait') await page.waitForTimeout(Number(value))
  else if (kind === 'shot') await page.screenshot({ path: `${out}/${value}.png`, fullPage: false })
  else if (kind === 'full') await page.screenshot({ path: `${out}/${value}.png`, fullPage: true })
  else if (kind === 'metrics') {
    const result = await page.evaluate(() => new Promise(resolve => {
      const frames = []
      let last = performance.now()
      const start = last
      const tick = now => {
        frames.push(now - last); last = now
        if (now - start < 4000) requestAnimationFrame(tick)
        else {
          const sorted = frames.slice(1).sort((a, b) => a - b)
          const sum = sorted.reduce((total, item) => total + item, 0)
          resolve({
            frames: sorted.length,
            meanMs: +(sum / sorted.length).toFixed(2),
            p95Ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(2),
            maxMs: +sorted.at(-1).toFixed(2),
            over32: sorted.filter(item => item > 32).length,
            domNodes: document.querySelectorAll('*').length,
          })
        }
      }
      requestAnimationFrame(tick)
    }))
    console.log('metrics', value, JSON.stringify(result))
  }
}

if (errors.length) console.log('console errors:\n' + errors.slice(0, 12).join('\n'))
await browser.close()
