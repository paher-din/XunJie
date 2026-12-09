// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PromptInput } from '@xunjie/ui/chat'
import { DraftReferencesProvider } from '../components/workspace/references/DraftReferences'
import { WorkspaceReferenceComposer, type DraftSkillsController } from '../components/workspace/references/WorkspaceReferences'
import { ReliableQuestionDraft } from '../reliable-workspace/draft'
import type { ReliableActions } from '../reliable-workspace/actions'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { useSkillCatalog, draftSkillOption, type SkillCatalogEntry } from './skills'
import { isStudentVisibleTool, TeachingToolRecords } from './TeachingToolRecords'
import type { TeachingToolRecord } from '@xunjie/contracts/teaching-agent'
import { composerView, waitForComposerComposition } from '../components/workspace/references/composer-view'
import { DraftStore } from '../reliable-workspace/draft-store'

let root: Root, host: HTMLDivElement
const cleanup: (() => void)[] = []
const settle = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await new Promise(resolve => setTimeout(resolve, 0)) }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount(); cleanup.splice(0).forEach(dispose => dispose()); await settle() })
  host.remove(); vi.useRealTimers(); vi.unstubAllGlobals()
})

it('preserves selected task references on text replacement and respects a read-only composer', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const remove = vi.fn()
  const noop = () => {}
  let value = '原正文'
  const onChange = vi.fn((text: string) => { value = text; render(false) })
  const render = (readOnly: boolean) => {
    root.render(createElement(PromptInput, { value, onChange, onSend: noop, canSend: true, textareaProps: { readOnly },
      attachments: [], onAddFiles: noop, onRemoveAttachment: noop, attachmentTitle: '添加附件',
      model: { id: 'test', name: '测试模型', note: '', icon: 'skill' }, models: [], onModelChange: noop,
      effort: '默认', efforts: [], onEffortChange: noop,
      contextItems: [{ id: 'checklist', label: '学习清单', kind: 'task', offset: 0, caret: 'none', preserveOnTextEdit: true, remove }] }))
  }
  await act(async () => render(false))
  const editor = host.querySelector('textarea')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    setValue.call(editor, '新正文')
    editor.setSelectionRange(3, 3)
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(onChange).toHaveBeenCalledExactlyOnceWith('新正文')
  expect(remove).not.toHaveBeenCalled()
  expect(editor.value).not.toBe('新正文')
  expect(editor.value.slice(editor.selectionStart)).toBe('')
  await act(async () => render(true))
  editor.setSelectionRange(editor.value.length - value.length, editor.value.length - value.length)
  await act(async () => { editor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Backspace' })) })
  expect(remove).not.toHaveBeenCalled()
  await act(async () => render(false))
  await act(async () => { editor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Backspace' })) })
  expect(remove).toHaveBeenCalledTimes(1)
})

it('pins only the chosen version without treating global defaults or an empty pin list as disabled skills', async () => {
  const key = crypto.randomUUID(), first = { skillId: crypto.randomUUID(), version: 1 }, second = { skillId: crypto.randomUUID(), version: 2 }
  const draft = new ReliableQuestionDraft(key, { read: async () => ({ draftId: crypto.randomUUID(), revision: 0, revisionId: null, question: '', references: [] }),
    receipt: async () => null, sync: vi.fn() })
  await draft.open(); draft.suspend(); cleanup.push(() => draft.dispose())
  const state = { receivers: [], ready: true, active: true, items: [] }
  const actions = { subscribe: () => () => {}, snapshot: () => state } as unknown as ReliableActions
  await act(async () => {
    root.render(createElement(DraftReferencesProvider, { workspaceKey: key, draft, actions,
      skillCatalog: { options: [{ ...first, name: '全局技能', description: '保持可用' }, { ...second, name: '固定技能', description: '本次固定版本' }],
        defaults: [first, second], loading: false, error: '', reload() {} }, children: createElement(WorkspaceReferenceComposer) })); await settle()
  })
  await act(async () => { host.querySelector('button')!.click(); await settle() })
  const boxes = host.querySelectorAll<HTMLInputElement>('.wr-skills input')
  expect(Array.from(boxes).map(input => input.checked)).toEqual([false, false])
  expect(draft.capture().skills).toBeUndefined()
  await act(async () => { boxes[1].click(); await settle() })
  expect(draft.capture().skills).toEqual([second])
  expect(host.textContent).toContain('已固定 1 个版本')
  await act(async () => { boxes[1].click(); await settle() })
  expect(draft.capture().skills).toEqual([])
  expect(host.querySelector('.wr-skills > summary')?.textContent).toContain('使用已启用技能')
  await act(async () => {
    Array.from(host.querySelectorAll('button')).find(button => button.textContent === '取消版本固定')!.click(); await settle()
  })
  expect(draft.capture().skills).toBeUndefined()
})

it('keeps the same composing textarea, caret and focus while catalog changes, and edits pins without replacing the controller', async () => {
  const key = crypto.randomUUID(), skill = { skillId: crypto.randomUUID(), version: 1 }
  const draft = new ReliableQuestionDraft(key, { read: async () => ({ draftId: crypto.randomUUID(), revision: 0, revisionId: null, question: '', references: [] }),
    receipt: async () => null, sync: vi.fn() })
  await draft.open(); draft.suspend(); cleanup.push(() => draft.dispose())
  const create = vi.fn(async () => {})
  const actionState = { receivers: [{ receiverId: 'original', location: 'remote', kind: 'question' }], ready: true, active: true, items: [] }
  const actions = { subscribe: () => () => {}, snapshot: () => actionState, create } as unknown as ReliableActions
  const catalog: Omit<DraftSkillsController, 'choose' | 'selected'> = { options: [], loading: true, error: '', reload() {} }
  const render = async () => act(async () => {
    root.render(createElement(DraftReferencesProvider, { workspaceKey: key, draft, actions, skillCatalog: { ...catalog },
      children: createElement(WorkspaceReferenceComposer) })); await settle()
  })
  await render()
  await act(async () => { host.querySelector<HTMLButtonElement>('button')!.click(); await settle() })
  const textarea = host.querySelector('textarea')!
  await act(async () => { draft.change('中文输入中', []); await settle() })
  textarea.focus(); textarea.setSelectionRange(2, 4)
  await act(async () => { textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); await settle() })
  catalog.loading = false; catalog.options = [draftSkillOption({ ...skill, name: '分析思路', description: '先核对依据', selected: false, disabled: false,
    unavailable: { reason: 'not-selected', detail: '尚未在范围中选用' } } as SkillCatalogEntry)]
  await render()
  expect(host.querySelector('textarea')).toBe(textarea)
  expect(document.activeElement).toBe(textarea)
  expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([2, 4])
  expect(host.querySelector<HTMLInputElement>('.wr-skills input')!.disabled).toBe(false)
  await act(async () => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true })); await settle() })
  expect(create).not.toHaveBeenCalled()
  await act(async () => {
    textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    host.querySelector<HTMLInputElement>('.wr-skills input')!.click(); await settle()
  })
  expect(draft.capture().skills).toEqual([skill])
  expect(draft.snapshot().question).toBe('中文输入中')
  expect(host.querySelector('textarea')).toBe(textarea)
  await act(async () => { textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true })); await settle() })
  expect(create).toHaveBeenCalledTimes(1)
})

