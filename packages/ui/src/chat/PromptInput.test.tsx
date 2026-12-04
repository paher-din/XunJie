// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PromptInput, type PromptInputProps } from './PromptInput'

let node: HTMLDivElement
let root: ReturnType<typeof createRoot>
let props: PromptInputProps
beforeEach(() => {
  vi.useFakeTimers()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  node = document.createElement('div'); document.body.append(node); root = createRoot(node)
  props = { value: '问题', onChange: vi.fn(), onSend: vi.fn(), canSend: true, attachments: [],
    onAddFiles: vi.fn(), onRemoveAttachment: vi.fn(), attachmentTitle: '添加图片',
    model: { id: 'one', name: '第一个模型', note: '说明一', icon: 'model' },
    models: [{ id: 'one', name: '第一个模型', note: '说明一', icon: 'model' }, { id: 'two', name: '第二个模型', note: '说明二', icon: 'model' }],
    onModelChange: vi.fn(), effort: '高', efforts: ['低', '高'], onEffortChange: vi.fn() }
})
afterEach(() => { act(() => root.unmount()); node.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })
const render = () => act(() => root.render(<PromptInput {...props} />))
const button = (label: string) => node.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement

it('shares the primary action position for stop, resume and sending while preserving disabled controls', () => {
  props.value = ''; props.canSend = false; props.busy = true; props.onStop = vi.fn(); render()
  expect(node.querySelectorAll('.prompt-send')).toHaveLength(1)
  act(() => button('停止生成').click())
  expect(props.onStop).toHaveBeenCalledOnce()
  props.busy = false; props.onResume = vi.fn(); props.actionDisabled = true; render()
  expect(button('继续生成').disabled).toBe(true)
  props.actionDisabled = false; render()
  act(() => button('继续生成').click())
  expect(props.onResume).toHaveBeenCalledOnce()
  props.value = '新问题'; props.onResume = undefined; props.canSend = true; render()
  expect(button('发送消息').disabled).toBe(false)
  expect(node.querySelectorAll('.prompt-send')).toHaveLength(1)
})

it('提交期间保持正文焦点，提交结束后可以直接继续输入', () => {
  props.autoFocus = true; render()
  const field = node.querySelector('textarea')!
  expect(document.activeElement).toBe(field)
  props.submitting = true; render()
  expect(field.readOnly).toBe(true)
  expect(document.activeElement).toBe(field)
  props.submitting = false; render()
  expect(field.readOnly).toBe(false)
  expect(document.activeElement).toBe(field)
})

it('Enter 提交，Shift+Enter 和组合输入不提交；回调不自行清空受控草稿', () => {
  props.autoFocus = true; render()
  const field = node.querySelector('textarea')!
  expect(document.activeElement).toBe(field)
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })))
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })))
  expect(props.onSend).not.toHaveBeenCalled()
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(props.onSend).toHaveBeenCalledOnce()
  expect(field.value).toBe('问题')
  props.canSend = false; render()
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(props.onSend).toHaveBeenCalledOnce()
})

it('技能标记以行内 token 显示图标与名称，不提供关闭按钮，并保留退格移除', () => {
  const remove = vi.fn()
  props.contextItems = [{ id: 'teach', label: 'teach', kind: 'skill', remove }]
  render()
  expect(node.querySelector('.prompt-context-chips')).toBeNull()
  const chip = node.querySelector('.prompt-inline-token')!
  expect(chip.getAttribute('data-kind')).toBe('skill')
  const token = node.querySelector('[data-astryx-token]')!
  expect(token.textContent).toBe('teach')
  expect(token.textContent).not.toContain('/')
  expect(token.querySelector('svg')).not.toBeNull()
  expect(button('移除技能 teach')).toBeNull()
  const field = node.querySelector('textarea')!
  const after = field.value.indexOf('问')
  expect(after).toBeGreaterThan(0)
  field.setSelectionRange(after, after)
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })))
  expect(remove).toHaveBeenCalledOnce()
  expect(node.querySelector('.prompt-inline-token')).toBeNull()
})

it('同一输入框保留多个技能标记，各自占自己的位置，退格只删掉光标前那一个', () => {
  const teach = vi.fn(), read = vi.fn()
  props.value = '问答'
  props.contextItems = [
    { id: 'teach', label: 'teach', kind: 'skill', offset: 0, remove: teach },
    { id: 'read', label: 'read', kind: 'skill', offset: 1, remove: read },
  ]
  render()
  const chips = [...node.querySelectorAll('.prompt-inline-token')]
  expect(chips).toHaveLength(2)
  expect(chips.map(chip => chip.textContent)).toEqual(['teach', 'read'])
  const field = node.querySelector<HTMLTextAreaElement>('textarea')!
  const at = field.value.lastIndexOf('答')
  field.setSelectionRange(at, at)
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })))
  expect(read).toHaveBeenCalledOnce()
  expect(teach).not.toHaveBeenCalled()
  expect(node.querySelectorAll('.prompt-inline-token')).toHaveLength(1)
  expect(node.querySelector('.prompt-inline-token')?.textContent).toBe('teach')
})

