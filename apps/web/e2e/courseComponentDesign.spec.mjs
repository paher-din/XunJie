import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { renderAuthoredComponent } from '@xunjie/ui/course-component'
import { buildAuthoredComponentTool, buildConnectionComponentTool, buildCourseComponentTool, createAuthoredComponentTool, reviseAuthoredComponentTool } from '@xunjie/agents/teacher-assistant/component-tool'
import { createComponentWorkflow } from '@xunjie/agents/teacher-assistant/component-workflow'
import { exhibitDesign } from '../../../packages/agents/test/fixtures/connection-display.mjs'
import { buildPreviewHtml } from '../src/product/file-preview/html-document.ts'

const examples = new URL('../../../packages/agents/test/fixtures/', import.meta.url)
const sample = async name => JSON.parse(await readFile(new URL(name + '.json', examples), 'utf8'))
const previewFrame = await readFile(new URL('../public/file-preview-frame.html', import.meta.url), 'utf8')

function stagedSession(audit = false) {
  const history = new Map(), read = async id => history.get(id) ?? null
  return async function session(revision, stage) {
    const tools = await createComponentWorkflow(read, revision, stage, undefined, audit)
    const turnId = randomUUID()
    return async (name, input) => {
      const tool = tools.find(t => t.definition.name === name), id = randomUUID()
      const result = await tool.execute({ toolCallId: id, input }, { turnId, signal: new AbortController().signal, assertActive: async () => {},
        ask: async () => ({ kind: 'answered', questionId: randomUUID(), version: 2, answer: { kind: 'choice', optionId: 'confirm' } }) })
      history.set(id, { name, input, result, state: 'closed' })
      return { id, result }
    }
  }
}

test('a confirmed design supplies the real browser checks and stays readable after a staged revision', async () => {
  test.setTimeout(60000)
  const session = stagedSession()
  const make = 'build_course_component', plan = 'design_course_component'
  const first = await session()
  const approved = await first(plan, { mode: 'confirm', plan: { title: '节奏提示', goal: '识别停顿', activity: '按键听取提示文字', feedback: '点击后显示停顿记号', evidence: '能找出停顿处' } })
  const design = { materials: '教师编写的乐句', layout: '乐句下方放提示按钮', narrowLayout: '按钮仍在乐句下方', interaction: '首次隐藏，按下显示' }
  const detailed = await first(plan, { mode: 'detail', planId: approved.id, design, requiredActions: ['click'],
    checks: [{ name: '点击后才显示记号', steps: [{ action: 'hidden', target: 'cue' }, { action: 'click', target: 'show' }, { action: 'text', target: 'cue', contains: '停顿' }] }] })
  const resumed = await session(undefined, detailed.id)
  const code = { designId: detailed.id, markup: '<button id="show">查看记号</button><output id="cue" hidden>停顿</output>', css: '', script: 'void 0' }
  const broken = await resumed(make, code)
  expect(broken.result.outcome).toBe('error')
  const original = await resumed(make, { ...code, script: "document.getElementById('show').onclick=()=>document.getElementById('cue').hidden=false" })
  expect(original.result.outcome, original.result.summary).toBe('success')
  const revise = await session(original.id)
  const changed = await revise(plan, { mode: 'detail', design })
  expect(changed.result.data.acceptance).toEqual(detailed.result.data.acceptance)
  const drift = await revise(make, { mode: 'edit', designId: changed.id, edits: [{ field: 'goal', before: '识别停顿', after: '随意更换教学目标' }] })
  expect(drift.result.outcome).toBe('error')
  expect(drift.result.data?.bundle).toBeUndefined()
  const edited = await revise(make, { mode: 'edit', designId: changed.id, edits: [{ field: 'markup', before: '查看记号', after: '查看提示' }] })
  expect(edited.result.outcome, edited.result.summary).toBe('success')
  expect(edited.result.data.designId).toBe(changed.id)
  expect(edited.result.data.revisedFrom).toBe(original.id)
  const reread = await (await session(edited.id))(make, { mode: 'read', field: 'markup' })
  expect(JSON.parse(reread.result.summary).text).toContain('查看提示')
})

