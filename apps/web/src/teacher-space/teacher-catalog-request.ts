/**
 * 课程目录的原始请求：身份一到就发，先于 TeacherSpace 模块解析。
 * 只负责网络层；目录解析和界面状态仍留在 data.ts，避免入口包为了预取提前带上整份教学数据。
 */
const pendingCatalogResponses = new Map<string, Promise<Response>>()

const catalogKey = (namespace: string, connectionKey: string) => namespace + ':' + connectionKey

export function fetchTeacherCatalog(namespace: string, connectionKey: string): Promise<Response> {
  return fetch('/api/learning/manage/course-catalog', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-xj-space': connectionKey, 'x-xj-namespace': namespace },
    body: JSON.stringify({ scope: 'teacher-agent' }),
  })
}

/** 用已经读到的身份提前请求目录；结果由 data.loadTeacherCatalog 取走并解析。 */
export function prefetchTeacherCatalog(context: { clientNamespace?: string; account?: { key?: string } | null }) {
  const namespace = context.clientNamespace
  const connectionKey = context.account?.key
  if (!namespace || !connectionKey) return
  const key = catalogKey(namespace, connectionKey)
  if (pendingCatalogResponses.has(key)) return
  const request = fetchTeacherCatalog(namespace, connectionKey)
  pendingCatalogResponses.set(key, request)
  // 没有消费方或请求失败时释放占位，避免下一次读取被一个已失败的 Promise 卡住。
  void request.catch(() => {
    if (pendingCatalogResponses.get(key) === request) pendingCatalogResponses.delete(key)
  })
}

/** 取走预取请求；同一份请求只交给第一个目录消费者。 */
export function takeTeacherCatalogRequest(namespace: string, connectionKey: string): Promise<Response> | undefined {
  const key = catalogKey(namespace, connectionKey)
  const request = pendingCatalogResponses.get(key)
  if (request) pendingCatalogResponses.delete(key)
  return request
}
