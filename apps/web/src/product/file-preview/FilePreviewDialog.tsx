import * as Dialog from '@radix-ui/react-dialog'
import { useRef } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { FilePreview } from './FilePreview'
import { downloadPreviewFile } from './native-open-client'
import type { PreviewFile, RelativePreviewAsset } from './file-kind'

export function FilePreviewDialog({ file, relativeAssets, returnFocus, open, onOpenChange }: {
  file: PreviewFile | null
  relativeAssets?: RelativePreviewAsset[]
  returnFocus?: HTMLElement | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const dialog = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  if (!file) return null
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay className="overlay pc-overlay" />
      <Dialog.Content ref={dialog} className="file-preview-dialog" aria-describedby={undefined}
        onOpenAutoFocus={() => {
          opener.current = returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
        }}
        onCloseAutoFocus={event => {
          if (opener.current?.isConnected) {
            event.preventDefault()
            opener.current.focus({ preventScroll: true })
          }
        }}
        onEscapeKeyDown={event => {
          const menuTrigger = dialog.current?.querySelector<HTMLButtonElement>('.file-open-more[aria-expanded="true"]')
          if (!menuTrigger) return
          event.preventDefault()
          menuTrigger.click()
          menuTrigger.focus({ preventScroll: true })
        }}>
        <header className="file-preview-dialog-head">
          <Dialog.Title>{file.name}</Dialog.Title>
          <div className="file-preview-dialog-actions">
            <Button type="button" variant="outline" onClick={() => downloadPreviewFile(file)}>
              <Icon name="download-minimalistic" size={15} />下载
            </Button>
            <Dialog.Close asChild>
              <button type="button" className="pc-x" aria-label="关闭文件预览">
                <Icon name="close" size={18} />
              </button>
            </Dialog.Close>
          </div>
        </header>
        <div className="file-preview-dialog-body">
          <FilePreview file={file} relativeAssets={relativeAssets} menuContainer={dialog} />
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
