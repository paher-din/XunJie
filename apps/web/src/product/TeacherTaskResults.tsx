import { useEffect, useId, useRef, useState } from 'react'
import { Markdown, MessageTaskCard } from '@xunjie/ui/chat'
import { Button } from '@xunjie/ui/foundation'
import { teacherTaskPageRequestSchema, teacherTaskPageSchema, teacherTaskQueryResultSchema,
  type TeacherTaskSummary } from '@xunjie/contracts/teacher-agent'
import type { z } from 'zod'
import { courseReleaseSchema } from '@xunjie/contracts/courses'
import { answerLevel } from '@xunjie/contracts/course-help'
import type { SessionSubject } from './agent-sessions'
import { learningSubjectRequest } from './learningTransport'
import { answerLevelText } from '../lib/answer-levels'

export type TeacherTaskPageRequest = z.infer<typeof teacherTaskPageRequestSchema>

export async function readTeacherTask({ identity, spaceKey, namespace }: SessionSubject, courseId: string,
  { taskId, releaseId }: Pick<TeacherTaskSummary, 'taskId' | 'releaseId'>, signal: AbortSignal) {
  const release = courseReleaseSchema.parse(await learningSubjectRequest(identity, spaceKey, namespace, 'teacher-task-design', {
    courseId, command: { action: 'release', taskId, releaseId },
  }, 30000, signal, true))
  if (release.taskId !== taskId || release.releaseId !== releaseId || release.courseId !== courseId)
    throw new Error('任务版本不匹配。')
  const help = release.helpPolicy
  const answerDepth = answerLevel(help)
  const text = [
    '### 学习目标', ...release.objectives.map(objective => '- ' + objective), '### 任务要求', release.requirements,
    '### 帮助规则', help.questions === 'allowed' ? '允许学生向 Agent 提问。' : '已关闭学生向 Agent 提问。',
    help.workspaceOps === 'disabled' && '已关闭 Agent 操作工作区。',
    answerDepth !== 'full' && `Agent 回答深度：${answerLevelText(answerDepth)}。`,
    help.predictionGate?.hideResultsBeforePrediction && '学生提交预测前隐藏运行结果。', help.note,
  ].filter(Boolean).join('\n\n')
  return { name: release.taskTitle, text }
}

export function readTeacherTaskPage({ identity, spaceKey, namespace }: SessionSubject, courseId: string,
  input: TeacherTaskPageRequest, signal: AbortSignal) {
  return learningSubjectRequest(identity, spaceKey, namespace, 'teacher-course-query', { ...input, courseId }, 30000, signal, true)
}

export function TeacherTaskResults({ result, readPage, readTask, onExpand }: {
  result: unknown
  readPage(input: TeacherTaskPageRequest, signal: AbortSignal): Promise<unknown>
  readTask(task: TeacherTaskSummary, signal: AbortSignal): Promise<{ text: string }>
  onExpand(): void
}) {
  const parsed = teacherTaskQueryResultSchema.safeParse(result)
  const data = parsed.data
  const [extra, setExtra] = useState<TeacherTaskSummary[]>([])
  const [pageOffset, setPageOffset] = useState<number | null>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const active = useRef<AbortController | null>(null)
  const activeDetail = useRef<AbortController | null>(null)
  const [detail, setDetail] = useState<{ key: string; state: 'loading' | 'failed' } | {
    key: string; state: 'ready'; text: string
  } | null>(null)
  const detailId = useId()
  useEffect(() => () => {
    active.current?.abort()
    activeDetail.current?.abort()
  }, [])
  if (!data) return null
  const tasks = [...new Map([...(data.tasks ?? data.candidates ?? []), ...extra]
    .map(task => [task.taskId + ':' + task.releaseId, task])).values()]
  const offset = pageOffset === undefined ? data.nextOffset : pageOffset
  const continuation = offset == null || !data.pagination ? undefined : teacherTaskPageRequestSchema.safeParse({
    offset, limit: data.pagination.limit, query: data.pagination.query,
  }).data

  async function more(input: TeacherTaskPageRequest) {
    if (active.current) return
    const request = new AbortController()
    active.current = request
    setBusy(true); setFailed(false)
    try {
      const page = teacherTaskPageSchema.parse(await readPage(input, request.signal))
      if (request.signal.aborted) return
      setExtra(previous => [...previous, ...page.tasks])
      setPageOffset(page.nextOffset !== null && page.nextOffset > input.offset ? page.nextOffset : null)
    } catch {
      if (!request.signal.aborted) setFailed(true)
    } finally {
      active.current = null
      if (!request.signal.aborted) setBusy(false)
    }
  }

  async function open(task: TeacherTaskSummary, key: string) {
    onExpand()
    activeDetail.current?.abort()
    const request = new AbortController()
    activeDetail.current = request
    setDetail({ key, state: 'loading' })
    try {
      const { text } = await readTask(task, request.signal)
      if (!request.signal.aborted) setDetail({ key, state: 'ready', text })
    } catch {
      if (!request.signal.aborted) setDetail({ key, state: 'failed' })
    }
  }
  return <section aria-label="课程任务查询结果">
    {data.status === 'empty' && <p>本课暂无已发布任务。</p>}
    {data.status === 'missing' && <p>未找到匹配的发布任务。</p>}
    {(data.status === 'ambiguous' || data.pagination?.mode === 'search' && tasks.length > 1) &&
      <p>找到多个匹配任务，请选择要查看的版本。</p>}
    {tasks.map(task => {
      const key = task.taskId + ':' + task.releaseId
      const openDetail = detail?.key === key ? detail : null
      return <MessageTaskCard key={key} title={task.title} expanded={!!openDetail} detailId={detailId}
        actionLabel={openDetail ? '收起详情' : '查看任务'} metadata={['发布时间 ' + new Date(task.publishedAt).toLocaleString('zh-CN')]}
        onOpen={() => {
          if (openDetail) { activeDetail.current?.abort(); setDetail(null) }
          else void open(task, key)
        }}>
        {openDetail && <section id={detailId} className="msg-task-detail" aria-label={task.title}>
          {openDetail.state === 'loading' && <p role="status">正在读取发布任务…</p>}
          {openDetail.state === 'failed' && <>
            <p role="alert">暂时无法读取该任务。</p>
            <Button variant="outline" onClick={() => void open(task, key)}>重试读取</Button>
          </>}
          {openDetail.state === 'ready' && <Markdown text={openDetail.text} />}
        </section>}
      </MessageTaskCard>
    })}
    {failed && <p role="alert">暂时无法加载更多任务。</p>}
    {continuation && <Button variant="outline" disabled={busy} onClick={() => void more(continuation)}>
      {busy ? '正在加载…' : failed ? '重试加载更多' : '加载更多'}
    </Button>}
  </section>
}
