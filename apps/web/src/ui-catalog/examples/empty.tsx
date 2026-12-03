import type { ReactNode } from 'react'
import { EmptyArt, EmptyState, type EmptyStateScale } from '@xunjie/ui/empty'
import { Icon } from '@xunjie/ui/icons'
import type { CatalogEntry } from '../types'

const importPath = '@xunjie/ui/empty'
const source = 'packages/ui/src/empty/EmptyState.tsx'
const exampleSource = 'apps/web/src/ui-catalog/examples/empty.tsx'

function Stage({ children }: { children: ReactNode }) {
  return <div style={{ width: 'min(100%, 760px)', padding: 32, background: 'var(--paper)' }}>
    <div style={{ display: 'flex', minHeight: 380, flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>{children}</div>
  </div>
}

function Page({ scale, artWidth }: { scale?: EmptyStateScale; artWidth?: number }) {
  return <Stage><EmptyState scale={scale} art="tasks" artWidth={artWidth} title="还没有任务"
    description="任务写清要求并发布后，学生才能在课程页开始。"
    actions={<button className="primary" type="button">新建任务</button>} /></Stage>
}

function ArtGrid() {
  const keys = ['tasks', 'library', 'review', 'courses', 'connect', 'locked'] as const
  return <Stage><div style={{ display: 'grid', width: '100%', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 18 }}>
    {keys.map(key => <div key={key} style={{ display: 'grid', placeItems: 'center', gap: 8 }}>
      <EmptyArt name={key} /><code style={{ fontSize: 11, color: 'var(--faint)' }}>{key}</code>
    </div>)}
  </div></Stage>
}

function Cards() {
  return <Stage><div style={{ display: 'grid', width: '100%', gap: 16, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
    <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 20 }}><EmptyState scale="card" art="connect"
      title="还没有连接" description="连接学校后，这里会显示课程与提交。" /></div>
    <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 20 }}><EmptyState scale="card" icon={<Icon name="clock-circle" size={22} />}
      title="暂无学习时长" description="当前版本还没有接入学习时长统计，这里暂时没有数据。" /></div>
  </div></Stage>
}

function Rows() {
  return <Stage><div style={{ width: '100%', display: 'grid', gap: 12 }}>
    <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '4px 14px' }}><EmptyState scale="row" title="还没有提交记录" description="学校确认接收后才会记在这里，按时间从新到旧排。" /></div>
    <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '4px 14px' }}><EmptyState scale="row" tone="danger" icon={<Icon name="danger-triangle" size={14} />}
      title="附件没有读出来" actions={<button className="link" type="button">重试</button>} /></div>
    <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '4px 14px' }}><EmptyState scale="row" title="待处理已清空" description="这一轮已经批完；学生的新提交刷新页面后才会进来。" /></div>
  </div></Stage>
}

function Menus() {
  return <Stage><div style={{ width: 300, border: '1px solid var(--line)', borderRadius: 10, background: 'var(--raised)' }}>
    <EmptyState scale="menu" title="没有新通知" description="有新任务发布或任务更新时，会在这里提醒。" />
  </div></Stage>
}

export const emptyEntries: CatalogEntry[] = [
  {
    id: 'empty-art', name: 'EmptyArt', description: '六张等轴测空态线稿；纯装饰，宽度由调用方控制。',
    importPath, source: 'packages/ui/src/empty/EmptyArt.tsx', exampleSource, props: ['name', 'width', 'className'],
    dependencies: ['无数据依赖'], states: [{ id: 'all', name: '六张', component: ArtGrid }], searchTerms: ['线稿', '等轴测'],
  },
  {
    id: 'empty-state', name: 'EmptyState', description: '空态四档：整页、卡片、列表行、浮层菜单。',
    importPath, source, exampleSource, props: ['scale', 'art', 'artWidth', 'icon', 'tone', 'title', 'description', 'actions', 'headingLevel', 'role'],
    dependencies: ['无数据依赖'],
    states: [
      { id: 'page', name: '页面级', component: () => <Page /> },
      { id: 'page-narrow', name: '双栏 140px', component: () => <Page artWidth={140} /> },
      { id: 'card', name: '卡片级', component: Cards },
      { id: 'row', name: '列表行', component: Rows },
      { id: 'menu', name: '浮层菜单', component: Menus },
    ],
  },
]