test('visual and functional failures can be fixed together with small edits to a scoped draft', async () => {
  test.setTimeout(60000)
  const session = stagedSession(true), start = await session(), plan = 'design_course_component', make = 'build_course_component'
  const confirmed = await start(plan, {mode:'confirm',plan:{title:'乐段批注',goal:'指出重音',activity:'查看记号',feedback:'按下后显示',evidence:'可对照重音位置'}})
  const name = '打开停顿说明'
  const request = {mode:'detail',planId:confirmed.id,design:{materials:'一段乐句',layout:'乐句下方看批注',narrowLayout:'乐句在先',interaction:'按下显示'},
    presentation:{direction:'乐句与记号共用一条基线',materialId:'phrase',entryId:'show'},coverage:{activity:name,feedback:name,evidence:name},
    requiredActions:['click'],checks:[{name,steps:[{action:'click',target:'show'},{action:'text',target:'note',contains:'停顿'}]}]}
  const detail = await start(plan,request)
  expect(detail.result.outcome,detail.result.summary).toBe('success')
  const code = {designId:detail.id,markup:'<p id="phrase">弱起乐句</p><button id="show">查看</button><output id="note">待查看</output>',
    css:'#phrase{background:white;color:#aaa}button{min-height:40px;min-width:50px}',script:'void 0'}
  const draft = await start(make,code)
  expect(draft.result.summary).toContain('对比度')
  expect(draft.result.summary).toContain(name)
  expect(draft.result.data.bundle).toBeUndefined()
  const edits = [{field:'css',before:'#aaa',after:'#222'},{field:'script',before:'void 0',after:"document.querySelector('#show').onclick=()=>document.querySelector('#note').textContent='停顿'"}]
  const another = await session()
  const foreignPlan = await another(plan, {mode:'confirm',plan:{title:'另一活动',goal:'其他',activity:'查看',feedback:'按下显示',evidence:'可对照'}})
  const foreign = await another(plan,{...request,planId:foreignPlan.id})
  expect((await another(make,{mode:'repair',designId:foreign.id,draftId:draft.id,edits})).result.summary).toMatch(/另一份/)
  const fixed = await start(make,{mode:'repair',designId:detail.id,draftId:draft.id,edits})
  expect(fixed.result.outcome,fixed.result.summary).toBe('success')
  expect(fixed.result.data.browserReview.presentation.map(i=>[i.width,i.contrastSamples])).toEqual([[760,1],[320,1]])
  const revise = await session(fixed.id)
  expect(JSON.parse((await revise(make,{mode:'read',field:'script'})).result.summary).text).toMatch(/onclick/)
  const next = await revise(plan,{mode:'detail',design:request.design})
  expect(next.result.data.view.coverage).toEqual(request.coverage)
  const changed = await revise(make,{mode:'edit',designId:next.id,edits:[{field:'markup',before:'弱起乐句',after:'连续乐句'}]})
  expect(changed.result.outcome,changed.result.summary).toBe('success')
  const choices = '<label>批注<input id="memo"></label><label><input type="checkbox" id="mark">已核对</label>'
  const tryChoice = {name:'批注和自查保留',steps:[{action:'fill',target:'memo',value:'二拍'},{action:'checked',target:'mark',value:false},
    {action:'click',target:'mark'},{action:'checked',target:'mark',value:true},{action:'click',target:'mark'},
    {action:'checked',target:'mark',value:false},{action:'value',target:'memo',value:'二拍'}]}
  const rightCase = {...request,checks:[...request.checks,tryChoice],returnPaths:[{promise:'撤回自查',scenario:tryChoice.name,target:'mark'}]}
  const mismatched = await start(plan,{...rightCase,checks:[{name,steps:[request.checks[0].steps[0],{action:'text',target:'note',contains:'延长'}]},tryChoice]})
  const mismatch = await start(make,{designId:mismatched.id,markup:code.markup+choices,css:code.css.replace('#aaa','#222'),script:edits[1].after})
  expect(mismatch.result.data.componentDraft).toBe(true)
  const corrected = await start(plan,rightCase)
  const reused = await start(make,{mode:'repair',designId:corrected.id,draftId:mismatch.id,edits:[]})
  expect(reused.result.outcome,reused.result.summary).toBe('success')
  expect(reused.result.data.browserReview.cases.map(c=>c.name)).toEqual([name,tryChoice.name])
  expect(reused.result.data.browserReview.returnPaths).toEqual(['撤回自查'])
  // A teacher can resume the exact failed revision's design in another turn.
  // Rechecking amended evidence should not require resending its page or edits.
  const typo = [{name,steps:[request.checks[0].steps[0],{action:'text',target:'note',contains:'换气'}]}]
  const revisionSpec = await revise(plan,{mode:'detail',design:request.design,checks:typo})
  const failedEdit = await revise(make,{mode:'edit',designId:revisionSpec.id,edits:[{field:'markup',before:'弱起乐句',after:'四拍乐句'}]})
  expect(failedEdit.result.data.componentDraft).toBe(true)
  const resume = await session(undefined,revisionSpec.id)
  const correctedEdit = await resume(plan,{mode:'detail',design:request.design,checks:request.checks})
  const finalEdit = await resume(make,{mode:'repair',draftId:failedEdit.id,designId:correctedEdit.id,edits:[]})
  expect(finalEdit.result.outcome,finalEdit.result.summary).toBe('success')
  const readEdit = await (await session(finalEdit.id))(make,{mode:'read',field:'markup'})
  expect(JSON.parse(readEdit.result.summary).text).toContain('四拍乐句')
})