it('preserves textarea focus/caret only for pointer Skill activation and leaves keyboard focus on the checkbox', async () => {
  const key = crypto.randomUUID(), skill = { skillId: crypto.randomUUID(), version: 1 }
  const draft = new ReliableQuestionDraft(key, { read: async () => ({ draftId: crypto.randomUUID(), revision: 0, revisionId: null, question: '', references: [] }),
    receipt: async () => null, sync: vi.fn() })
  await draft.open(); draft.suspend(); cleanup.push(() => draft.dispose())
  const state = { receivers: [], ready: true, active: true, items: [] }
  const actions = { subscribe: () => () => {}, snapshot: () => state } as unknown as ReliableActions
  const catalog = { options: [{ ...skill, name: 'evidence-diagnosis', description: '原证据' }], loading: false, error: '', reload() {} }
  const render = async () => act(async () => {
    root.render(createElement(DraftReferencesProvider, { workspaceKey: key, draft, actions, skillCatalog: { ...catalog },
      children: createElement(WorkspaceReferenceComposer) })); await settle()
  })
  await render()
  await act(async () => { host.querySelector('button')!.click(); draft.change('用于保留原问题中的选区位置', []); await settle() })
  const textarea = host.querySelector('textarea')!, summary = host.querySelector<HTMLElement>('.wr-skills > summary')!
  const checkbox = host.querySelector<HTMLInputElement>('.wr-skills input')!
  // jsdom does not perform pointerdown's default focus action. Model that browser
  // action explicitly so this fails if pointer focus preservation is removed.
  const pointerActivate = async (target: HTMLElement, focusTarget = target) => act(async () => {
    const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
    target.dispatchEvent(down)
    if (!down.defaultPrevented) focusTarget.focus()
    target.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }))
    target.click(); await settle()
  })
  textarea.focus(); textarea.setSelectionRange(3, 7, 'backward')
  await pointerActivate(summary)
  expect(document.activeElement).toBe(textarea)
  await pointerActivate(checkbox)
  expect(checkbox.checked).toBe(true)
  expect(draft.capture().skills).toEqual([skill])
  expect(document.activeElement).toBe(textarea)
  expect([textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection]).toEqual([3, 7, 'backward'])
  // Keyboard Tab moves to the control, and Space activates it without a pointer.
  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    checkbox.focus()
    checkbox.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }))
    checkbox.click(); await settle()
  })
  expect(checkbox.checked).toBe(false)
  expect(document.activeElement).toBe(checkbox)
  await render()
  expect(document.activeElement).toBe(checkbox)
  // Starting a pointer gesture from another focused control keeps normal focus.
  await pointerActivate(summary)
  expect(document.activeElement).toBe(summary)
  await pointerActivate(checkbox)
  expect(document.activeElement).toBe(checkbox)
})

