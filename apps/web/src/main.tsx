import { lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from '@xunjie/ui/feedback'
import { PREP_BUILD } from './workspace/mode'
import { LearningEntrySkeleton, readTeacherEntryRoute, TeacherEntrySkeleton } from './teacher-space/TeacherEntrySkeleton'
import { startTeacherContext } from './teacher-space/teacher-startup'
import './styles/app.css'

const TeacherSpace = lazy(() => import('./teacher-space/TeacherSpace').then(({ TeacherSpace }) => ({ default: TeacherSpace })))
// Keep the teacher entry from downloading the student surface; both branches paint a shaped shell first.
const LearningApp = lazy(() => import('./product/LearningApp').then(({ LearningApp }) => ({ default: LearningApp })))
const LegacyApp = lazy(() => import('./LegacyApp'))
const FirstRunPreview = lazy(() => import('./first-run/FirstRunPreview').then(({ FirstRunPreview }) => ({ default: FirstRunPreview })))
// Legacy execution and teacher consumers retain their own business entry until their WP replaces it.
// Preparation is an explicit UI reference; it is never the production fallback.
const legacy = PREP_BUILD || /^#\/(teacher|task|settings|icons|brand|dev)(?:\/|$)/.test(location.hash)
const teacher = new URLSearchParams(location.search).get('teacher') !== null
const previewFirstRun = import.meta.env.DEV && new URLSearchParams(location.search).get('welcome') === 'preview'
if (teacher) void startTeacherContext()
const acceptance = import.meta.env.DEV && new URLSearchParams(location.search).get('acceptance') === '1'
async function mount() {
  if (acceptance) {
    const { installAcceptanceMode } = await import('./product/acceptance-mode')
    installAcceptanceMode()
  }
  createRoot(document.getElementById('root')!).render(previewFirstRun
    ? <Suspense fallback={null}><FirstRunPreview /></Suspense>
    : legacy
      ? <Suspense fallback={<p>正在打开…</p>}><LegacyApp /></Suspense>
      : teacher ? <><Suspense fallback={<TeacherEntrySkeleton route={readTeacherEntryRoute()} content={null} />}><TeacherSpace /></Suspense><Toaster /></>
        : <Suspense fallback={<LearningEntrySkeleton content={null} />}><LearningApp /></Suspense>)
}
void mount()