test('authoring exercises the actual file and refuses a static imitation', async ({ page }) => {
  const spec = { title:'修改排练标记', goal:'修改并查看自己的排练提示', markup:
    '<h1>排练标记</h1><label>提示<input id="cue"></label><button id="apply">应用</button><output id="note">等待输入</output>',
    css:'button{min-height:36px}', script:"document.querySelector('#apply').onclick=()=>document.querySelector('#note').textContent=document.querySelector('#cue').value",
    checks:[{name:'写入并应用',steps:[{action:'fill',target:'cue',value:'渐弱'},{action:'click',target:'apply'},
      {action:'text',target:'note',contains:'渐弱'}]}] }
  const build = input => buildAuthoredComponentTool.execute({input,toolCallId:randomUUID()}, {signal:new AbortController().signal,assertActive:async()=>{}})
  const live = await build(spec)
  expect(live.outcome,live.summary).toBe('success')
  expect(live.data.browserReview.widths).toEqual([760,320])
  const bytes = Buffer.from(live.data.bundle.contentBase64,'base64')
  const html = await buildPreviewHtml(bytes.toString('utf8'),new Map())
  await page.goto('data:text/html,<iframe sandbox="allow-scripts"></iframe>')
  await page.locator('iframe').evaluate((f,s)=>{f.srcdoc=s},html)
  const frame = page.frameLocator('iframe').frameLocator('[data-course-surface]')
  await frame.locator('#cue').fill('再试')
  await frame.locator('#apply').click()
  await expect(frame.locator('#note')).toHaveText('再试')
  const frozen = await build({...spec, markup:spec.markup.replace('等待输入','渐弱'),script:'void 0'})
  expect(frozen.outcome).toBe('error')
  expect(frozen.summary).toContain('首次操作前')
  expect(frozen.data?.bundle).toBeUndefined()
})

async function openComponent(page, design, tool = buildCourseComponentTool) {
  const result = await tool.execute({ input: design, toolCallId: randomUUID() }, { assertActive: async () => {} })
  expect(result.outcome, result.summary).toBe('success')
  const html = await buildPreviewHtml(Buffer.from(result.data.bundle.contentBase64, 'base64').toString('utf8'), new Map())
  const origin = 'http://127.0.0.1:18407'
  await page.route(origin + '/**', route => route.fulfill({ contentType: 'text/html', body:
    route.request().url().endsWith('/frame') ? previewFrame :
      '<!doctype html><meta name="viewport" content="width=device-width"><style>*{box-sizing:border-box}body{margin:0}iframe{display:block;width:100%;height:98vh;border:0}</style><iframe sandbox="allow-scripts" src="/frame"></iframe>' }))
  await page.goto(origin + '/')
  await page.locator('iframe').evaluate((iframe, html) => iframe.contentWindow.postMessage({ kind: 'xunjie-file-preview', html }, '*'), html)
  const frame = page.frameLocator('iframe')
  await expect(frame.getByRole('heading', { level: 1 })).toHaveText(design.title)
  return frame
}

test('authoring drags a real object to an initially offscreen target in both viewports', async () => {
  const input = { title:'归档样布', goal:'按要求把样布送入收纳袋', markup:
    '<h1>样布归档</h1><button id="swatch" draggable="true">蓝色样布</button><section id="bag">收纳袋</section>',
    css:'#bag{margin-top:90vh;border:1px solid;padding:24px;display:grid;justify-items:center}',
    script:`const swatch=document.getElementById('swatch'),bag=document.getElementById('bag');
      swatch.ondragstart=e=>e.dataTransfer.setData('text/plain',swatch.id);
      bag.ondragover=e=>e.preventDefault();
      bag.ondrop=e=>{e.preventDefault();if(e.isTrusted&&e.dataTransfer.getData('text/plain')===swatch.id)bag.append(swatch)}`,
    checks:[{name:'起点',steps:[{action:'text',target:'swatch',contains:'样布'}]},
      {name:'放入收纳袋',steps:[{action:'drag',target:'swatch',to:'bag'},{action:'inside',target:'swatch',to:'bag'},
        {action:'aligned',target:'swatch',to:'bag',axis:'x'}]}] }
  const result=await buildAuthoredComponentTool.execute({input,toolCallId:randomUUID()},
    {signal:new AbortController().signal,assertActive:async()=>{}})
  expect(result.outcome,result.summary).toBe('success')
  expect(result.data.browserReview.cases.map(item=>item.drags)).toEqual([0,1])
  expect(result.data.browserReview.cases.map(item=>item.verifiedDrags)).toEqual([0,1])
})