it.each([
  { disabled: true, reason: 'not-selected' },
  { disabled: false, reason: 'dependency-missing' },
  { disabled: false, reason: 'dependency-unavailable' },
  { disabled: false, reason: 'version-missing' },
] as const)('keeps $reason disabled=$disabled unavailable for explicit question selection', async ({ disabled, reason }) => {
  const option = draftSkillOption({ skillId: crypto.randomUUID(), version: 1, name: '原 Skill', description: '固定内容', selected: false, disabled,
    unavailable: { reason, detail: 'owner 判定不可用' } } as SkillCatalogEntry)
  expect(option.unavailable).toBeTruthy()
  // The same mapped options consumed by ActivityReferences remain disabled in the real composer.
  const key = crypto.randomUUID()
  const draft = new ReliableQuestionDraft(key, { read: async () => ({ draftId: crypto.randomUUID(), revision: 0, revisionId: null, question: '', references: [] }),
    receipt: async () => null, sync: vi.fn() })
  await draft.open(); draft.suspend(); cleanup.push(() => draft.dispose())
  const state = { receivers: [], ready: true, active: true, items: [] }
  const actions = { subscribe: () => () => {}, snapshot: () => state } as unknown as ReliableActions
  await act(async () => { root.render(createElement(DraftReferencesProvider, { workspaceKey: key, draft, actions,
    skillCatalog: { options: [option], loading: false, error: '', reload() {} }, children: createElement(WorkspaceReferenceComposer) })); await settle() })
  await act(async () => { host.querySelector('button')!.click(); await settle() })
  expect(host.querySelector<HTMLInputElement>('.wr-skills input')!.disabled).toBe(true)
})

