import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { OpenSplitButton, type OpenApplication } from '@xunjie/ui/foundation'
import '@xunjie/ui/styles/tokens.css'
import './reader.css'

declare global {
  interface Window {
    xunjieReader: {
      applications(): Promise<OpenApplication[]>
      open(id?: string): Promise<void>
      setMenuOpen(open: boolean): void
    }
  }
}

function ReaderToolbar() {
  const [choices, setChoices] = useState<OpenApplication[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function open(id?: string) {
    setBusy(true)
    setError('')
    try { await window.xunjieReader.open(id) }
    catch { setError('无法打开，请检查电脑上的应用。') }
    finally { setBusy(false) }
  }
  function loadChoices() {
    setChoices(null)
    setFailed(false)
    void window.xunjieReader.applications().then(setChoices).catch(() => setFailed(true))
  }
  return <header className="reader-toolbar">
    <span className="reader-error" role="alert">{error}</span>
    <OpenSplitButton label="打开" busy={busy} onOpen={() => void open()} choices={choices} listFailed={failed}
      onChoicesRequested={loadChoices} onMenuOpenChange={open => window.xunjieReader.setMenuOpen(open)}
      onChoose={application => void open(application.id)} />
  </header>
}

createRoot(document.getElementById('root')!).render(<ReaderToolbar />)
