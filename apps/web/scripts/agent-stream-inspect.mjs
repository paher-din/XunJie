import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/** 开发模拟信息流的定点检查：按选择器裁剪截图，并可读取实测几何。 */
const out = process.argv[2] ?? 'tmp/agent-stream'
const actions = process.argv.slice(3)
mkdirSync(out, { recursive: true })

const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 3 })
const errors = []
page.on('pageerror', error => errors.push(String(error)))
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })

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
  if (['scenario', 'history', 'scale', 'script', 'play'].includes(kind)) { await clickSide(value); await page.waitForTimeout(250) }
  else if (kind === 'playnow') {
    // 播放后立刻截图：等待态只有几百毫秒，不能先等一截再拍。
    const [label, name] = value.split('@')
    await clickSide(label)
    await page.waitForTimeout(160)
    await page.screenshot({ path: `${out}/${name}.png` })
  }
  else if (kind === 'wait') await page.waitForTimeout(Number(value))
  else if (kind === 'clip') {
    const [name, selector] = value.split('@')
    const element = page.locator(selector).last()
    if (await element.count()) await element.screenshot({ path: `${out}/${name}.png` })
    else console.log('missing selector:', selector)
  }
  else if (kind === 'geo') {
    const result = await page.evaluate(selector => {
      const el = document.querySelector(selector)
      if (!el) return null
      const rect = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      return { rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
        opacity: style.opacity, transform: style.transform, animation: style.animationName, transition: style.transitionProperty }
    }, value)
    console.log('geo', value, JSON.stringify(result))
  }
  else if (kind === 'eval') console.log('eval', value, JSON.stringify(await page.evaluate(value)))
  else if (kind === 'shot') await page.screenshot({ path: `${out}/${value}.png` })
}

if (errors.length) console.log('errors:\n' + errors.slice(0, 10).join('\n'))
await browser.close()
