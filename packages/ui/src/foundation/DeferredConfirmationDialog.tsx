import { lazy, Suspense, useState } from 'react'
import type { ConfirmationDialogProps } from './ConfirmationDialog'

const loadConfirmation = () => import('./ConfirmationDialog')
const Dialog = lazy(() => loadConfirmation().then(module => ({ default: module.ConfirmationDialog })))

export function prepareConfirmationDialog() {
  void loadConfirmation().catch(() => {})
}

/** Keep the original dialog mounted after first use so closing can restore focus. */
export function DeferredConfirmationDialog(props: ConfirmationDialogProps) {
  const [visited, setVisited] = useState(props.open)
  if (!visited && !props.open) return null
  if (!visited) setVisited(true)
  return <Suspense fallback={null}><Dialog {...props} /></Suspense>
}
