import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * 优化前后对比素材采集：同一条模拟信息流、同一套脚本，只换产品代码。
 * 用法：node scripts/agent-stream-record.mjs <outDir> <label>
 * label 进文件名（before / after）。静态态出 png，动态态出 webm，后续 ffmpeg 统一裁切转码。
 */
const out = process.argv[2] ?? '/tmp/xj-cmp/raw'
const label = process.argv[3] ?? 'shot'
mkdirSync(out, { recursive: true })

const URL = 'http://127.0.0.1:5180/#/dev/agent-stream'
const VIEWPORT = { width: 1440, height: 900 }
const browser = await chromium.launch({ channel: 'chrome' })

async function openPage(context) {
  const page = await context.newPage()
  await page.goto(URL, { waitUntil: 'networkidle' })
  await page.waitForSelector('.agent-stream-lab')
  return page
}

const press = (page, name) => page.evaluate(name => {
  const button = [...document.querySelectorAll('.agent-stream-lab-side button')].find(item => item.textContent?.trim() === name)
  if (!button) throw new Error('no lab button ' + name)
  button.click()
}, name)

/** 剧本按钮在各场景侧栏里，切场景要先点场景再点剧本。 */
async function play(page, name, scene) {
  if (scene) { await press(page, scene); await page.waitForTimeout(400) }
  await press(page, name)
}

// 回合落定：助手消息不再是 streaming（settled / stopped / failed）
const settled = page => page.locator('div[data-message-id]:has(.chat-message.agent):not([data-state="streaming"])').first()

// 一轮在页面上的完整矩形：轨迹挂在用户消息容器里、正文在助手容器里，按 turnId 合并
const turnRect = page => page.evaluate(() => {
  const agent = [...document.querySelectorAll('.chat-message.agent')].pop()
  const owner = agent?.closest('div[data-message-id]')
  const turnId = owner?.getAttribute('data-turn-id')
  const parts = [...document.querySelectorAll(`div[data-turn-id="${turnId}"]`)]
  if (!parts.length) throw new Error('no turn')
  const boxes = parts.map(part => part.getBoundingClientRect())
  const left = Math.min(...boxes.map(box => box.left)), right = Math.max(...boxes.map(box => box.right))
  const top = Math.min(...boxes.map(box => box.top)), bottom = Math.max(...boxes.map(box => box.bottom))
  return { x: left, y: top, width: right - left, height: bottom - top }
})

/** 截这一轮的开头：轨迹行 + 正文头几段。先把它顶到视野上沿，再截到视口底部。 */
async function shotTurnTop(page, file) {
  await page.evaluate(() => {
    const agent = [...document.querySelectorAll('.chat-message.agent')].pop()
    const block = agent?.closest('div[data-message-id]')
    block?.scrollIntoView({ block: 'start' })
    // 顶部留一点白，不要让用户气泡贴着裁切边
    for (let node = block?.parentElement; node && node !== document.body; node = node.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) {
        node.scrollTop -= 24
        break
      }
    }
  })
  await page.waitForTimeout(300)
  const rect = await turnRect(page)
  // 四周留一圈白：图的边缘不要正好压住气泡
  const pad = 18
  const y = Math.max(0, Math.round(rect.y) - pad)
  const height = Math.min(Math.round(rect.height) + pad * 2, VIEWPORT.height - y - 4, 780)
  await page.screenshot({ path: file, clip: { x: Math.round(rect.x) - pad, y,
    width: Math.round(rect.width) + pad * 2, height } })
}

/** 截这一轮的尾巴：被叫停标记、失败提示都在末尾。 */
/** 尾巴用跟随滚动停下来的自然位置：输入框浮在滚动区上面，不能把内容顶到它底下。 */
async function shotTurnTail(page, file, height = 320) {
  const rect = await turnRect(page)
  const dock = await page.locator('.composer-anchor').boundingBox()
  const bottom = Math.min(dock ? Math.round(dock.y) - 8 : VIEWPORT.height - 4, Math.round(rect.y + rect.height))
  await page.screenshot({ path: file, clip: { x: Math.round(rect.x) - 18, y: Math.max(0, bottom - height),
    width: Math.round(rect.width) + 36, height: Math.min(height, bottom) } })
}

