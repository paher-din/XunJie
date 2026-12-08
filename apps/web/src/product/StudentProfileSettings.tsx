import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import * as Dialog from '@radix-ui/react-dialog'
import type { StudentProfilesView } from '@xunjie/contracts/learning-data'
import type { SpaceIdentity } from '@xunjie/contracts/spaces'
import { Markdown } from '@xunjie/ui/chat'
import { Button } from '@xunjie/ui/foundation'
import { Icon, IconText, type IconName } from '@xunjie/ui/icons'
import { SettingsStatus } from '@xunjie/ui/settings'
import { SkeletonSwap } from '../components/SkeletonGate'
import { readStudentProfiles } from './student-profiles-client'
import { StudentProfileModelSettings } from './StudentProfileModelSettings'
import { studentProfileDisplay, type StudentProfileChapter } from './student-profile-display'
import './student-profile-settings.css'

export function StudentProfileSettings({ personal, school, namespace, onOpenModels }: {
  personal: SpaceIdentity
  school?: { identity: SpaceIdentity; key: string }
  namespace: string
  onOpenModels(): void
}) {
  const [profiles, setProfiles] = useState<StudentProfilesView>()
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(Boolean(school))
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!school) return
    const controller = new AbortController()
    void readStudentProfiles({ ...school, namespace }, controller.signal)
      .then(view => {
        if (controller.signal.aborted) return
        setProfiles(view)
      }).catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [school, namespace, attempt])

  const refresh = () => {
    if (loading) return
    setLoading(true)
    setFailed(false)
    setAttempt(value => value + 1)
  }
  const platform = profiles?.platform
  const courses = profiles?.courses ?? []
  const showReport = !failed || Boolean(profiles)
  const initialLoading = loading && !profiles

  return <div className="student-profile-settings">
    <StudentProfileModelSettings identity={personal} namespace={namespace} onOpenModels={onOpenModels}
      refreshAction={school && <Button type="button" variant="outline" busy={loading && Boolean(profiles)} aria-disabled={loading || undefined} onClick={refresh}>
        <IconText name="refresh" size={15}>刷新画像</IconText>
      </Button>} />
    <div className="student-profile-report" aria-busy={loading || undefined}>
      <ProfileSection title="平台画像" description="在学习任务中展现的能力" icon="user-id">
        <div className="student-profile-section-body">
          {failed && <SettingsStatus tone="error" title={profiles ? '刷新失败，仍显示上次读取的画像' : '暂时无法读取学生画像'}
            description="可点击「刷新画像」重试。" />}
          {showReport && <SkeletonSwap loading={initialLoading} label="正在读取平台画像" skeleton={<ProfileSkeleton />}>
            {platform ? <ProfileContent markdown={platform.markdown} label="平台画像" /> : <p className="student-profile-empty">{school
              ? '整体学习观察将在画像分析完成后显示。' : '连接学校账号后，这里会显示基于课程提交形成的平台画像。'}</p>}
          </SkeletonSwap>}
        </div>
      </ProfileSection>
      {showReport && <ProfileSection title="课程画像" description="在具体课程中展现的学科理解和实践表现" icon="book-2">
        <SkeletonSwap loading={initialLoading} label="正在读取课程画像"
          skeleton={<div className="student-profile-section-body"><ProfileSkeleton /></div>}>
          {courses.length > 0 ? <CourseProfiles courses={courses} /> : <div className="student-profile-section-body">
            <p className="student-profile-empty">{school
              ? '配置分析模型并提交课程任务后，分析完成的课程会显示在这里。' : '连接学校账号后，可查看该账号下已生成的课程画像。'}</p>
          </div>}
        </SkeletonSwap>
      </ProfileSection>}
    </div>
  </div>
}

function ProfileSection({ title, description, icon, children }: {
  title: string; description: string; icon: IconName; children: ReactNode
}) {
  const id = useId()
  return <section className="student-profile-section" aria-labelledby={id}>
    <header className="student-profile-section-heading">
      <span className="student-profile-icon" aria-hidden="true"><Icon name={icon} size={20} /></span>
      <div className="student-profile-section-title">
        <h2 id={id}>{title}</h2>
        <p>{description}</p>
      </div>
    </header>
    {children}
  </section>
}

