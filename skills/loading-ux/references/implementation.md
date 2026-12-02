# 实现蓝图

下面的代码按 XunJie 现有结构写，可直接改名复用。七块：延迟门控、读缓存、页面接入、骨架与样式、预热、局部动作与长任务、测试。

## 1. 延迟门控

<300ms 不出现、出现后 ≥500ms，用同一个 hook，不要在页面里各写定时器：

```ts
// 放通用 hooks（或 @xunjie/ui），不要散落在页面里。
export function useDelayedFlag(active: boolean, delay = 300, minVisible = 500) {
  const [visible, setVisible] = useState(false)
  const shownAt = useRef(0)

  // 出现：数据先到就清掉计时器，骨架永远不出现。
  useEffect(() => {
    if (!active) return
    const show = window.setTimeout(() => {
      shownAt.current = performance.now()
      setVisible(true)
    }, delay)
    return () => window.clearTimeout(show)
  }, [active, delay])

  // 收起：出现后已经过的时间也算进 minVisible，避免多留。
  useEffect(() => {
    if (active || !visible) return
    const rest = Math.max(0, minVisible - (performance.now() - shownAt.current))
    const hide = window.setTimeout(() => setVisible(false), rest)
    return () => window.clearTimeout(hide)
  }, [active, visible, minVisible])

  return visible
}
```

用法：

```tsx
const loading = items === null && !error
const showSkeleton = useDelayedFlag(loading)   // 缓存命中时 loading 为 false，连骨架都不出现
{showSkeleton && <ListSkeleton />}
```

判断“加载中”要用“还不知道且没出错”，不要把后台校准也算进去——校准期间旧内容留在原位，只叠轻刷新状态。

## 2. 读缓存模块

放在业务目录下（例如 `apps/web/src/<area>/<resource>-cache.ts`），复用 `LearningReadCache`。它已经处理了单飞、`maxAge`、容量淘汰；`drop` 用于写后失效。

```ts
import type { SessionSubject } from '../product/agent-sessions'
import { LearningReadCache } from '../product/learning-read-cache'

const cache = new LearningReadCache(24)
const LIST = 'list'
const detailPath = (id: string) => 'detail:' + id
type Envelope<T> = { value: T; updatedAt: number }

// 换学校、换账号不能串数据；资源 id（课程、项目、文档）一并进 key。
const scopeOf = (subject: SessionSubject, resourceId: string) => JSON.stringify([
  subject.namespace, subject.spaceKey,
  subject.identity.environmentId, subject.identity.spaceId, subject.identity.principalId,
  resourceId,
])

export const peekList = (subject: SessionSubject, resourceId: string) =>
  cache.peek<Item[]>(scopeOf(subject, resourceId), LIST)

export function readList(subject: SessionSubject, resourceId: string, client: Client, maxAgeMs = 20000) {
  return cache.read(scopeOf(subject, resourceId), LIST,
    () => client.request<Item[]>({ action: 'list' }).then(items => items.map(normalize)),
    { maxAgeMs })
}

export const peekDetail = (subject: SessionSubject, resourceId: string, id: string) =>
  cache.peek<Envelope<Snapshot>>(scopeOf(subject, resourceId), detailPath(id))

export function readDetail(subject: SessionSubject, resourceId: string, id: string, client: Client,
  maxAgeMs = 15000) {
  return cache.read<Envelope<Snapshot>>(scopeOf(subject, resourceId), detailPath(id), async () => {
    const value = await client.request<Raw>({ action: 'read', id }).then(normalizeSnapshot)
    return { value, updatedAt: Date.now() }
  }, { maxAgeMs })
}

// 保存 / 新建：回写，下一次打开直接是新内容。
export function storeDetail(subject: SessionSubject, resourceId: string, id: string, value: Snapshot) {
  cache.set(scopeOf(subject, resourceId), detailPath(id), { value, updatedAt: Date.now() })
}

export function storeInList(subject: SessionSubject, resourceId: string, item: Item) {
  const scope = scopeOf(subject, resourceId)
  const list = cache.peek<Item[]>(scope, LIST)
  if (!list) return
  cache.set(scope, LIST, [item, ...list.filter(entry => entry.id !== item.id)])
}

export function storeList(subject: SessionSubject, resourceId: string, items: Item[]) {
  cache.set(scopeOf(subject, resourceId), LIST, items)
}

// 发布 / 删除：作废，别让下一次打开画出旧稿。
export function forget(subject: SessionSubject, resourceId: string, id: string) {
  const scope = scopeOf(subject, resourceId)
  cache.drop(scope, detailPath(id))
  const list = cache.peek<Item[]>(scope, LIST)
  if (list) cache.set(scope, LIST, list.filter(entry => entry.id !== id))
}

// 预热：页面挂载、页签 hover / focus 调用；失败由调用方静默。
export function warmList(subject: SessionSubject, resourceId: string) {
  return readList(subject, resourceId, new Client(subject, resourceId))
}
```

