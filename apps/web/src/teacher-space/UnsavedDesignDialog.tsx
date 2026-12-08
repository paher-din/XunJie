import { useCallback, useRef } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Button, DestructiveButton, anchorDialogToTrigger } from '@xunjie/ui/foundation'

/** 未保存离开的二选一：保存后再走，或明确放弃这次修改。 */
export function UnsavedDesignDialog({ open, title, busy, error, onSave, onDiscard, onClose }: {
  open: boolean; title: string; busy: boolean; error: string
  onSave: () => void; onDiscard: () => void; onClose: () => void
}) {
  const saveButton = useRef<HTMLButtonElement>(null)
  const attachDialog = useCallback((node: HTMLDivElement | null) => {
    if (node && open) anchorDialogToTrigger(node)
  }, [open])
  return <Dialog.Root open={open} onOpenChange={next => { if (!next && !busy) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="xj-confirm-overlay" />
      <Dialog.Content ref={attachDialog} className="xj-confirm-dialog" aria-busy={busy || undefined}
        onOpenAutoFocus={event => { event.preventDefault(); saveButton.current?.focus() }}
        onEscapeKeyDown={event => { if (busy) event.preventDefault() }}
        onPointerDownOutside={event => { if (busy) event.preventDefault() }}>
        <Dialog.Title className="xj-confirm-title">保存这次修改？</Dialog.Title>
        <Dialog.Description className="xj-confirm-description">
          「{title}」还有未保存的修改。直接退出会放弃它们，下次打开仍是上次保存的版本。
        </Dialog.Description>
        {error && <p className="xj-confirm-error" role="alert">{error}</p>}
        <div className="xj-confirm-actions">
          <Dialog.Close asChild><Button type="button" variant="outline" disabled={busy}>继续编辑</Button></Dialog.Close>
          <DestructiveButton label="直接退出" disabled={busy} onClick={onDiscard} />
          <Button ref={saveButton} type="button" variant="primary" disabled={busy}
            aria-busy={busy || undefined} onClick={onSave}>{busy ? '正在保存…' : '保存后退出'}</Button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
