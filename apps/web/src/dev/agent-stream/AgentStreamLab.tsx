import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AgentEmptyState, ChatViewport, PromptInput, type PromptModelOption } from '@xunjie/ui/chat'
import { Button } from '@xunjie/ui/foundation'
import type { AgentConversation } from '@xunjie/contracts/agent-service'
import { SessionConversation, SESSION_FAILURE_FAMILIES } from '../../product/SessionConversation'
import { SessionQuestionBox } from '../../product/SessionQuestion'
import { ProductComposerDock } from '../../product/ProductPromptInput'
import { useConversationScroll } from '../../product/conversation-scroll'
import type { AgentSessionController } from '../../product/useAgentSession'
import { SCENARIOS, coverage, failureScript, type LabSetup, type ScriptCase } from './scenarios'
import { StreamEngine, type ScenarioId, type TurnScript } from './engine'
import { TOOL_GROUPS, toolCoverage } from './tools'
import { devImages } from './images'
import '../../product/product.css'
import '../../product/product-agent.css'
import '../../product/conversation-empty-state.css'
import './agent-stream-lab.css'

const SESSION_ID = '00000000-4000-8000-8000-0000000000ff'
const MODELS: PromptModelOption[] = [{ id: 'dev-stream', name: '开发模拟信息流', note: '不发起模型请求', icon: 'model' }]
const UNCLASSIFIED = 'dev-unclassified'

/** 失败剧本直接读产品分族表：族名、失败码、文案都在那里，预览页不另抄一份。 */
const FAILURE_CODES = SESSION_FAILURE_FAMILIES.map(family => ({ label: family.label, codes: family.codes }))

/**
 * 开发预览页：左侧是状态目录，右侧是正式的 SessionConversation 渲染路径。
 * 每一类对应对话页的一种处境，跑的是同一套产品组件，只有投影数据是模拟的。
 * 「回合进行中」的剧本会停在半路，点「继续」才往下走，中间态才看得清。
 */