test('a click cannot supply the missing result of a required drag', async () => {
  const tool = createAuthoredComponentTool(true)
  const input = { title:'收纳练习', goal:'把材料拖进收纳区', requiredActions:['drag'], markup:
    '<button id="card">材料</button><section id="box">收纳区</section><button id="put">放入</button>',
    css:'section{padding:30px}', script:"document.getElementById('put').onclick=()=>document.getElementById('box').append(document.getElementById('card'))" }
  const click = {action:'click',target:'put'}, inside = {action:'inside',target:'card',to:'box'}
  async function build(steps, selectedTool = tool) {
    return selectedTool.execute({toolCallId:randomUUID(),input:{...input,checks:[{name:'将材料放入',steps}]}},
      {assertActive:async()=>{},signal:new AbortController().signal})
  }
  expect((await build([click,inside])).summary).toContain('drag 操作没有出现')
  const steps=[{action:'drag',target:'card',to:'box'},click,inside]
  const imitation=await build(steps)
  expect(imitation.outcome).toBe('error')
  expect(imitation.summary).toContain('未验证拖拽结果')
  expect(imitation.data?.bundle).toBeUndefined()
  const pinned=await build(steps,buildAuthoredComponentTool)
  expect(pinned.outcome,pinned.summary).toBe('success')
  expect(pinned.data.browserReview.cases[0].verifiedDrags).toBe(0)
})

test('editing a selected version preserves its original checks, siblings and earlier revisions', async () => {
  test.setTimeout(60000)
  const history = new Map()
  const read = async id => history.get(id) ?? null
  const execute = async (tool,input) => {
    const id=randomUUID()
    const result=await tool.execute({input,toolCallId:id},{signal:new AbortController().signal,assertActive:async()=>{}})
    history.set(id,{name:'build_course_component',state:'closed',input,result})
    return {id,result}
  }
  const source={title:'舞台提示',goal:'点击才显示提示',requiredActions:['click'],
    markup:'<button id="show">查看提示</button><output hidden id="cue">转身</output>',
    css:'button{padding:8px}',script:"document.getElementById('show').onclick=()=>document.getElementById('cue').hidden=false",
    checks:[{name:'查看提示',steps:[{action:'hidden',target:'cue'},{action:'click',target:'show'},{action:'text',target:'cue',contains:'转身'}]}]}
  const base=await execute(createAuthoredComponentTool(true),source)
  expect(base.result.outcome,base.result.summary).toBe('success')
  const revise=parent=>reviseAuthoredComponentTool(parent,read)
  const patch=(field,before,after)=>({mode:'edit',edits:[{field,before,after}]})
  const first=await execute(revise(base.id),patch('markup','查看提示','打开提示'))
  expect(first.result.outcome,first.result.summary).toBe('success')
  expect(first.result.data.revisedFrom).toBe(base.id)
  expect(first.result.data.browserReview.cases).toEqual(base.result.data.browserReview.cases)
  const second=await execute(revise(first.id),patch('css','8px','12px'))
  expect(second.result.outcome,second.result.summary).toBe('success')
  const excerpt=async(id,field)=>JSON.parse((await execute(revise(id),{mode:'read',field})).result.summary).text
  expect(await excerpt(second.id,'markup')).toContain('打开提示')
  expect(await excerpt(second.id,'css')).toContain('12px')
  expect(await excerpt(base.id,'markup')).toContain('查看提示')
  const invalid=await execute(revise(second.id),patch('markup','转身','坐下'))
  expect(invalid.result.outcome).toBe('error')
  expect(invalid.result.summary).toContain('转身')
  expect(invalid.result.data?.bundle).toBeUndefined()
  const missing=await execute(revise(randomUUID()),{mode:'read',field:'script'})
  expect(missing.result.outcome).toBe('error')
})