要点：

- `maxAge` 命中时不发请求，所以“预热完 1 秒后打开”是零请求、零骨架。
- 校准失败时 `read` 会抛出；**不要**因此清空已有 state，先在 `catch` 里 `peek` 判断有没有内容。
- 列表长度不大时缓存容量 24 够用；详情按 id 分 path，翻几十份也不会互相挤掉。

## 3. 页面接入

### 首帧 state 从 `peek` 取

```tsx
const [items, setItems] = useState<Item[] | null>(() => peekList(subject, resourceId) ?? null)
const [opened, setOpened] = useState<{ id: string; data: Snapshot } | null>(null)
```

`items === null` 就是“还不知道”；一旦有数组（哪怕是空数组），就走空态判断。骨架不要直接绑在 `items === null` 上，过一层 `useDelayedFlag`：快请求完全不闪，慢请求出现后至少留 500ms。

### 列表 effect：先画缓存，再静默校准

```tsx
useEffect(() => {
  const generation = ++listGeneration.current
  let live = true
  setError('')
  void readList(subject, resourceId, client).then(next => {
    if (live && generation === listGeneration.current) setItems(next)
  }).catch(reason => {
    // 有内容就保留；只有完全没内容时才让错误态接管。
    if (live && generation === listGeneration.current && peekList(subject, resourceId) === undefined) {
      setError(designError(reason))
    }
  })
  return () => { live = false }
}, [client, subject, resourceId, attempt])
```

### 详情 effect：缓存直接上屏，后台校准

```tsx
useEffect(() => {
  if (!openId) { setOpened(null); setBusy(false); return }
  let live = true
  const cached = peekDetail(subject, resourceId, openId)
  setError(''); setBusy(!cached)
  void readDetail(subject, resourceId, openId, client).then(result => {
    if (live) { setOpened({ id: openId, data: result.value }); setBusy(false) }
  }).catch(reason => {
    if (live) { setBusy(false); if (!cached) setError(designError(reason)) }
  })
  return () => { live = false }
}, [client, subject, resourceId, openId, attempt])
```

### 渲染期用 `peek` 兜底，避免旧对象闪一帧

```tsx
const detail = openId ? (opened?.id === openId ? opened.data : peekDetail(subject, resourceId, openId)?.value) : undefined
if (openId && detail) return <Detail key={openId} initial={detail} ... />
if (openId) return error ? <ErrorState /> : <DetailSkeleton onBack={() => onOpen(null)} />
```

只把 `opened` 和 `openId` 绑在一起还不够：点击的同一帧里 `opened` 还是旧对象。渲染期再 `peek` 一次，缓存命中时**点击的这一帧就是内容**，没有骨架、也没有上一个对象。

### 写后一致

```tsx
onSaved={item => {
  storeDetail(subject, resourceId, openId, { ...detail, item })
  storeInList(subject, resourceId, item)
  // 再拉一次完整列表时用 generation 丢弃过期响应，成功后 storeList 覆盖缓存。
}}
onPublished={() => {
  forget(subject, resourceId, openId)
  onOpen(null)
}}
```