it('ignores a late catalog from the previous identity and sends the new expected-subject headers', async () => {
  const identity: SpaceIdentity = { environmentId: crypto.randomUUID(), spaceId: crypto.randomUUID(), principalId: crypto.randomUUID(),
    name: '旧主体', kind: 'personal' }
  const next = { ...identity, principalId: crypto.randomUUID(), name: '新主体' }
  let release!: (value: Response) => void
  const oldRead = new Promise<Response>(resolve => { release = resolve })
  const fetch = vi.fn(async (_route: string, options: RequestInit) => {
    const subject = (options.headers as Record<string, string>)['x-xj-expected-subject']
    return subject.endsWith(identity.principalId) ? oldRead : new Response(JSON.stringify({ skills: [] }))
  })
  vi.stubGlobal('fetch', fetch)
  function Catalog({ identity: subject }: { identity: SpaceIdentity }) {
    const catalog = useSkillCatalog(subject, 'personal', 'test')
    return createElement('p', null, `${subject.name}:${catalog.error || (catalog.data ? '已读取' : '等待读取')}`)
  }
  await act(async () => { root.render(createElement(Catalog, { identity })); await settle() })
  await act(async () => { root.render(createElement(Catalog, { identity: next })); await settle() })
  expect(host.textContent).toBe('新主体:已读取')
  await act(async () => { release(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })); await settle() })
  expect(host.textContent).toBe('新主体:已读取')
  expect(fetch.mock.calls.at(-1)![1].headers).toMatchObject({ 'x-xj-namespace': 'test',
    'x-xj-expected-subject': [next.environmentId, next.spaceId, next.principalId].join('.') })
})

it.each(['skill_load', 'skill_read'])('explains %s in student language without exposing internal Skill data', async name => {
  const onLocate = vi.fn()
  const loaded = { skillId: crypto.randomUUID(), version: 3, source: 'package-source', packageVersion: '2.0',
    packageDigest: 'a'.repeat(64), path: name === 'skill_load' ? 'SKILL.md' : 'references/example.md', encoding: 'utf8',
    mediaType: 'text/markdown', byteLength: 12, digest: 'b'.repeat(64), originalDigest: 'c'.repeat(64),
    content: '固定的原内容', offset: 6, totalByteLength: 40, complete: false }
  const record = { commandId: crypto.randomUUID(), runId: crypto.randomUUID(), name, arguments: {}, basis: {}, state: 'settled', outcome: 'completed',
    result: { loaded, sourceState: 'fixed-current' }, source: { label: 'package-source · v3', contentId: loaded.skillId } } as unknown as TeachingToolRecord
  await act(async () => { root.render(createElement(TeachingToolRecords, { records: [record], onLocate })); await settle() })
  expect(host.textContent).toContain(name === 'skill_load' ? '使用技能' : '查看技能资料')
  expect(host.querySelector('.agent-trace-description')).toBeNull()
  await act(async () => { host.querySelector<HTMLButtonElement>('.teaching-tool-record > .agent-trace-trigger')!.click(); await settle() })
  const detail = host.querySelector<HTMLElement>('.teaching-tool-body')!
  expect(detail.textContent).toContain('已根据这项技能整理本次回答')
  expect(host.textContent).not.toContain('固定的原内容')
  expect(host.textContent).not.toContain('6–18 / 40')
  expect(host.textContent).not.toContain('固定 Skill 来源')
  expect(onLocate).not.toHaveBeenCalled()
})

it('shows the exact tool name and model arguments in the expanded execution trace', async () => {
  const record = { commandId: crypto.randomUUID(), runId: crypto.randomUUID(), name: 'schedule',
    arguments: { action: 'create', name: '提醒睡觉', schedule: { kind: 'once', inMinutes: 1 } },
    basis: {}, state: 'settled', outcome: 'completed', feedback: '已建好「提醒睡觉」，下次在 00:17。',
    result: { message: '已建好「提醒睡觉」', nextRunAt: '2026-12-06T16:17:00.000Z' }, source: null } as unknown as TeachingToolRecord
  await act(async () => { root.render(createElement(TeachingToolRecords, { records: [record] })); await settle() })
  expect(host.textContent).toContain('设置定时任务')
  // 原始工具名不进折叠行：学生看中文名，需要排查的人展开「工具调用」再看。
  expect(host.textContent).not.toContain('schedule')
  await act(async () => { host.querySelector<HTMLButtonElement>('.teaching-tool-record > .agent-trace-trigger')!.click(); await settle() })
  const detail = host.querySelector<HTMLElement>('.teaching-tool-call')!
  expect(host.querySelector('.teaching-tool-call-name')!.textContent).toBe('schedule')
  expect(detail.textContent).toContain('"inMinutes": 1')
  expect(host.querySelector('.teaching-tool-record')!.textContent).toContain('已建好「提醒睡觉」')
})