async function dragWire(page, frame, from, to) {
  const jack = id => frame.locator('[data-port="' + id + '"] .jack')
  const source = jack(from)
  // The first mouse event after a fresh frame can hit the outer document. Hover until the jack is the target.
  await source.hover()
  const a = await source.boundingBox(), b = await jack(to).boundingBox()
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width / 2 + 8, a.y + a.height / 2 + 6, { steps: 3 })
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 })
  await expect(frame.locator('.draft-wire')).toHaveCount(1)
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect(frame.locator('.draft-wire')).toHaveCount(0)
}

async function endpointErrors(frame) {
  return frame.locator('.cables').evaluate(svg => Array.from(svg.querySelectorAll('path[data-to]')).flatMap(path => {
    return [['from',0],['to',path.getTotalLength()]].map(([end, position]) => {
      const point = path.getPointAtLength(position).matrixTransform(svg.getScreenCTM())
      const jack = document.querySelector('[data-port="' + path.dataset[end] + '"] .jack').getBoundingClientRect()
      return Math.hypot(point.x - jack.left - jack.width/2, point.y - jack.top - jack.height/2)
    })
  }))
}

async function laneError(frame, links) {
  return frame.locator('.patch-board').evaluate((board, links) => {
    const midY = id => {
      const rect = board.querySelector('[data-port="' + id + '"] .jack').getBoundingClientRect()
      return rect.y + rect.height / 2
    }
    return Math.max(...links.map(({from,to}) => Math.abs(midY(from) - midY(to))))
  }, links)
}

test('physical patching keeps compatible mistakes until check and endpoints aligned after resize, zoom and scroll', async ({ page }) => {
  await page.setViewportSize({ width:880, height:720 })
  const frame = await openComponent(page, exhibitDesign(), buildConnectionComponentTool)
  const paths = frame.locator('.cables path[data-to]'), status = frame.getByRole('status')
  await expect(paths).toHaveCount(0)
  await dragWire(page, frame, 'caption', 'archive')
  await expect(paths).toHaveCount(0)
  await dragWire(page, frame, 'map', 'archive')
  await dragWire(page, frame, 'photo', 'route')
  await dragWire(page, frame, 'caption', 'text')
  await expect(paths).toHaveCount(3)
  await expect(status).toHaveAttribute('data-state','')
  await expect(frame.locator('[data-problem=true]')).toHaveCount(0)
  await frame.getByRole('button',{name:'检查接线'}).click()
  await expect(status).toHaveAttribute('data-state','incorrect')
  await expect(frame.locator('path.miswired')).toHaveCount(2)
  await frame.locator('[data-port=archive]').click()
  await expect(paths).toHaveCount(2)
  await expect(frame.locator('path.miswired')).toHaveCount(0)
  await frame.getByRole('button',{name:'撤销'}).click()
  await expect(paths).toHaveCount(3)
  await dragWire(page, frame, 'photo', 'archive')
  await dragWire(page, frame, 'map', 'route')
  await frame.getByRole('button',{name:'检查接线'}).click()
  await expect(status).toHaveAttribute('data-state','correct')
  expect(Math.max(...await endpointErrors(frame))).toBeLessThanOrEqual(1)
  expect(await laneError(frame, exhibitDesign().solution)).toBeLessThanOrEqual(1)
  await page.setViewportSize({ width:320, height:720 })
  await frame.locator('.patch-lab').evaluate(main => { main.style.zoom='1.25' })
  await frame.locator('.patch-viewport').evaluate(el => { el.scrollLeft=el.scrollWidth })
  await expect.poll(async () => Math.max(...await endpointErrors(frame))).toBeLessThanOrEqual(1)
  expect(await laneError(frame, exhibitDesign().solution)).toBeLessThanOrEqual(1)
  expect(await frame.locator('html').evaluate(el => el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
})

test('a learner can cancel a loose wire and patch or disconnect using only the keyboard', async ({ page }) => {
  const frame = await openComponent(page, exhibitDesign(), buildConnectionComponentTool)
  const source = frame.locator('[data-port=photo]'), target = frame.locator('[data-port=archive]')
  await source.press('Enter')
  await expect(source).toHaveAttribute('aria-pressed','true')
  await source.press('Escape')
  await expect(source).toHaveAttribute('aria-pressed','false')
  await source.press('Space')
  await target.press('Enter')
  await expect(frame.locator('path[data-from=photo][data-to=archive]')).toHaveCount(1)
  await frame.getByRole('button',{name:'检查接线'}).press('Enter')
  await expect(frame.getByRole('status')).toHaveAttribute('data-state','incomplete')
  await target.press('Space')
  await expect(frame.locator('.cables path')).toHaveCount(0)
})

async function checkLayout(frame) {
  const metrics = await frame.locator('main').evaluate(main => {
    const center = el => { const r = el.getBoundingClientRect(); return r.left + r.width / 2 }
    const columnErrors = Array.from(main.querySelectorAll('.position'), label =>
      Math.max(...Array.from(label.parentNode.querySelectorAll('[data-bit="' + label.dataset.bit + '"]'), cell => Math.abs(center(cell) - center(label)))))
    const targets = Array.from(main.querySelectorAll('button,select,.option,input[type=number]'), el => {
      const { width, height } = el.getBoundingClientRect()
      return Math.min(width, height)
    })
    const doc = main.ownerDocument.documentElement
    return { overflow: doc.scrollWidth - doc.clientWidth, alignment: Math.max(0, ...columnErrors), hit: Math.min(...targets) }
  })
  expect(metrics.overflow).toBeLessThanOrEqual(1)
  expect(metrics.alignment).toBeLessThanOrEqual(1)
  expect(metrics.hit).toBeGreaterThanOrEqual(32)
}

async function contrast(frame, selector) {
  return frame.locator(selector).first().evaluate(el => {
    const ctx = document.createElement('canvas').getContext('2d')
    function luminance(color) {
      ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1)
      const rgb = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3).map(byte => {
        const v = byte / 255
        return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
      })
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]
    }
    let background = el
    while (background.parentElement && getComputedStyle(background).backgroundColor === 'rgba(0, 0, 0, 0)') background = background.parentElement
    const a = luminance(getComputedStyle(el).color), b = luminance(getComputedStyle(background).backgroundColor)
    return (Math.max(a,b) + .05) / (Math.min(a,b) + .05)
  })
}

