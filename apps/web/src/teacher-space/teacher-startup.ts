import { readTeacherCache, type TeacherContext } from './teacher-cache'
import { prefetchTeacherCatalog } from './teacher-catalog-request'

declare global {
  interface Window { __teacherContextPromise?: Promise<Response> }
}

let contextRequest: Promise<TeacherContext> | null = null

async function readContext(response: Response): Promise<TeacherContext> {
  if (!response.ok) throw new Error('教学空间暂时无法连接。')
  return await response.json() as TeacherContext
}

function fetchContext(): Promise<TeacherContext> {
  return fetch('/api/learning/context', { credentials: 'same-origin' }).then(readContext)
}

/** 尽早开始一次身份读取；TeacherSpace 与页面入口共用同一个 Promise。 */
export function startTeacherContext(): Promise<TeacherContext> {
  if (!contextRequest) {
    const prefetched = window.__teacherContextPromise
    window.__teacherContextPromise = undefined
    contextRequest = (prefetched
      ? prefetched.then(readContext).catch(() => fetchContext())
      : fetchContext()).then(context => {
      // 目录读取与 TeacherSpace 模块解析并行，避免身份返回后才串行发目录请求。
      // 已有可绘制缓存时由 TeacherSpace 的刷新读取自己发起，避免同一目录请求两份。
      if (!readTeacherCache()?.catalog) prefetchTeacherCatalog(context)
      return context
    }).catch(error => {
      contextRequest = null
      throw error
    })
    // TeacherSpace 挂载前失败时不能留下未处理的 Promise 拒绝；错误仍由调用方消费。
    void contextRequest.catch(() => {})
  }
  return contextRequest
}

/** Tests and explicit retries can drop the in-flight promise; the next call starts a fresh read. */
export function resetTeacherContext() {
  contextRequest = null
}