it('shows saved learning preferences as readable statements without exposing activity metadata', async () => {
  const record = { commandId: crypto.randomUUID(), runId: crypto.randomUUID(), name: 'read_student_facts',
    arguments: {}, basis: {}, state: 'settled', outcome: 'completed', feedback: '', source: null,
    result: { facts: [{ factId: crypto.randomUUID(), kind: 'preference', topic: '讲解方式',
      statement: '希望先看具体例子，再理解概念。', source: { eventId: crypto.randomUUID(), seq: 1,
        activityId: crypto.randomUUID(), createdAt: new Date().toISOString() }, contentVersion: 1,
      scope: { kind: 'global' }, reviewStatus: 'confirmed', supersedes: null, retractedBy: null }],
      activity: { activityId: crypto.randomUUID(), goal: '学习 Python', courseId: null },
      continuation: { state: 'same-activity', detail: '只读取当前活动的明确偏好。' }, unknown: [] } } as unknown as TeachingToolRecord
  await act(async () => { root.render(createElement(TeachingToolRecords, { records: [record] })); await settle() })
  await act(async () => { host.querySelector<HTMLButtonElement>('.teaching-tool-record > .agent-trace-trigger')!.click(); await settle() })
  expect(host.querySelector('.agent-trace-description')).toBeNull()
  expect(host.textContent).toContain('希望先看具体例子，再理解概念。')
  expect(host.textContent).not.toContain('same-activity')
  expect(host.textContent).not.toContain('contentVersion')
})

it('labels course and platform profile reads by what was opened', async () => {
  const records = ['read_student_course_profile', 'read_student_platform_profile', 'read_student_profile'].map(name => ({
    commandId: crypto.randomUUID(), runId: crypto.randomUUID(), name, arguments: {}, basis: {}, state: 'settled',
    outcome: 'completed', feedback: '已找到学生画像。', source: null, result: { source: { profileKey: 'platform' } },
  } as unknown as TeachingToolRecord))
  await act(async () => { root.render(createElement(TeachingToolRecords, { records, embedded: true })); await settle() })
  const labels = Array.from(host.querySelectorAll('.teaching-tool-title')).map(item => item.textContent)
  expect(labels).toEqual(['查看学生课程画像', '查看学生平台画像', '查看学生平台画像'])
  expect(host.textContent).not.toContain('完成学习操作')
})

it('summarizes material search in student language and hides source internals', async () => {
  const record = { commandId: crypto.randomUUID(), runId: crypto.randomUUID(), name: 'search_materials',
    arguments: { query: 'Python' }, basis: {}, state: 'settled', outcome: 'completed', feedback: '', source: null,
    result: { search: { query: 'Python', scope: { courseMaterials: true, skillAttachments: true }, matches: [],
      sources: [{ state: 'searched', source: { kind: 'skill-attachment', id: 'private-source-id', version: '1',
        path: 'SKILL.md' }, searchedChars: 400 }],
      coverage: { sourceCount: 1, searchedSourceCount: 1, excludedSourceCount: 0, searchedChars: 400,
        kinds: ['skill-attachment'] }, truncated: false } } } as unknown as TeachingToolRecord
  await act(async () => { root.render(createElement(TeachingToolRecords, { records: [record] })); await settle() })
  await act(async () => { host.querySelector<HTMLButtonElement>('.teaching-tool-record > .agent-trace-trigger')!.click(); await settle() })
  expect(host.querySelector('.agent-trace-description')).toBeNull()
  expect(host.textContent).toContain('查找学习材料 · Python')
  expect(host.textContent).toContain('在 1 份资料的已查范围内未找到「Python」。')
  expect(host.textContent).not.toContain('private-source-id')
  expect(host.textContent).not.toContain('searchedChars')
})

it('keeps discovery, loading and polling calls visible in the student execution history', () => {
  expect(['discover_tools', 'load_tools', 'read_tool_result', 'execution_query', 'skill_load', 'skill_read', 'student_ask']
    .every(name => isStudentVisibleTool(name))).toBe(true)
  expect(['read_student_facts', 'search_materials', 'read_work', 'course_operation']
    .every(name => isStudentVisibleTool(name))).toBe(true)
})