for (const [width, scheme] of [[320, 'light'], [900, 'dark']]) {
  test('read-only word, keyboard mode change, aligned columns at ' + width + 'px in ' + scheme, async ({ page }) => {
    await page.setViewportSize({ width, height: 690 })
    await page.emulateMedia({ colorScheme: scheme })
    const frame = await openComponent(page, await sample('bit-reading'))
    const raw = frame.locator('.digit'), decimal = frame.getByRole('status', { name: '十进制读数' })
    await expect(raw).toHaveText(['1','0','0','0'])
    await expect(decimal).toHaveText('8')
    const unsigned = frame.getByRole('radio', { name: '无符号' })
    await unsigned.focus()
    await unsigned.press('ArrowRight')
    await expect(frame.getByRole('radio', { name: '补码' })).toBeFocused()
    await expect(decimal).toHaveText('−8')
    await expect(raw).toHaveText(['1','0','0','0'])
    await expect(frame.locator('.weight')).toHaveText(['−8','+4','+2','+1'])
    await expect(frame.locator('.equation')).toContainText('1×(−8)')
    await expect(frame.locator('.digit:is(button)')).toHaveCount(0)
    await checkLayout(frame)
    for (const selector of ['header p','.position','.hint','.value']) expect(await contrast(frame, selector)).toBeGreaterThanOrEqual(4.5)
    await frame.getByRole('combobox').selectOption({ label: '1111 + 0001' })
    await expect(raw).toHaveText(['0','0','0','0'])
    await expect(decimal).toHaveText('0')
  })
}

test('material, keyboard answer, revision and long text reflow without a numeric control', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 690 })
  const design = await sample('evidence-choice')
  design.inputs[0].options[1].label += '（请结合活动地点与报名资料分别判断）'
  const frame = await openComponent(page, design)
  const feedback = frame.getByRole('status', { name: '判断依据' })
  await expect(frame.getByRole('blockquote')).toHaveText(design.material.text)
  await expect(feedback).toHaveText('选择一项，查看依据。')
  await page.keyboard.press('Tab')
  const first = frame.getByRole('radio').first()
  await expect(first).toBeFocused()
  await first.press('Space')
  await expect(feedback).toHaveText(design.outputs[0].responses.record)
  await first.press('ArrowDown')
  await expect(feedback).toHaveText(design.outputs[0].responses.cause)
  await checkLayout(frame)
  await frame.locator('html').evaluate(html => { html.style.fontSize = '200%' })
  await checkLayout(frame)
})