export default function AgentStreamLab() {
  const [scenario, setScenario] = useState<ScenarioId>('student')
  const [picked, setPicked] = useState('')
  const [setup, setSetup] = useState<LabSetup>({ history: 6 })
  const [speed, setSpeed] = useState(1)
  const [draft, setDraft] = useState('')
  const [playing, setPlaying] = useState(false)
  const [pending, setPending] = useState<{ script: TurnScript; token: number } | null>(null)
  const [reason, setReason] = useState<string>(SESSION_FAILURE_FAMILIES[0].codes[0])
  const [action, setAction] = useState('')
  const [toolFilter, setToolFilter] = useState('')
  const engine = useMemo(() => new StreamEngine({ sessionId: SESSION_ID, history: setup.history ?? 0, historyScale: setup.scale ?? 'short' }),
    [setup.history, setup.scale])
  const held = useSyncExternalStore(engine.subscribeStatus, engine.statusSnapshot)
  useEffect(() => () => engine.dispose(), [engine])
  useEffect(() => { engine.setSpeed(speed) }, [engine, speed])
  const conversation = useSyncExternalStore(engine.subscribe, engine.snapshot)
  const { scroller, atBottom, onScroll, onJump, backToBottom } = useConversationScroll(true)
  const active = conversation.turns.some(turn => turn.state === 'active')
  // 切状态是整段跳转，不是用户自己往下滚：跳转后的一小段窗口里贴住底部，
  // 别让等待行藏在输入坞后面。
  const stickBottom = useRef(backToBottom)
  stickBottom.current = backToBottom
  const pinUntil = useRef(0)
  const definition = SCENARIOS[scenario]
  const run = useRef(0)

  // 剧本要等新引擎（换了历史长度就会换）挂上再放，否则会写到已被替换的那份投影里。
  useEffect(() => {
    if (!pending) { return }
    const token = pending.token
    setPlaying(true)
    engine.reset()
    engine.play(pending.script, () => { if (run.current === token) setPlaying(false) })
    pinUntil.current = performance.now() + 900
  }, [engine, pending])

  useEffect(() => {
    if (performance.now() < pinUntil.current) stickBottom.current()
  }, [conversation])

  const play = useCallback((script: TurnScript) => {
    run.current += 1
    setPending({ script, token: run.current })
  }, [])

  /** 点过的条目留一份：重放不必再按 key 回目录里找，工具列和场景列共用这一处。 */
  const pickedCase = useRef<ScriptCase | null>(null)

  /** 点一条状态：先按它要求的会话形状重置，再放剧本；没有剧本的就只重置。
   *  带图片的条目要先把缩略图存进本机预览仓再放，否则消息渲染时读不到。 */
  const select = useCallback((key: string, item: ScriptCase) => {
    setPicked(key)
    pickedCase.current = item
    setAction('')
    engine.stop()
    setPlaying(false)
    pinUntil.current = performance.now() + 900
    run.current += 1
    const token = run.current
    setSetup(item.setup ?? { history: 6 })
    const script = item.script
    if (!script) { setPending(null); return }
    if (!item.images) { setPending({ script, token }); return }
    setPending(null)
    void devImages(SESSION_ID, item.images === 'ready').then(result => {
      if (run.current !== token) return
      if (result.error) setAction('图片准备失败：' + result.error)
      setPending({ script: { ...script, images: result.images }, token })
    })
  }, [engine])

  const replayPicked = useCallback(() => {
    if (pickedCase.current) select(picked, pickedCase.current)
  }, [picked, select])

  // 换场景：目录不同，选中项回到第一条（不自动播放，避免一切换就跑起来）
  useEffect(() => {
    setPicked('')
    pickedCase.current = null
    setPending(null)
    setSetup({ history: 6 })
  }, [scenario])

  // 真实 controller 的 busy 只在一次客户端调用在途时为真，提问等待用户时是 false。
  const [responding, setResponding] = useState(false)
  // client 必须稳定：图片预览的 loader 以它为依赖，跟着每一次投影更新换身份，
  // 读不到图的引用就会被反复重取（一条消息一轮发布一次请求）。
  const conversationRef = useRef(conversation)
  conversationRef.current = conversation
  const client = useMemo(() => ({
    scope: 'dev-stream', subject: { namespace: 'dev', spaceKey: 'stream', identity: { kind: 'personal' as const, environmentId: SESSION_ID, spaceId: SESSION_ID, principalId: SESSION_ID } },
    conversation: async () => conversationRef.current,
  }), [])
  const controller = useMemo(() => ({
    client, sessionId: SESSION_ID, conversation, busy: responding,
    error: setup.failLoad ? '这段对话暂时无法读取，请稍后再试。' : '', active,
    refresh: async () => {}, replay: async () => {}, loadEarlier: async () => undefined, historyReader: undefined,
    control: async () => { engine.stop(); setPlaying(false) },
    respond: async (questionId: string, _version: number, answer: Record<string, string>) => {
      setResponding(true)
      try { engine.answerQuestion(questionId, answer) } finally { setResponding(false) }
    },
    inputControl: async () => {},
    send: async () => { throw new Error('开发模拟信息流不接受真实发送。') },
    outbox: { pending: () => [] },
  } as unknown as AgentSessionController), [client, conversation, active, engine, responding, setup.failLoad])

  // 作答后问题离开 pending：留 240ms 让收起动效跑完，跟产品里的 closing 一致。
  const pendingQuestion = conversation.questions.find(question => question.state === 'pending')
  const [closing, setClosing] = useState<AgentConversation['questions'][number] | null>(null)
  useEffect(() => {
    if (pendingQuestion) { setClosing(null); return }
    setClosing(current => {
      if (current) return current
      const answered = [...conversation.questions].reverse().find(item => item.state !== 'pending')
      return answered ?? null
    })
  }, [pendingQuestion, conversation.questions])
  useEffect(() => {
    if (!closing || pendingQuestion) return
    const timer = window.setTimeout(() => setClosing(null), 240)
    return () => window.clearTimeout(timer)
  }, [closing, pendingQuestion])
  const shownQuestion = pendingQuestion ?? closing ?? undefined

  const queued = conversation.inputs.filter(input => input.state === 'deferred')
  const queue = queued.length ? { message: `已加入队列 ${queued.length} 条，本轮结束后按顺序发送：「${queued[0].text.slice(0, 24)}${queued[0].text.length > 24 ? '…' : ''}」` } : undefined
  const empty = !conversation.messages.length && !conversation.turns.length
  const stats = coverage()
  const tools = toolCoverage()
  const needle = toolFilter.trim().toLowerCase()
  const failureCount = FAILURE_CODES.reduce((sum, item) => sum + item.codes.length, 0)
  const readOnly = !!setup.readOnly

  const openCitation = useCallback((item: { citation: { label: string } }) => setAction('打开引用：' + item.citation.label), [])
  const openWorkspace = useCallback((id: string) => setAction('打开工作区：' + id), [])
  // 教师课程的回复回执：正式页面里是作业结果与草稿按钮，这里只留最能看出差异的那一个。
  const renderReplyTools = scenario === 'teacher'
    ? (tools: AgentConversation['tools']) => tools.filter(tool => tool.name === 'save_task_design').map(tool =>
      <Button key={tool.toolCallId} variant="outline" onClick={() => setAction('打开任务草稿：' + tool.toolCallId)}>打开任务草稿</Button>)
    : undefined

  return <div className="agent-stream-lab">
    <aside className="agent-stream-lab-side" aria-label="模拟信息流控制" data-playing={playing || undefined} data-held={held || undefined}>
      <h1>Agent 对话流 · 开发模拟</h1>
      <p>不调用真实模型；对话区走正式的 SessionConversation 渲染路径。左边按处境挑，中间按工具挑。</p>
      <fieldset>
        <legend>场景</legend>
        {(Object.keys(SCENARIOS) as ScenarioId[]).map(id => <button key={id} type="button" data-on={scenario === id || undefined}
          onClick={() => setScenario(id)}>{SCENARIOS[id].label}</button>)}
      </fieldset>
      <p className="agent-stream-lab-hint">{definition.hint}</p>
      <p className="agent-stream-lab-stat">{stats.groups} 类 · {stats.cases} 条 · 跑流 {stats.scripts} · 失败码 {failureCount}</p>

      {held && <div className="agent-stream-lab-held" role="status">
        <span>已停在半路</span>
        <Button onClick={() => engine.resume()}>继续 ▸</Button>
      </div>}

      {definition.groups.map((group, groupIndex) => <details key={group.label} className="agent-stream-lab-group"
        ref={node => { if (node && !node.dataset.ready) { node.dataset.ready = '1'; node.open = groupIndex < 2 } }}>
        <summary>{group.label}<span>{group.cases.length}</span></summary>
        <p className="agent-stream-lab-hint">{group.hint}</p>
        {group.cases.map(item => {
          const key = group.label + '/' + item.name
          return <button key={key} type="button" data-case={key} data-on={picked === key || undefined}
            onClick={() => select(key, item)}>
            <b>{item.name}</b><em>{item.note}</em>
          </button>
        })}
      </details>)}

      <details className="agent-stream-lab-group" open>
        <summary>失败<span>2 × {failureCount + 1}</span></summary>
        <p className="agent-stream-lab-hint">失败码全部来自产品分族表；同一族文案相同，挑一个码就能看这一族的说法。</p>
        <select value={reason} onChange={event => setReason(event.target.value)} aria-label="失败码">
          {FAILURE_CODES.map(family => <optgroup key={family.label} label={family.label}>
            {family.codes.map(code => <option key={code} value={code}>{code}</option>)}
          </optgroup>)}
          <option value={UNCLASSIFIED}>{UNCLASSIFIED}（未归类，走兜底）</option>
        </select>
        <button type="button" data-failure="body" onClick={() => play(failureScript(reason, true))}>
          <b>失败：已有正文</b><em>{reason}</em>
        </button>
        <button type="button" data-failure="empty" onClick={() => play(failureScript(reason, false))}>
          <b>失败：还没有正文</b><em>{reason}</em>
        </button>
      </details>

      <fieldset>
        <legend>播放</legend>
        <Button onClick={replayPicked} disabled={playing || held || !picked}>{playing ? '播放中…' : '重放这条'}</Button>
        <button type="button" onClick={() => { engine.stop(); setPlaying(false) }}>停止</button>
        {[0.5, 1, 4].map(value => <button key={value} type="button" data-on={speed === value || undefined} onClick={() => setSpeed(value)}>{value}×</button>)}
      </fieldset>
      <p className="agent-stream-lab-hint">上次动作：{action || '还没有点过页面里的东西'}</p>
    </aside>

    <aside className="agent-stream-lab-tools" aria-label="工具调用目录">
      <header>
        <h2>工具调用</h2>
        <p>{tools.tools} 个工具 · {tools.cases} 条调用</p>
        <input value={toolFilter} onChange={event => setToolFilter(event.target.value)}
          placeholder="筛选工具名或中文名" aria-label="筛选工具" spellCheck={false} />
      </header>
      {TOOL_GROUPS.map(group => {
        const cases = needle
          ? group.cases.filter(item => (group.label + ' ' + item.name + ' ' + item.note).toLowerCase().includes(needle))
          : group.cases
        if (!cases.length) return null
        return <details key={group.label} className="agent-stream-lab-group"
          ref={node => { if (!node) return
            if (!node.dataset.ready) { node.dataset.ready = '1'; node.open = !['调用状态', '结果分支'].includes(group.label) }
            if (needle) node.open = true }}>
          <summary>{group.label}<span>{cases.length}</span></summary>
          <p className="agent-stream-lab-hint">{group.hint}</p>
          {cases.map(item => {
            const key = '工具·' + group.label + '/' + item.name
            return <button key={key} type="button" data-case={key} data-on={picked === key || undefined}
              onClick={() => select(key, item)}>
              <b>{item.name}</b><em>{item.note}</em>
            </button>
          })}
        </details>
      })}
    </aside>

    <main className="agent-layout product-conversation product-agent agent-stream-lab-main" data-composer-host>
      {empty && !setup.failLoad ? <div className="product-agent-body"><AgentEmptyState title="今天想探讨什么？" description="从左边状态目录或工具列挑一条开始。" /></div>
        : <ChatViewport scrollerRef={scroller} onScroll={onScroll} onJump={onJump} readingHistory={!atBottom}
            phase={active ? 'streaming' : undefined} busy={active} padSuggestions={false} queued={false}>
          <SessionConversation controller={controller} readOnly={readOnly} progressiveHistory={scenario !== 'teacher'}
            onOpenWorkspace={openWorkspace} onOpenCitation={openCitation} renderReplyTools={renderReplyTools} />
        </ChatViewport>}
      <ProductComposerDock atBottom={atBottom} onBackToBottom={backToBottom} queue={queue}>
        {readOnly && <p role="status" className="agent-stream-lab-readonly">当前会话只读。</p>}
        {shownQuestion
          ? <SessionQuestionBox key={shownQuestion.questionId + ':' + shownQuestion.version} question={shownQuestion}
              controller={controller} readOnly={readOnly} closing={shownQuestion.state !== 'pending'} />
          : <PromptInput value={draft} onChange={setDraft} onSend={replayPicked} canSend={!!draft.trim() && !playing && !readOnly}
              submitting={playing} sending={playing} busy={active && !draft.trim()} onStop={() => { engine.stop(); setPlaying(false) }}
              attachments={[]} onAddFiles={() => {}} onRemoveAttachment={() => {}} attachmentTitle="附件" showAttachments={!readOnly}
              textareaProps={{ readOnly }}
              model={MODELS[0]} models={MODELS} onModelChange={() => {}} modelDisabled
              effort="标准" efforts={['标准']} onEffortChange={() => {}} showEffort={false} />}
      </ProductComposerDock>
    </main>
  </div>
}