it('restores the caret/open/focus at the visible-view boundary and never steals focus on later responses', async () => {
  const key = crypto.randomUUID()
  const draft = new ReliableQuestionDraft(key, { read: async () => ({ draftId: crypto.randomUUID(), revision: 0, revisionId: null, question: '', references: [] }),
    receipt: async () => null, sync: vi.fn() })
  await draft.open(); draft.suspend(); cleanup.push(() => draft.dispose())
  const state = { receivers: [], ready: true, active: true, items: [] }
  const actions = { subscribe: () => () => {}, snapshot: () => state } as unknown as ReliableActions
  let visible = true
  const render = async () => act(async () => {
    root.render(createElement('div', null,
      createElement('input', { 'aria-label': '独立焦点' }),
      !visible && createElement('input', { 'aria-label': '设置字段' }),
      createElement('div', { hidden: !visible, inert: !visible }, createElement(DraftReferencesProvider, { workspaceKey: key, draft, actions, viewActive: visible,
        children: createElement(WorkspaceReferenceComposer) })))); await settle()
  })
  await render()
  await act(async () => { host.querySelector('button')!.click(); draft.change('原问题的光标位置', []); await settle() })
  const textarea = host.querySelector('textarea')!
  textarea.focus(); textarea.setSelectionRange(2, 5, 'backward')
  await act(async () => { textarea.dispatchEvent(new Event('select', { bubbles: true })); await settle() })
  visible = false; await render()
  host.querySelector<HTMLInputElement>('[aria-label="设置字段"]')!.focus()
  visible = true; await render()
  expect(host.querySelector('textarea')).toBe(textarea)
  expect([textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection]).toEqual([2, 5, 'backward'])
  expect(document.activeElement).toBe(textarea)
  const independent = host.querySelector<HTMLInputElement>('[aria-label="独立焦点"]')!
  independent.focus()
  await act(async () => { draft.change('响应期间修改的原问题', []); await settle() })
  expect(document.activeElement).toBe(independent)
  expect(composerView(key)).not.toHaveProperty('question')
  // A genuine remount uses the same UI-only cache; another workspace has no borrowed view.
  textarea.focus(); textarea.setSelectionRange(1, 3)
  await act(async () => { textarea.dispatchEvent(new Event('select', { bubbles: true })); root.render(null); await settle() })
  await render()
  expect(host.querySelector('textarea')).not.toBeNull()
  expect([host.querySelector('textarea')!.selectionStart, host.querySelector('textarea')!.selectionEnd]).toEqual([1, 3])
  expect(composerView(crypto.randomUUID())).toEqual({ open: false })
})

it('waits for composition end and protects the final Chinese text before allowing navigation', async () => {
  const key = crypto.randomUUID()
  const draft = new ReliableQuestionDraft(key, { read: async () => ({ draftId: crypto.randomUUID(), revision: 0, revisionId: null, question: '', references: [] }),
    receipt: async () => null, sync: vi.fn() })
  await draft.open(); draft.suspend(); cleanup.push(() => draft.dispose())
  const state = { receivers: [], ready: true, active: true, items: [] }
  const actions = { subscribe: () => () => {}, snapshot: () => state } as unknown as ReliableActions
  await act(async () => { root.render(createElement(DraftReferencesProvider, { workspaceKey: key, draft, actions,
    children: createElement(WorkspaceReferenceComposer) })); await settle() })
  await act(async () => { host.querySelector('button')!.click(); await settle() })
  const textarea = host.querySelector('textarea')!
  await act(async () => { textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); await settle() })
  let navigated = false
  const navigation = waitForComposerComposition(key).then(async () => { await draft.leave(); navigated = true })
  await settle(); expect(navigated).toBe(false); expect(textarea.isConnected).toBe(true)
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '最终输入的中文')
  await act(async () => { textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); await navigation; await settle() })
  expect(navigated).toBe(true)
  expect((await new DraftStore().read(key))!.question).toBe('最终输入的中文')
})