test('a wide editable bus in reverse bit order scrolls within its group', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 690 })
  const design = await sample('bit-reading')
  delete design.snapshot
  Object.assign(design.inputs[0], { width: 16, order: 'lsb-first', initial: 32768 })
  design.checks = design.checks.slice(0,2)
  design.checks.forEach((row, index) => { row.inputs.f = 32768; row.expected.decimal = index ? -32768 : 32768 })
  const frame = await openComponent(page, design)
  await expect(frame.locator('.position').first()).toHaveText('0')
  await expect(frame.locator('.position').last()).toHaveText('15')
  expect(await frame.locator('.bus-scroll').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
  const low = frame.getByRole('button', { name: '结果位型 F 位 0', exact: true })
  await low.press('Space')
  await expect(low).toHaveAttribute('aria-pressed', 'true')
  await expect(frame.getByRole('status', { name: '十进制读数' })).toHaveText('32769')
  await checkLayout(frame)
})

test('a quantity experiment recovers from invalid input and honors host theme and read-only updates', async ({ page }) => {
  const design = { title: '正方形的面积', goal: '通过改变边长比较面积。', instruction: '把边长加倍，观察面积。',
    inputs: [{ id: 'side', label: '边长', kind: 'number', unit: 'cm', min: 1, max: 20, initial: 2 }],
    outputs: [{ id: 'area', label: '面积', kind: 'quantity', unit: 'cm²', formula: 'side side *' }],
    contrast: { input: 'side', output: 'area', before: 'small', after: 'large', effect: 'changes' },
    checks: [{ id: 'small', inputs: { side: 2 }, expected: { area: 4 } }, { id: 'large', inputs: { side: 4 }, expected: { area: 16 } }] }
  const frame = await openComponent(page, design), entry = frame.getByRole('spinbutton')
  const area = frame.getByRole('status', { name: '面积' })
  await entry.fill('')
  await expect(area).toHaveText('等待有效输入')
  await expect(entry).toHaveAttribute('aria-invalid','true')
  await entry.fill('4')
  await expect(area).toHaveText('16')
  const ready = await page.locator('iframe').evaluate(iframe => new Promise(resolve => {
    const channel = new MessageChannel()
    const init = { method: 'host.initialize', hostApiVersion: 1, instanceId: crypto.randomUUID(),
      connectionId: crypto.randomUUID(), messageId: crypto.randomUUID(), payload: { readOnly: true, theme: { canvas: '#202020' } } }
    channel.port1.onmessage = ({ data }) => {
      window.unlockCourseComponent = () => channel.port1.postMessage({ ...init, messageId: crypto.randomUUID(), payload: { readOnly: false, theme: {} } })
      resolve(data.method)
    }
    iframe.contentWindow.postMessage(init, '*', [channel.port2])
  }))
  expect(ready).toBe('component.ready')
  await expect(entry).not.toBeEditable()
  await expect(frame.locator('html')).toHaveCSS('background-color','rgb(32, 32, 32)')
  await page.evaluate(() => window.unlockCourseComponent())
  await expect(entry).toBeEditable()
  await expect(area).toHaveText('16')
})

