// 全量扫一遍 /dev/agent-stream：每个场景的每条状态都点一遍。
// 量的是「最后一轮」这一段：从最后一个 user 消息起到底，含它前面的执行记录与后面的正文。
import { chromium } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'

const OUT = '/tmp/xj-sweep'
await mkdir(OUT, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 })
const errors = []
page.on('console', message => {
  // 预览页没有后端：读不到的图片预览本来就该走 404 退化，不算页面错误。
  if (message.type() === 'error' && !message.location().url.includes('/models/images/read')) errors.push(message.text())
})
page.on('pageerror', error => errors.push(String(error)))
await page.goto('http://127.0.0.1:5180/#/dev/agent-stream', { waitUntil: 'networkidle' })

const snap = () => page.evaluate(() => {
  const convo = document.querySelector('.session-conversation')
  const kids = convo ? [...convo.children] : []
  const lastUser = [...document.querySelectorAll('.chat-message.user')].at(-1)
  const lastTurn = lastUser?.closest('[data-turn-id]')?.getAttribute('data-turn-id')
  const start = kids.findIndex(node => node.getAttribute('data-turn-id') === lastTurn)
  const scope = start >= 0 ? kids.slice(start) : kids
  const q = selector => scope.reduce((sum, node) => sum + (node.matches?.(selector) ? 1 : 0) + node.querySelectorAll(selector).length, 0)
  const text = selector => scope.map(node => node.querySelector(selector)?.textContent ?? '').join(' ').trim()
  return {
    messages: q('[data-message-id]'),
    traces: q('.agent-trace'),
    triggers: q('.agent-trace-group-trigger'),
    traceText: text('.agent-trace').replace(/\s+/g, ' ').slice(0, 110),
    actions: q('.turn-actions'),
    actionButtons: scope.flatMap(node => [...node.querySelectorAll('.turn-actions button')].map(button => button.getAttribute('aria-label') ?? button.textContent.trim())).slice(0, 8),
    attachments: q('.chat-user-attachments'),
    attachmentNames: scope.flatMap(node => [...node.querySelectorAll('.chat-attachment-name')].map(name => name.textContent)),
    sources: q('.conversation-task-source'),
    citations: q('.message-citation'),
    inline: q('.message-inline-citation'),
    cards: q('.msg-task-card'),
    // 提问卡挂在输入坞里，不属于对话区，不能按最后一轮切。
    question: document.querySelectorAll('.session-question-box:not(.is-closing)').length,
    records: q('.agent-question-record'),
    skills: q('[class*="skill"]'),
    toolErrors: q('[data-outcome="error"], [data-tone="error"]'),
    errorBar: document.querySelectorAll('.learning-error').length,
    failureText: document.querySelector('.session-failure')?.innerText.replace(/\s+/g, ' ') ?? '',
    stopped: q('[data-state="stopped"]'),
    stopline: q('.turn-stopline'),
    streaming: q('[data-state="streaming"]'),
    empty: document.querySelectorAll('.chat-empty').length,
    waiting: q('.turn-status'),
    held: !!document.querySelector('aside[data-held]'),
    playing: !!document.querySelector('aside[data-playing]'),
    readOnlyTextarea: document.querySelector('textarea')?.readOnly ?? null,
    text: scope.map(node => node.innerText).join(' ').replace(/\s+/g, ' ').slice(-160),
  }
})

async function settle(limit = 20000) {
  /* 没有剧本的条目（空会话、读取失败、只读）不会开播：给一拍看它起没起，没起就直接返回。 */
  await page.waitForTimeout(140)
  const initial = await page.evaluate(() => ({
    playing: !!document.querySelector('aside[data-playing]'),
    held: !!document.querySelector('aside[data-held]'),
    question: !!document.querySelector('.session-question-box:not(.is-closing)'),
  }))
  if (!initial.playing && !initial.held && !initial.question) return { ...initial, idle: true, ms: 140 }
  const started = Date.now()
  let state = initial
  while (Date.now() - started < limit) {
    state = await page.evaluate(() => ({
      playing: !!document.querySelector('aside[data-playing]'),
      held: !!document.querySelector('aside[data-held]'),
      question: !!document.querySelector('.session-question-box:not(.is-closing)'),
    }))
    if (state.held || state.question || !state.playing) return { ...state, ms: Date.now() - started }
    await page.waitForTimeout(70)
  }
  return { ...state, timedOut: true, ms: limit }
}

