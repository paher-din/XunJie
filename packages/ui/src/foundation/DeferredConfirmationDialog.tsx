import { lazy, Suspense, useState } from 'react'
import type { ConfirmationDialogProps } from './ConfirmationDialog'

const Dialog = lazy(() => import('./ConfirmationDialog').then(module => ({ default: module.ConfirmationDialog })))

export function DeferredConfirmationDialog(props: ConfirmationDialogProps) {
  const [hasOpened, setHasOpened] = useState(false)
  if (!hasOpened) {
    if (!props.open) return null
    // Keep the dialog mounted after this first open so Radix can restore focus on close.
    setHasOpened(true)
  }
  return <Suspense fallback={null}><Dialog {...props} /></Suspense>
}