it('模型菜单挂到输入框外，保留受控选择、强度菜单互斥及 Escape', async () => {
  render()
  await act(async () => button('切换模型').click())
  expect(button('切换模型').getAttribute('aria-expanded')).toBe('true')
  const menu = document.querySelector('.prompt-model-menu[role="menu"]')!
  expect(node.contains(menu)).toBe(false)
  const second = menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[1]!
  await act(async () => second.click())
  expect(props.onModelChange).toHaveBeenCalledWith('two')
  expect(button('切换模型').getAttribute('aria-expanded')).toBe('false')
  expect(node.querySelector('.prompt-model-label')?.textContent).toBe('第一个模型')
  act(() => vi.advanceTimersByTime(140))
  expect(node.querySelector('.prompt-model-menu')).toBeNull()
  props.model = props.models[1]; render()
  expect(node.querySelector('.prompt-model-label')?.textContent).toBe('第二个模型')
  act(() => button('切换思考强度').click())
  act(() => (node.querySelector('.mi-effort-option') as HTMLButtonElement).click())
  expect(props.onEffortChange).toHaveBeenCalledWith('two', '低')
  await act(async () => button('切换模型').click())
  expect(node.querySelector('.prompt-model-menu.effort.closing')).not.toBeNull()
  await act(async () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  act(() => vi.advanceTimersByTime(140))
  expect(node.querySelector('.prompt-model-menu')).toBeNull()
  expect(button('切换模型').getAttribute('aria-expanded')).toBe('false')
})

it('输入框按镜像测量高度增减、封顶与内部滚动条切换，保留宿主禁用状态、提示及停止操作', () => {
  render()
  const field = node.querySelector('textarea')!
  const measure = node.querySelector('.prompt-measure') as HTMLTextAreaElement
  expect(measure).not.toBeNull()
  Object.defineProperty(measure, 'scrollHeight', { configurable: true, value: 320 })
  props.value = '更多行'; render()
  expect(field.style.height).toBe('200px')
  expect(field.style.overflowY).toBe('auto')
  Object.defineProperty(measure, 'scrollHeight', { configurable: true, value: 60 })
  props.value = '短'; render()
  expect(field.style.height).toBe('60px')
  expect(field.style.overflowY).toBe('clip')
  props.submitting = true; props.modelDisabled = true; props.effortDisabled = true
  props.status = { role: 'alert', text: '宿主未确认模型' }; props.busy = true; props.onStop = vi.fn(); render()
  expect(field.disabled).toBe(false)
  expect(field.readOnly).toBe(true)
  expect(button('添加附件').disabled).toBe(true)
  expect(button('切换模型').disabled).toBe(true)
  expect(button('切换思考强度').disabled).toBe(true)
  expect(node.querySelector('[role="alert"]')?.textContent).toBe('宿主未确认模型')
  act(() => button('停止生成').click())
  expect(props.onStop).toHaveBeenCalledOnce()
})

it('文件引用与技能共用行内 token：带文件类型图标、占位一致，并保留退格移除', () => {
  const remove = vi.fn()
  props.contextItems = [{ id: 'file:key', label: '《个人成长报告》.pdf', kind: 'attachment', icon: 'file-text', remove }]
  render()
  const chip = node.querySelector('.prompt-inline-token')!
  expect(chip.getAttribute('data-kind')).toBe('attachment')
  const token = node.querySelector('[data-astryx-token]')!
  expect(token.textContent).toBe('《个人成长报告》.pdf')
  expect(token.querySelector('[data-icon="file-text"]')).not.toBeNull()
  expect(button('移除文件 《个人成长报告》.pdf')).toBeNull()
  const field = node.querySelector('textarea')!
  const after = field.value.indexOf('问')
  field.setSelectionRange(after, after)
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })))
  expect(remove).toHaveBeenCalledOnce()
  expect(node.querySelector('.prompt-inline-token')).toBeNull()
})

