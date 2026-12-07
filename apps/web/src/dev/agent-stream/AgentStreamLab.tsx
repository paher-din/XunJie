import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AgentEmptyState, ChatViewport, PromptInput, type PromptModelOption } from '@xunjie/ui/chat'
import { Button } from '@xunjie/ui/foundation'
import { SessionConversation } from '../../product/SessionConversation'
import { SessionQuestionBox } from '../../product/SessionQuestion'
import { ProductComposerDock } from '../../product/ProductPromptInput'
import { useConversationScroll } from '../../product/conversation-scroll'
import type { AgentSessionController } from '../../product/useAgentSession'
import { SCENARIOS } from './scenarios'
import { StreamEngine, type ScenarioId } from './engine'
import '../../product/product.css'
import '../../product/product-agent.css'
import '../../product/conversation-empty-state.css'
import './agent-stream-lab.css'

const SESSION_ID = '00000000-4000-8000-8000-0000000000ff'
const MODELS: PromptModelOption[] = [{ id: 'dev-stream', name: '开发模拟信息流', note: '不发起模型请求', icon: 'model' }]

/** 脚本选择、历史长度与播放控制；对话区本身是正式的 SessionConversation 渲染路径。 */
export default function AgentStreamLab() {
  const [scenario, setScenario] = useState<ScenarioId>('student')
  const [scriptIndex, setScriptIndex] = useState(0)
  const [history, setHistory] = useState(0)
  const [historyScale, setHistoryScale] = useState<'short' | 'long'>('short')
  const [speed, setSpeed] = useState(1)
  const [draft, setDraft] = useState('')
  const [playing, setPlaying] = useState(false)
  const engine = useMemo(() => new StreamEngine({ sessionId: SESSION_ID, history, historyScale }), [history, historyScale])
  useEffect(() => () => engine.dispose(), [engine])
  useEffect(() => { engine.setSpeed(speed) }, [engine, speed])
  const conversation = useSyncExternalStore(engine.subscribe, engine.snapshot)
  const { scroller, atBottom, onScroll, onJump, backToBottom } = useConversationScroll(true)
  const active = conversation.turns.some(turn => turn.state === 'active')
  const scripts = SCENARIOS[scenario].scripts
  const script = scripts[Math.min(scriptIndex, scripts.length - 1)]
  const run = useRef(0)

  const play = useCallback((index = scriptIndex) => {
    const chosen = scripts[Math.min(index, scripts.length - 1)]
    const token = ++run.current
    setPlaying(true)
    engine.play(chosen.script, () => { if (run.current === token) setPlaying(false) })
  }, [engine, scripts, scriptIndex])

  // 换场景或换历史长度就换引擎；同一引擎里换剧本直接重放。
  useEffect(() => { setScriptIndex(0) }, [scenario])

  const client = useMemo(() => ({
    scope: 'dev-stream', subject: { namespace: 'dev', spaceKey: 'stream', identity: { kind: 'personal' as const, environmentId: SESSION_ID, spaceId: SESSION_ID, principalId: SESSION_ID } },
    conversation: async () => conversation,
  }), [conversation])

  // 真实 controller 的 busy 只在一次客户端调用在途时为真，提问等待用户时是 false。
  // 模拟信息流必须照这个语义走，否则提问卡的提交键会被整轮禁用、提交提示会一直挂着。
  const [responding, setResponding] = useState(false)
  const controller = useMemo(() => ({
    client, sessionId: SESSION_ID, conversation, busy: responding, error: '', active,
    refresh: async () => {}, replay: async () => {}, loadEarlier: async () => undefined, historyReader: undefined,
    control: async () => { engine.stop(); setPlaying(false) },
    respond: async (questionId: string, _version: number, answer: Record<string, string>) => {
      setResponding(true)
      try { engine.answerQuestion(questionId, answer) } finally { setResponding(false) }
    },
    inputControl: async () => {},
    send: async () => { throw new Error('开发模拟信息流不接受真实发送。') },
    outbox: { pending: () => [] },
  } as unknown as AgentSessionController), [client, conversation, active, engine, responding])

  const pendingQuestion = conversation.questions.find(question => question.state === 'pending')
  const queued = conversation.inputs.filter(input => input.state === 'deferred')
  const queue = queued.length ? { message: `已加入队列 ${queued.length} 条，本轮结束后按顺序发送：「${queued[0].text.slice(0, 24)}${queued[0].text.length > 24 ? '…' : ''}」` } : undefined
  const empty = !conversation.messages.length && !conversation.turns.length

  return <div className="agent-stream-lab">
    <aside className="agent-stream-lab-side" aria-label="模拟信息流控制">
      <h1>Agent 对话流 · 开发模拟</h1>
      <p>不调用真实模型；对话区走正式的 SessionConversation 渲染路径。</p>
      <fieldset>
        <legend>场景</legend>
        {(Object.keys(SCENARIOS) as ScenarioId[]).map(id => <button key={id} type="button" data-on={scenario === id || undefined}
          onClick={() => setScenario(id)}>{SCENARIOS[id].label}</button>)}
      </fieldset>
      <p className="agent-stream-lab-hint">{SCENARIOS[scenario].hint}</p>
      <fieldset>
        <legend>剧本</legend>
        {scripts.map((item, index) => <button key={item.name} type="button" data-on={index === scriptIndex || undefined}
          onClick={() => { setScriptIndex(index); play(index) }}>{item.name}</button>)}
      </fieldset>
      <fieldset>
        <legend>历史长度</legend>
        {[0, 12, 60].map(value => <button key={value} type="button" data-on={history === value || undefined}
          onClick={() => setHistory(value)}>{value ? `${value} 回合` : '空会话'}</button>)}
        <button type="button" data-on={historyScale === 'long' || undefined} onClick={() => setHistoryScale(historyScale === 'long' ? 'short' : 'long')}>
          {historyScale === 'long' ? '长正文' : '短正文'}
        </button>
      </fieldset>
      <fieldset>
        <legend>播放</legend>
        <Button onClick={() => play()} disabled={playing}>{playing ? '播放中…' : '播放当前剧本'}</Button>
        <button type="button" onClick={() => { engine.stop(); setPlaying(false) }}>停止</button>
        {[0.5, 1, 4].map(value => <button key={value} type="button" data-on={speed === value || undefined} onClick={() => setSpeed(value)}>{value}×</button>)}
      </fieldset>
      <p className="agent-stream-lab-hint">当前剧本：{script.name}</p>
    </aside>
    <main className="agent-layout product-conversation product-agent agent-stream-lab-main" data-composer-host>
      {empty ? <div className="product-agent-body"><AgentEmptyState title="今天想探讨什么？" description="从左侧挑一个剧本开始。" /></div>
        : <ChatViewport scrollerRef={scroller} onScroll={onScroll} onJump={onJump} readingHistory={!atBottom}
            phase={active ? 'streaming' : undefined} busy={active} padSuggestions={false} queued={false}>
          <SessionConversation controller={controller} progressiveHistory onOpenWorkspace={() => {}} />
        </ChatViewport>}
      {pendingQuestion ? <div className="agent-stream-lab-question"><SessionQuestionBox question={pendingQuestion} controller={controller} readOnly={false} /></div> : null}
      <ProductComposerDock atBottom={atBottom} onBackToBottom={backToBottom} queue={queue}>
        <PromptInput value={draft} onChange={setDraft} onSend={() => play()} canSend={!!draft.trim() && !playing}
          submitting={playing} sending={playing} busy={active && !draft.trim()} onStop={() => { engine.stop(); setPlaying(false) }}
          attachments={[]} onAddFiles={() => {}} onRemoveAttachment={() => {}} attachmentTitle="附件"
          model={MODELS[0]} models={MODELS} onModelChange={() => {}} modelDisabled
          effort="标准" efforts={['标准']} onEffortChange={() => {}} showEffort={false} />
      </ProductComposerDock>
    </main>
  </div>
}