function CourseProfiles({ courses }: { courses: StudentProfilesView['courses'] }) {
  const [courseId, setCourseId] = useState<string>()
  const course = courses.find(item => item.courseId === courseId)
  const selectedId = course?.courseId
  const frame = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const reading = useRef<HTMLDivElement>(null)
  const openedFrom = useRef<HTMLButtonElement>(null)
  const previousTitle = useRef<DOMRect | undefined>(undefined)
  const previousHeight = useRef<number | undefined>(undefined)

  useLayoutEffect(() => {
    const card = openedFrom.current
    const origin = previousTitle.current
    const fromHeight = previousHeight.current
    previousTitle.current = undefined
    previousHeight.current = undefined
    if (selectedId) {
      title.current?.focus()
    } else if (card) {
      (card.isConnected ? card : list.current)?.focus()
      openedFrom.current = null
      setCourseId(undefined)
    }

    const destination = selectedId ? title.current : card?.firstElementChild
    const content = selectedId ? reading.current : list.current
    const bounds = frame.current
    if (!origin || !destination?.isConnected || !destination.animate || !content || !bounds
      || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return

    const { left, top } = destination.getBoundingClientRect()
    const style = getComputedStyle(bounds)
    const motion = { duration: Number.parseFloat(style.getPropertyValue('--student-profile-expand-duration')),
      easing: style.getPropertyValue('--ease-s').trim() }
    const toHeight = bounds.getBoundingClientRect().height
    const frameMotion = fromHeight === undefined || fromHeight === toHeight ? undefined
      : bounds.animate([{ height: `${fromHeight}px` }, { height: `${toHeight}px` }], motion)
    const titleMotion = destination.animate([
      { transform: `translate(${origin.left - left}px, ${origin.top - top}px)` },
      { transform: 'none' },
    ], motion)
    const contentMotion = content.animate([
      { opacity: selectedId ? 0 : 0.45, transform: selectedId ? 'translateY(8px)' : 'none' },
      { opacity: 1, transform: 'none' },
    ], motion)
    return () => { frameMotion?.cancel(); titleMotion.cancel(); contentMotion.cancel() }
  }, [selectedId])

  return <div ref={frame} className="student-profile-course-frame">
    <ul ref={list} tabIndex={-1} className="student-profile-section-body student-profile-course-cards" aria-label="有画像的课程" hidden={!!course}>
      {courses.map(item => <li key={item.courseId}>
        <button type="button" className="student-profile-course-card" onClick={event => {
          previousHeight.current = frame.current?.getBoundingClientRect().height
          openedFrom.current = event.currentTarget
          previousTitle.current = event.currentTarget.firstElementChild?.getBoundingClientRect()
          setCourseId(item.courseId)
        }}>
          <span>{item.courseName}</span><Icon name="alt-arrow-right" size={16} />
        </button>
      </li>)}
    </ul>
    {course && <div className="student-profile-section-body">
      <div className="student-profile-course-heading">
        <h3 ref={title} tabIndex={-1} className="student-profile-course-name">{course.courseName}</h3>
        <Button type="button" variant="outline" onClick={() => {
          previousHeight.current = frame.current?.getBoundingClientRect().height
          previousTitle.current = title.current?.getBoundingClientRect()
          setCourseId(undefined)
        }}>
          <IconText name="arrow-left" size={15}>返回课程列表</IconText>
        </Button>
      </div>
      <div ref={reading}><ProfileContent key={course.courseId} markdown={course.markdown} label="课程画像" /></div>
    </div>}
  </div>
}

function ProfileContent({ markdown, label }: { markdown: string; label: string }) {
  const { overview, chapters } = useMemo(() => studentProfileDisplay(markdown), [markdown])
  return <>
    <div className="student-profile-prose"><Markdown text={overview} /></div>
    {chapters.length > 0 && <Collapsible.Root className="student-profile-chapter-details">
      <div className="student-profile-chapter-rail">
        <Collapsible.Trigger type="button" className="student-profile-chapter-toggle" aria-label={`${label}分点`}>
          <Icon name="alt-arrow-down" size={16} />
        </Collapsible.Trigger>
      </div>
      <Collapsible.Panel className="student-profile-chapter-panel">
        <ul className="student-profile-chapters" aria-label={`${label}详情`}>
          {chapters.map((chapter, index) => <li key={`${chapter.title}:${index}`}><ChapterReader chapter={chapter} /></li>)}
        </ul>
      </Collapsible.Panel>
    </Collapsible.Root>}
  </>
}

function ChapterReader({ chapter }: { chapter: StudentProfileChapter }) {
  return <Dialog.Root>
    <Dialog.Trigger className="student-profile-chapter">
      {chapter.title}<Icon name="alt-arrow-right" size={16} />
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="overlay pc-overlay" />
      <Dialog.Content className="st-dialog student-profile-chapter-dialog" aria-describedby={undefined}>
        <div className="st-dialog-head">
          <Dialog.Title className="st-dialog-title">{chapter.title}</Dialog.Title>
          <Dialog.Close asChild><button type="button" className="pc-x" aria-label="关闭画像详情"><Icon name="close" size={18} /></button></Dialog.Close>
        </div>
        <div className="st-dialog-body student-profile-prose" tabIndex={0} aria-label="画像详情正文" role="region">
          <Markdown text={chapter.markdown} />
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function ProfileSkeleton() {
  return <div className="student-profile-skeleton" aria-hidden="true"><span /><span /></div>
}