/** 同一个屏幕窗口：输入框上方最后一屏。前后两版都按这个位置截，看的就是「停住那一刻用户看到什么」。 */
async function shotAboveDock(page, file, height = 300) {
  const rect = await turnRect(page)
  const dock = await page.locator('.composer-anchor').boundingBox()
  const bottom = dock ? Math.round(dock.y) - 8 : VIEWPORT.height - 8
  await page.screenshot({ path: file, clip: { x: Math.round(rect.x), y: bottom - height,
    width: Math.round(rect.width), height } })
}

/** 固定窗口：前后两版截同一块屏幕，框一样大，才好并排看。 */
async function shotWindow(page, selector, file, w = 380, h = 120) {
  const box = await page.locator(selector).first().boundingBox()
  if (!box) throw new Error('no box for ' + selector)
  // 左对齐到正文栏，跟读者在界面里看到的位置一致
  const column = await page.locator('.composer-anchor').boundingBox()
  const left = (column ? column.x : box.x) - 18
  const cy = box.y + box.height / 2
  await page.screenshot({ path: file, clip: {
    x: Math.max(0, Math.round(left)), y: Math.max(0, Math.round(cy - h / 2)), width: w, height: h,
  } })
}

// 小元素（一行等待态）单独截出来没有上下文，按它四周留白裁一块
async function shotAround(page, selector, file, pad = 30) {
  const [left, top, right, bottom] = Array.isArray(pad) ? pad : [pad, pad, pad, pad]
  const box = await page.locator(selector).first().boundingBox()
  if (!box) throw new Error('no box for ' + selector)
  await page.screenshot({ path: file, clip: {
    x: Math.max(0, box.x - left), y: Math.max(0, box.y - top), width: box.width + left + right, height: box.height + top + bottom,
  } })
}

const stills = [
  // 等待态：点播放后第一拍，这一轮还没吐出任何东西
  { name: 'waiting', run: async page => {
    await play(page, '多工具回合：先读资料再回答')
    await page.waitForSelector('.turn-status', { timeout: 4000 })
    await shotWindow(page, '.turn-status', `${out}/${label}-waiting.png`, 380, 120)
  } },
  // 工具执行中：两条工具行同时在场，标题还在进行时
  { name: 'tools', run: async page => {
    await play(page, '多工具回合：先读资料再回答')
    await page.waitForTimeout(2750)
    // 轨迹右侧的状态芯片几乎贴着元素边，四周留一圈白再截
    await shotAround(page, '.agent-trace', `${out}/${label}-tools.png`, 18)
  } },
  // 落定之后整轮的样子：轨迹收成一行，还是留一堵工具墙
  { name: 'settled', run: async page => {
    await play(page, '多工具回合：先读资料再回答')
    await settled(page).waitFor({ timeout: 25000 })
    await page.waitForTimeout(1200)
    await shotTurnTop(page, `${out}/${label}-settled.png`)
  } },
  // 失败回合：提示落在哪
  // 两种失败各截一条：文案要能看出是两类问题
  { name: 'failure-network', run: async page => {
    await play(page, '失败：连接中断')
    await page.locator('.session-failure').first().waitFor({ timeout: 25000 })
    await page.waitForTimeout(700)
    await shotAround(page, '.session-failure', `${out}/${label}-failure-network.png`, [22, 12, 22, 22])
  } },
  { name: 'failure-model', run: async page => {
    await play(page, '失败：模型不可用', '教师课程 Agent')
    await page.locator('.session-failure').first().waitFor({ timeout: 25000 })
    await page.waitForTimeout(700)
    await shotAround(page, '.session-failure', `${out}/${label}-failure-model.png`, [22, 12, 22, 22])
  } },
  { name: 'failed', run: async page => {
    await play(page, '失败：连接中断')
    await settled(page).waitFor({ timeout: 25000 })
    await page.waitForTimeout(900)
    await shotTurnTop(page, `${out}/${label}-failed.png`)
  } },
  // 被叫停的回合尾部
  { name: 'stopped', run: async page => {
    await play(page, '被叫停：停在半截')
    await settled(page).waitFor({ timeout: 25000 })
    await page.waitForTimeout(900)
    await shotAboveDock(page, `${out}/${label}-stopped.png`, 300)
  } },
  // 提问卡：默认落在选项上还是文本框上
  { name: 'question', run: async page => {
    await play(page, '创建项目：提问 → 同意 → 项目卡')
    await page.waitForSelector('.session-question-box form', { timeout: 8000 })
    await page.waitForTimeout(400)
    await page.locator('.session-question-box').screenshot({ path: `${out}/${label}-question.png`, animations: 'allow' })
    console.log(label, 'question-height', await page.locator('.session-question-box')
      .evaluate(element => Math.round(element.getBoundingClientRect().height)))
  } },
  // 排队提示：截断处和后半句怎么接
  { name: 'queue', run: async page => {
    await play(page, '排队：本轮结束后再发')
    await page.waitForSelector('.queue-tip', { timeout: 8000 })
    await page.waitForTimeout(600)
    await page.locator('.composer-anchor').screenshot({ path: `${out}/${label}-queue.png`, animations: 'allow' })
  } },
]

