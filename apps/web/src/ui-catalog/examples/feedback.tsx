import { useEffect, useState } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { NotificationStack, Toaster, toast } from '@xunjie/ui/feedback'
import type { NotificationItem } from '@xunjie/ui/feedback'
import type { CatalogEntry } from '../types'

function Notifications() {
  useEffect(() => {
    const id = toast.success('设置已保存。')
    return () => { toast.dismiss(id) }
  }, [])
  return <><Toaster /><div className="demo-row">
    <Button type="button" onClick={() => toast.success('设置已保存。')}>成功通知</Button>
    <Button type="button" variant="outline" onClick={() => toast.error('无法连接学校，请检查学校链接后重试。')}>错误通知</Button>
    <Button type="button" variant="outline" onClick={() => toast.info('已加入当前问题草稿。')}>普通通知</Button>
    <Button type="button" variant="outline" onClick={() => toast.warning('当前输入尚未保存，请保留页面后重试。')}>提醒通知</Button>
  </div></>
}

const notices: NotificationItem[] = [
  { id: 'course-task', title: '「数据结构」发布了新任务', body: '图的遍历已开放，12 月 12 日截止。', time: '刚刚', tone: 'blue', icon: 'inbox' },
  { id: 'teacher-reply', title: '陈老师回复了你的提问', body: '先说明输入边界，再补一组反例。', time: '12:20', tone: 'violet', mark: '陈',
    actions: [{ label: '查看', onClick: () => {}, primary: true }, { label: '稍后', onClick: () => {} }] },
]

function NotificationStackDemo({ count = 1 }: { count?: number }) {
  const [items, setItems] = useState(notices.slice(0, count))
  const [log, setLog] = useState('')
  return <div>
    <p className="detail">通知停在视口右上角等待阅读；两条以上默认收成一叠，悬停或聚焦展开列表。关闭、全部清除与打开收件箱都是正式交互。</p>
    <NotificationStack items={items} onOpenCentre={() => setLog('已触发：打开收件箱')}
      onDismiss={id => { setItems(list => list.filter(item => item.id !== id)); setLog(`已关闭通知：${id}`) }}
      onClear={() => { setItems([]); setLog('已全部清除') }} />
    <output>{log || (items.length ? `等待阅读 ${items.length} 条` : '没有待读通知')}</output>
  </div>
}

function NotificationStackSingle() { return <NotificationStackDemo /> }
function NotificationStackStacked() { return <NotificationStackDemo count={2} /> }

export const feedbackEntries: CatalogEntry[] = [
  { id: 'toaster', name: 'Toaster', description: '学生端统一 Sonner 通知，支持关闭、堆叠和主题。',
    importPath: '@xunjie/ui/feedback', source: 'packages/ui/src/feedback/index.tsx', exampleSource: 'apps/web/src/ui-catalog/examples/feedback.tsx',
    props: ['在应用根挂载一次', 'toast.success / error / info / warning', 'useToastFeedback(message, kind)'],
    dependencies: ['Sonner', '循阶主题 token 与图标'], states: [{ id: 'notifications', name: '成功 / 错误 / 提醒 / 堆叠', component: Notifications }] },
  { id: 'notification-stack', name: 'NotificationStack', description: '系统与他人消息的待读通知：带类型标记、操作和收件箱入口，不抢走下方工作的焦点。',
    importPath: '@xunjie/ui/feedback', source: 'packages/ui/src/feedback/notifications.tsx', exampleSource: 'apps/web/src/ui-catalog/examples/feedback.tsx',
    props: ['items, onDismiss, onClear', 'onOpenCentre?, label?'], dependencies: ['挂在 body 上按视口定位于右上角', '显示时机、消息来源和收件箱跳转由宿主提供'],
    searchTerms: ['通知', '收件箱', '堆叠', '待读'], states: [
      { id: 'single', name: '单条待读', component: NotificationStackSingle },
      { id: 'stacked', name: '多条堆叠与操作', component: NotificationStackStacked },
    ] },
]