const rows = []
const ONLY = process.env.ONLY ?? ''
const SHOT = /等待首个输出|思考中|工具进行中|正文流式中|排队一条|空会话|读取失败|只读|叫停：还在等待|带引用/

async function runCase(scene, key) {
  await page.click(`[data-case="${key}"]`)
  const first = await settle()
  const mid = await snap()
  const shotKey = `${OUT}/${scene}-${key.split('/').slice(1).join('-')}`
  if (SHOT.test(key)) await page.screenshot({ path: `${shotKey}-${first.held ? 'mid' : first.question ? 'question' : 'end'}.png` })

  let answered = null
  if (first.question) {
    const box = await page.$('.session-question-box:not(.is-closing)')
    const input = await box.$('textarea, input[type="text"]')
    if (input && !(await box.$$('.agent-question-option')).length) await input.fill('我卡在把预期写下来的这一步。')
    else { const options = await box.$$('.agent-question-option'); if (options.length) await options[0].click() }
    const submit = await box.$('button.primary')
    if (submit) { await submit.click(); answered = await settle() }
  } else if (first.held) {
    await page.click('.agent-stream-lab-held button')
    await settle()
  }
  const end = await snap()
  /* 工具列验证的是「每个工具名都真的走到了这一行」：落定的轨迹是收起的，先点开再读 data-tool-name。 */
  if (scene === 'tools') {
    const trigger = page.locator('.agent-trace-group-trigger').last()
    if (await trigger.count()) { await trigger.click(); await page.waitForTimeout(140) }
    end.toolNames = await page.$$eval('.teaching-tool-record', nodes => nodes.map(node => node.getAttribute('data-tool-name')))
    end.toolStatus = await page.$$eval('.teaching-tool-record', nodes => nodes.map(node => ({
      name: node.getAttribute('data-tool-name'),
      outcome: node.getAttribute('data-outcome'),
      tone: node.getAttribute('data-tone'),
      status: node.querySelector('.teaching-tool-status')?.textContent ?? '',
    })))
  }
  rows.push({ scene, key, first, mid, end, answered })
  console.log(scene, key, JSON.stringify({ held: first.held, q: first.question, ms: first.ms,
    mid: { wait: mid.waiting, trace: mid.traceText.slice(0, 40), stream: mid.streaming },
    end: { msgs: end.messages, trace: end.traces, trig: end.triggers, act: end.actions, att: end.attachmentNames, src: end.sources,
      cite: end.citations, card: end.cards, rec: end.records, stop: end.stopped, fail: end.failureText.slice(0, 20),
      tools: end.toolNames, toolStatus: end.toolStatus } }))
}

for (const [scene, label] of [['student', '学生主页 Agent'], ['workspace', '工作区 Agent'], ['teacher', '教师课程 Agent']]) {
  await page.click(`.agent-stream-lab-side fieldset button >> text=${label}`)
  await page.evaluate(() => document.querySelectorAll('.agent-stream-lab-side .agent-stream-lab-group, .agent-stream-lab-tools .agent-stream-lab-group').forEach(node => { node.open = true }))
  const keys = await page.$$eval('.agent-stream-lab-side [data-case]', nodes => nodes.map(node => node.getAttribute('data-case')))
  for (const key of keys) {
    if (ONLY && !key.includes(ONLY)) continue
    await runCase(scene, key)
  }
}

/* 工具列与场景无关：切回学生主页跑一遍，教师的回执由上面「保存设计」那一条覆盖。 */
await page.click('.agent-stream-lab-side fieldset button >> text=学生主页 Agent')
await page.evaluate(() => document.querySelectorAll('.agent-stream-lab-tools .agent-stream-lab-group').forEach(node => { node.open = true }))
const toolKeys = await page.$$eval('.agent-stream-lab-tools [data-case]', nodes => nodes.map(node => node.getAttribute('data-case')))
for (const key of toolKeys) {
  if (ONLY && !key.includes(ONLY)) continue
  await runCase('tools', key)
}

await writeFile(`${OUT}/sweep.json`, JSON.stringify({ rows, errors }, null, 2))
console.log('errors', errors.length, errors.slice(0, 4))
console.log('rows', rows.length)
await browser.close()