test('dual-layer authored shell bridges materials, configuration, workspace saves, selectReference, and onLocate', async ({ page }) => {
  const html = renderAuthoredComponent({
    title: '双向材料沙箱测试',
    markup: '<div id="mat"></div><div id="cfg"></div><div id="cnt">0</div><button id="save-btn" type="button">保存</button><button id="ref-btn" type="button">引用</button>',
    css: 'button{min-height:36px}',
    script: [
      'let state = { count: 0 };',
      'function syncContext(ctx) {',
      '  const mats = ctx?.materials?.length ? ctx.materials : window.courseWork.materials;',
      '  const cfg = ctx?.configuration && Object.keys(ctx.configuration).length ? ctx.configuration : window.courseWork.configuration;',
      '  document.getElementById("mat").textContent = mats.map(m => m.title + ":" + m.text).join("|");',
      '  document.getElementById("cfg").textContent = String(cfg.title || "");',
      '}',
      'window.addEventListener("coursehostcontext", () => syncContext());',
      'window.courseWork.onRestore((saved, ctx) => {',
      '  state = saved && typeof saved.count === "number" ? saved : { count: 0 };',
      '  document.getElementById("cnt").textContent = String(state.count);',
      '  syncContext(ctx);',
      '});',
      'window.courseWork.onLocate(payload => {',
      '  const id = String(payload?.target?.id || "");',
      '  document.body.setAttribute("data-located", id);',
      '  return id === "card-1";',
      '});',
      'document.getElementById("save-btn").onclick = () => {',
      '  state = { count: state.count + 1 };',
      '  document.getElementById("cnt").textContent = String(state.count);',
      '  window.courseWork.save(state);',
      '};',
      'document.getElementById("ref-btn").onclick = () => {',
      '  void window.courseWork.selectReference({ typeId: "component-state-objects", version: 1, target: { id: "card-1" } });',
      '};',
    ].join('\n'),
    work: {
      shape: { type: 'object', properties: { count: { type: 'number' } } },
      initial: { count: 0 },
    },
  })

  const origin = 'http://127.0.0.1:18408'
  await page.route(origin + '/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: route.request().url().endsWith('/authored')
      ? html
      : '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><iframe sandbox="allow-scripts" src="/authored" style="width:100%;height:96vh;border:0"></iframe></body>',
  }))
  await page.goto(origin + '/')

  await expect(page.frameLocator('iframe').locator('[data-course-surface]')).toBeAttached()
  const surface = page.frameLocator('iframe').frameLocator('[data-course-surface]')
  await expect(surface.locator('#save-btn')).toBeVisible()

  await page.locator('iframe').evaluate(iframe => new Promise(resolve => {
    const channel = new MessageChannel()
    const instanceId = crypto.randomUUID()
    const connectionId = crypto.randomUUID()
    const locateWaiters = new Map()
    window.__bridgeEvents = []
    window.__locateTarget = targetId => new Promise(done => {
      const messageId = crypto.randomUUID()
      locateWaiters.set(messageId, done)
      channel.port1.postMessage({
        method: 'reference.locate',
        hostApiVersion: 1,
        instanceId,
        connectionId,
        messageId,
        payload: { target: { id: targetId } },
      })
    })
    channel.port1.onmessage = ({ data }) => {
      window.__bridgeEvents.push({ method: data.method, payload: data.payload, replyTo: data.replyTo ?? null })
      if (data.replyTo && locateWaiters.has(data.replyTo)) {
        locateWaiters.get(data.replyTo)(data.payload)
        locateWaiters.delete(data.replyTo)
        return
      }
      if (data.method === 'component.ready') {
        resolve(data.method)
      } else if (data.method === 'workspace.read') {
        channel.port1.postMessage({
          method: 'workspace.read',
          hostApiVersion: 1,
          instanceId,
          connectionId,
          messageId: crypto.randomUUID(),
          replyTo: data.messageId,
          payload: { contentId: 'c1', content: { count: 1 } },
        })
      } else if (data.method === 'workspace.change') {
        channel.port1.postMessage({
          method: 'workspace.change',
          hostApiVersion: 1,
          instanceId,
          connectionId,
          messageId: crypto.randomUUID(),
          replyTo: data.messageId,
          payload: { contentId: 'c2', superseded: false },
        })
      } else if (data.method === 'reference.select') {
        channel.port1.postMessage({
          method: 'reference.select',
          hostApiVersion: 1,
          instanceId,
          connectionId,
          messageId: crypto.randomUUID(),
          replyTo: data.messageId,
          payload: { selected: true },
        })
      }
    }
    iframe.contentWindow.postMessage({
      method: 'host.initialize',
      hostApiVersion: 1,
      instanceId,
      connectionId,
      messageId: crypto.randomUUID(),
      payload: {
        readOnly: false,
        theme: {},
        materials: [{ title: '史料摘录', text: '一手记录' }],
        binding: {
          key: 'k1',
          configuration: { title: '实验配置' },
          definition: { manifest: { requiredCapabilities: ['workspace.read', 'workspace.change'] } },
        },
      },
    }, '*', [channel.port2])
  }))

  await expect(surface.locator('#cnt')).toHaveText('1')
  await expect(surface.locator('#mat')).toHaveText('史料摘录:一手记录')
  await expect(surface.locator('#cfg')).toHaveText('实验配置')

  await surface.locator('#save-btn').click()
  await expect(surface.locator('#cnt')).toHaveText('2')
  await expect.poll(async () => page.evaluate(() => window.__bridgeEvents.find(e => e.method === 'workspace.change')?.payload))
    .toMatchObject({ expectedContentId: 'c1', content: { count: 2 } })

  await surface.locator('#ref-btn').click()
  await expect.poll(async () => page.evaluate(() => window.__bridgeEvents.find(e => e.method === 'reference.select')?.payload))
    .toMatchObject({ typeId: 'component-state-objects', target: { id: 'card-1' }, expectedContentId: 'c2' })

  const locateResult = await page.evaluate(() => window.__locateTarget('card-1'))
  expect(locateResult).toEqual({ located: true })
  await expect(surface.locator('body')).toHaveAttribute('data-located', 'card-1')
})