## 4. 骨架组件与样式

骨架必须是“正式内容的结构、去掉文字”，所以直接复用布局类（下面以教师端 `t-` 前缀为例，换区域就换前缀）。

```tsx
function ListSkeletonCard() {
  return <div className="t-project-row t-project-row--skeleton" aria-hidden="true">
    <div className="t-project-head">
      <div className="t-project-body">
        <span className="t-skeleton-line" style={{ width: '46%', height: 15 }} />
        <span className="t-skeleton-line" style={{ width: '88%', height: 12 }} />
        <span className="t-skeleton-line" style={{ width: '64%', height: 12 }} />
      </div>
      <span className="t-skeleton-chip" />
    </div>
    <div className="t-project-foot"><span className="t-skeleton-line" style={{ width: 128, height: 12 }} /></div>
  </div>
}

function DetailSkeleton({ onBack }: { onBack: () => void }) {
  return <div className="t-designer t-designer--skeleton">
    <span className="t-sr-only" role="status" aria-label="正在读取任务" />
    <header className="t-designer-head">
      <div className="t-designer-heading">
        {/* 加载中也要能退出 */}
        <button type="button" className="t-back-link" onClick={onBack}><Icon name="alt-arrow-left" size={15} />任务列表</button>
        <div className="t-designer-title" aria-hidden="true">
          <span className="t-skeleton-line" style={{ width: 176, height: 20 }} />
          <span className="t-skeleton-chip" />
        </div>
      </div>
      <div className="t-designer-actions" aria-hidden="true">
        <span className="t-skeleton-button" style={{ width: 96 }} />
        <span className="t-skeleton-button" style={{ width: 76 }} />
      </div>
    </header>
    <div className="t-designer-body" aria-hidden="true">{/* 同构的 section / field / rail */}</div>
  </div>
}
```

样式（放进对应区域的 CSS，不要新开全局文件）：

```css
/* 首帧骨架：只画结构，不做动画。 */
.t-skeleton-line {
  display: block;
  flex: none;
  border-radius: 5px;
  background: linear-gradient(90deg, var(--line-strong), var(--sunken) 82%);
}
.t-skeleton-chip {
  flex: none; width: 44px; height: 22px; border-radius: 6px;
  background: var(--chip-bg); box-shadow: inset 0 0 0 1px var(--line);
}
.t-skeleton-input, .t-skeleton-area {
  display: block; border: 1px solid var(--line); border-radius: 8px; background: var(--raised);
}
.t-skeleton-input { height: 38px; }
.t-skeleton-area { height: 132px; }
.t-project-row--skeleton { pointer-events: none; cursor: default; }
```

- 颜色只用 `DESIGN.md` 的 token（`--line-strong`、`--sunken`、`--chip-bg`、`--raised`），深色主题自动适配。
- 骨架卡 `pointer-events: none`，避免用户点到不存在的任务。
- 列表骨架**只补未知部分**：`visible` 照常渲染，再补 `Math.max(1, 2 - visible.length)` 张占位。

### 光带（可选，默认不开）

本项目骨架默认静态。逐字参考来源文章，骨架可以共用一条光带整列扫过；但 `DESIGN.md` 对 >900ms 循环有白名单约束，加之前先登记，并保证只扫一条、整列同步：

```css
/* 一条带子挂在列表容器上，不是每张卡各一条。 */
.t-project-list.is-loading { position: relative; overflow: hidden; }
.t-project-list.is-loading::after {
  position: absolute; inset: 0; content: "";
  background: linear-gradient(100deg, transparent 40%, rgb(255 255 255 / 75%) 50%, transparent 60%);
  transform: translateX(-100%);
  animation: t-skeleton-band 1.2s var(--ease-s) infinite;
  pointer-events: none;
}
@keyframes t-skeleton-band { to { transform: translateX(100%); } }
@media (prefers-reduced-motion: reduce) {
  .t-project-list.is-loading::after { animation: none; opacity: 0; }
}
```

### 内容落位（可选）

