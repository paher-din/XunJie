import { createRoot } from 'react-dom/client'
import { Toaster } from '@xunjie/ui/feedback'
import { LearningApp, readLocalAccountEntry, readLocalHomeEntry } from '../product/LearningApp'
import '../styles/app.css'

const element = document.getElementById('root')!
const root = createRoot(element)
if (new URLSearchParams(location.search).has('diagnostics')) {
  void import('./DiagnosticsPage').then(({ default: DiagnosticsPage }) => root.render(<DiagnosticsPage />))
} else if (new URLSearchParams(location.search).has('teacher') && !new URLSearchParams(location.search).has('authorize')) {
  void import('../teacher-space/TeacherSpace').then(({ TeacherSpace }) => root.render(<><TeacherSpace /><Toaster /></>))
} else if (document.getElementById('local-home-preview')) {
  const preview = document.getElementById('local-home-preview')!
  // Commit the verified project list and its navigation together, without an intermediate empty dashboard.
  void readLocalHomeEntry(preview.dataset.subject).then(entry => {
    if (!entry.initialHome) { preview.remove(); element.hidden = false }
    root.render(<LearningApp {...entry} />)
  }, () => {
    preview.remove()
    element.hidden = false
    root.render(<LearningApp />)
  })
} else if (element.hasAttribute('data-local-account-preview')) {
  // Keep the host's readable account on screen until the verified interactive view can replace it in one commit.
  void readLocalAccountEntry().catch(() => undefined).then(initialContext => root.render(<LearningApp initialContext={initialContext} />))
} else root.render(<LearningApp />)