const clips = [
  // 一轮完整生命周期：等待 → 工具 → 流式 → 落定（是否收起）
  { name: 'tools-collapse', run: async page => {
    await play(page, '多工具回合：先读资料再回答')
    await settled(page).waitFor({ timeout: 25000 })
    await page.waitForTimeout(1800)
  } },
  // 长回复：流式与滚动跟随
  { name: 'long-stream', run: async page => {
    await play(page, '长回复：流式与滚动跟随')
    await settled(page).waitFor({ timeout: 45000 })
    await page.waitForTimeout(1400)
  } },
  // 被叫停：流到一半停住，尾部有没有交代
  { name: 'stopped', run: async page => {
    await play(page, '被叫停：停在半截')
    await settled(page).waitFor({ timeout: 25000 })
    await page.waitForTimeout(1600)
  } },
  // 提问 → 回答 → 项目卡
  { name: 'question', run: async page => {
    await play(page, '创建项目：提问 → 同意 → 项目卡')
    await page.waitForSelector('.session-question-box form', { timeout: 15000 })
    await page.waitForTimeout(1400)
    await page.locator('.session-question-box .agent-question-option input').first().click()
    await page.waitForTimeout(500)
    await page.locator('.session-question-box form').evaluate(form => form.requestSubmit())
    await settled(page).waitFor({ timeout: 25000 })
    await page.waitForTimeout(2000)
  } },
]

const only = process.env.ONLY

for (const still of stills.filter(item => !only || only.split(',').includes(item.name))) {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 })
  const page = await openPage(context)
  // 回到底部的浮标会挡住正文，截图时藏掉；它不属于被比较的界面
  await page.addStyleTag({ content: '.back-bottom{display:none!important}' })
  try { await still.run(page) } catch (error) { console.log('still failed', still.name, String(error).slice(0, 160)) }
  await context.close()
  console.log('still', label, still.name)
}

for (const clip of process.env.STILLS_ONLY ? [] : clips) {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1,
    recordVideo: { dir: `${out}/video`, size: VIEWPORT } })
  const page = await openPage(context)
  try { await clip.run(page) } catch (error) { console.log('clip failed', clip.name, String(error).slice(0, 160)) }
  const video = page.video()
  await context.close()
  if (video) await video.saveAs(`${out}/${label}-${clip.name}.webm`)
  console.log('clip', label, clip.name)
}

await browser.close()