it('输入 @ 唤起添加面板时正文保留焦点，@ 之后可以继续打字', () => {
  props.value = ''; props.autoFocus = true
  props.additions = { view: null, allowFiles: true, skills: [{ id: 'teach', label: 'teach', description: '教学技能' }],
    onView: vi.fn(), onSkill: vi.fn() }
  render()
  const field = node.querySelector('textarea')!
  expect(document.activeElement).toBe(field)
  props.value = '@'; props.additions = { ...props.additions, view: 'add' }; render()
  expect(node.querySelector('.prompt-panel')).not.toBeNull()
  expect(document.activeElement).toBe(field)
})

it('输入 @ 唤起面板后，鼠标划过选项也不抢正文焦点', () => {
  props.value = '@abc'; props.autoFocus = true
  props.additions = { view: 'add', allowFiles: true, skills: [{ id: 'teach', label: 'teach', description: '教学技能' }],
    onView: vi.fn(), onSkill: vi.fn() }
  render()
  const field = node.querySelector('textarea')!
  expect(document.activeElement).toBe(field)
  const row = node.querySelector('.prompt-panel-item[data-skill="teach"]')!
  act(() => row.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
  expect(document.activeElement).toBe(field)
})

it('点击加号打开添加面板时焦点落在第一项', () => {
  const onView = vi.fn((view: 'add' | 'skills' | null) => {
    props.additions = { ...props.additions!, view }
    render()
  })
  props.additions = { view: null, allowFiles: true, skills: [{ id: 'teach', label: 'teach', description: '教学技能' }],
    onView, onSkill: vi.fn() }
  render()
  act(() => button('添加').click())
  expect(onView).toHaveBeenCalledWith('add')
  expect(document.activeElement).toBe(button('附件'))
})

it('添加面板的附件入口标记为引用，并回到正文让用户接着描述文件', () => {
  props.additions = { view: 'add', allowFiles: true, skills: [], onView: vi.fn(), onSkill: vi.fn() }
  render()
  act(() => button('附件').click())
  const field = node.querySelector('textarea')!
  const file = new File(['x'], '报告.pdf', { type: 'application/pdf' })
  const input = node.querySelector('input[type="file"]') as HTMLInputElement
  Object.defineProperty(input, 'files', { value: [file] })
  act(() => input.dispatchEvent(new Event('change', { bubbles: true })))
  expect(props.onAddFiles).toHaveBeenCalledWith([file], { reference: true })
  expect(document.activeElement).toBe(field)
})

it('文件选择和拖入只交给宿主，保留拖拽反馈和队列可见性', () => {
  props.accept = 'image/png'; render()
  const file = new File(['x'], 'one.png', { type: 'image/png' })
  const input = node.querySelector('input[type="file"]') as HTMLInputElement
  Object.defineProperty(input, 'files', { value: [file] })
  act(() => input.dispatchEvent(new Event('change', { bubbles: true })))
  expect(props.onAddFiles).toHaveBeenCalledWith([file])
  expect(input.accept).toBe('image/png')
  const form = node.querySelector('form')!
  act(() => form.dispatchEvent(new Event('dragenter', { bubbles: true, cancelable: true })))
  expect(form.classList.contains('dragging')).toBe(true)
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } })
  act(() => form.dispatchEvent(drop))
  expect(form.classList.contains('dragging')).toBe(false)
  expect(props.onAddFiles).toHaveBeenCalledTimes(2)
  props.attachments = [{ id: 'one', kind: 'document', name: '活动中', size: 1, progress: 20 }, { id: 'two', kind: 'document', name: '等待中', size: 1, progress: 0 }]; render()
  expect(node.querySelectorAll('.prompt-tile')).toHaveLength(1)
  expect(node.querySelector('.prompt-tile')?.getAttribute('title')).toBe('活动中')
})

it('附件立即脱流退场，280ms 后才请求宿主删除，卸载取消未完成计时', () => {
  props.attachments = [{ id: 'one', kind: 'document', name: '文件', size: 1 }]; render()
  act(() => (node.querySelector('.pt-dismiss') as HTMLButtonElement).click())
  expect(node.querySelector('.prompt-tile.leaving')).not.toBeNull()
  expect((node.querySelector('.prompt-attachments') as HTMLElement).style.height).toBe('0px')
  act(() => vi.advanceTimersByTime(279))
  expect(props.onRemoveAttachment).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(1))
  expect(props.onRemoveAttachment).toHaveBeenCalledWith('one')
  act(() => (node.querySelector('.pt-dismiss') as HTMLButtonElement).click())
  act(() => root.render(null))
  act(() => vi.advanceTimersByTime(280))
  expect(props.onRemoveAttachment).toHaveBeenCalledTimes(1)
})