真实内容替换骨架时逐行淡入，减少“突然出现”的整块切换；行多时不要拖慢首屏：

```css
.t-project-row.is-entering {
  animation: t-row-in 200ms var(--ease-s) both;
  animation-delay: calc(var(--i, 0) * 40ms);
}
@keyframes t-row-in { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .t-project-row.is-entering { animation: none; } }
```

## 5. 预热接线

```tsx
// 页面/课程挂载：预热主列表
useEffect(() => {
  if (!subject) return
  const warm = () => { void warmList(subject, resourceId).catch(() => {}) }
  if (typeof window.requestIdleCallback !== 'function') {
    const timer = window.setTimeout(warm, 600)
    return () => window.clearTimeout(timer)
  }
  const handle = window.requestIdleCallback(warm, { timeout: 2500 })
  return () => window.cancelIdleCallback(handle)
}, [subject, resourceId])

// 页签 / 列表项：hover 与 focus 都触发，键盘用户同样受益
const warmDetail = (id: string) => { void readDetail(subject, resourceId, id, client).catch(() => {}) }
<article onPointerEnter={() => warmDetail(id)} onFocus={() => warmDetail(id)}>
```

重复触发不会重复发请求：`read` 对同一 path 的在途请求做合并，`maxAge` 内直接返回缓存。

## 6. 局部动作、长任务与乐观更新

这三类不要套“内容区骨架”，反馈跟着动作走。详细尺度见 [等待状态参考](waiting-states.md)。

### 按钮内 spinner

```tsx
<button type="button" disabled={busy} aria-busy={busy} onClick={run}>
  <span className="btn-icon" aria-hidden="true">
    {busy ? <Spinner size={14} /> : <Icon name="refresh" size={14} />}
  </span>
  {busy ? '同步中' : '同步'}
</button>
```

- 标签和宽度不变；图标本身表示动作就直接转图标。
- 运行中只挡重复点击，不灰整页；结束用 3s toast 报结果。
- 不要同时铺骨架或顶部进度条。

### 长任务进度

- 能计量：`已导入 568 / 1,240 行 · 约 2 秒`，1 秒数据后估算剩余时间；之前显示「估算中…」。
- 跨页面任务用右上通知卡（或项目现有 toast 体系里最接近的持久卡），带取消；只关系单条记录的就地显示。
- 完成后原地变结果，不要弹一个需要再点一次才能看到结果的中间态。

### 乐观更新

```tsx
const [done, setDone] = useState(task.done)
const toggle = async () => {
  const next = !done
  setDone(next)                       // 先显示
  setSaving(true)
  try { await client.mutate({ action: 'complete', id: task.id, done: next }) }
  catch { setDone(!next); setSaveError('未能保存') }   // 回滚所有出现的地方
  finally { setSaving(false) }
}
```

- 「保存中 / 已保存」固定在条目某个位置，12px 灰字，不在改动本身盖 spinner。
- 失败回滚状态、计数、排序等每一处；原位给原因与重试；保留输入。
- 删除、支付、群发不做乐观更新。

### AI 分段回答

- 先渲染步骤列表，每步完成打勾；再挂流式正文，末尾光标。
- 正文容器给最小高度并只向下增长，避免边写边推页面。
- 结束展示复制/重试；长回答才提供停止。

## 7. 测试

```tsx
// @vitest-environment jsdom
const subject = { identity: { environmentId: 'env', spaceId: 'school', principalId: 'teacher' },
  spaceKey: 'key', namespace: 'ns' } as SessionSubject

// 模块级缓存会跨用例残留：每个用例一个唯一 resourceId。
let seq = 0
const nextResourceId = () => `resource-${++seq}`
```

至少覆盖两条：

1. **首帧只有结构**：fetch 挂起，断言骨架存在、`textContent` 不含加载文案、`[role=status]` 有 `aria-label`；放行后骨架消失、空态出现。
2. **二次打开零请求**：打开 → 返回 → 再打开，断言骨架类不存在、`read` 命令只发过一次。
