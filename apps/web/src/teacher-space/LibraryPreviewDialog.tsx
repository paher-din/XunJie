import * as Dialog from '@radix-ui/react-dialog'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@xunjie/ui/foundation'
import { Icon } from '@xunjie/ui/icons'
import { useDelayedFlag } from '../lib/useDelayedFlag'
import { FilePreview } from '../product/file-preview/FilePreview'
import { downloadPreviewFile } from '../product/file-preview/native-open-client'
import { fileSizeLabel, previewKind, type FilePreviewKind, type PreviewFile, type RelativePreviewAsset } from '../product/file-preview/file-kind'
import { libraryGlyph } from './material-display'
import type { TeacherLibraryItem } from './teacher-library'

export type LibraryPreviewView = {
  key: string
  item: TeacherLibraryItem
  kind: TeacherLibraryItem['kind']
  title: string
  meta: string
  fileName: string
  file: PreviewFile | null
  assets: RelativePreviewAsset[]
  /** 链接资料的原始 URL，只在预览里展示，不在这里加载第三方页面。 */
  url: string
  status: 'loading' | 'ready' | 'error'
  error: string
  progress: { loaded: number; total: number } | null
  stage: 'reading' | 'preparing'
}

const OPEN_DURATION = 350
const CLOSE_DURATION = 240
const EASE = 'cubic-bezier(0.3, 1, 0.35, 1)'

function reducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
}

/** 从行矩形到弹窗矩形的 clip-path；只在弹窗坐标里取交集，负值全部压回 0。 */
function clipInset(row: HTMLElement, panel: HTMLElement) {
  const r = row.getBoundingClientRect()
  const p = panel.getBoundingClientRect()
  const top = Math.max(0, r.top - p.top)
  const right = Math.max(0, p.right - r.right)
  const bottom = Math.max(0, p.bottom - r.bottom)
  const left = Math.max(0, r.left - p.left)
  return `inset(${Math.round(top)}px ${Math.round(right)}px ${Math.round(bottom)}px ${Math.round(left)}px)`
}

function titleGhost(from: HTMLElement, to: HTMLElement, text: string, duration: number) {
  if (!from.isConnected || !to.isConnected) return null
  const a = from.getBoundingClientRect()
  const b = to.getBoundingClientRect()
  if (!a.width || !b.width) return null
  const fromFont = Number.parseFloat(getComputedStyle(from).fontSize) || 13
  const toFont = Number.parseFloat(getComputedStyle(to).fontSize) || 14
  const el = document.createElement('div')
  el.className = 't-library-preview-ghost-title'
  el.setAttribute('aria-hidden', 'true')
  el.textContent = text
  el.style.cssText = `left:${a.left}px;top:${a.top}px;width:${a.width}px;height:${a.height}px;font-size:${fromFont}px`
  document.body.append(el)
  const scale = toFont / fromFont
  const dx = b.left - a.left
  const dy = b.top - a.top
  if (typeof el.animate !== 'function') { el.remove(); return null }
  el.animate([
    { transform: 'none' },
    { transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
  ], { duration, easing: EASE, fill: 'forwards' })
  return el
}

function skeletonShape(kind: FilePreviewKind) {
  if (kind === 'presentation') return 'slide'
  if (kind === 'spreadsheet') return 'sheet'
  if (kind === 'html') return 'web'
  if (kind === 'text' || kind === 'markdown') return 'text'
  if (kind === 'image') return 'image'
  if (kind === 'unsupported') return 'unknown'
  return 'page'
}

/** 页框先到；300ms 后才补结构线。线本身不带文字，读屏由外层 status 承接。 */
function PreviewSkeleton({ kind, detailed }: { kind: FilePreviewKind; detailed: boolean }) {
  const shape = skeletonShape(kind)
  if (shape === 'sheet') {
    return <div className="t-peek-frame t-peek-frame--sheet" aria-hidden="true">
      <div className="t-peek-sheet" data-detailed={detailed ? '' : undefined}>
        {Array.from({ length: 7 }, (_, row) => <div key={row} className="t-peek-sheet-row">
          {Array.from({ length: 6 }, (_, column) => <span key={column} />)}
        </div>)}
      </div>
    </div>
  }
  if (shape === 'web') {
    return <div className="t-peek-frame t-peek-frame--web" aria-hidden="true">
      {detailed && <div className="t-peek-web">
        <span className="t-peek-web-nav" />
        <span className="t-peek-web-hero" />
        <div className="t-peek-web-cards">{Array.from({ length: 3 }, (_, index) => <span key={index} />)}</div>
      </div>}
    </div>
  }
  if (shape === 'slide') {
    return <div className="t-peek-frame t-peek-frame--slide" aria-hidden="true">
      {detailed && <div className="t-peek-slide">
        <span className="t-peek-slide-title" />
        <span className="t-peek-slide-body" />
        <span className="t-peek-slide-foot" />
      </div>}
    </div>
  }
  if (shape === 'image') {
    return <div className="t-peek-frame t-peek-frame--image" aria-hidden="true">
      <Icon name="file-image" size={28} />
    </div>
  }
  if (shape === 'unknown') {
    return <div className="t-peek-frame t-peek-frame--unknown" aria-hidden="true">
      <Icon name="file-unknown" size={34} />
    </div>
  }
  return <div className={`t-peek-frame t-peek-frame--${shape}`} aria-hidden="true">
    {detailed && <div className="t-peek-skeleton-lines">
      {Array.from({ length: 9 }, (_, index) => <span key={index} className={index % 4 === 3 ? 'short' : undefined} />)}
    </div>}
  </div>
}

function PreviewProgress({ view, onCancel }: { view: LibraryPreviewView; onCancel(): void }) {
  const progress = view.progress
  const loaded = progress?.loaded ?? 0
  const total = progress?.total ?? view.item.byteLength
  const ratio = total > 0 ? Math.min(1, loaded / total) : 0
  const done = total > 0 && loaded >= total
  const text = done
    ? view.stage === 'preparing' ? '正在准备页面资源' : '正在校验文件'
    : `${fileSizeLabel(loaded)} / ${fileSizeLabel(total)}`
  return <div className="t-peek-progress">
    <div className="t-peek-progress-track" aria-hidden="true"><span style={{ transform: `scaleX(${ratio})` }} /></div>
    <span>{text}</span>
    <button type="button" className="t-peek-cancel" onClick={onCancel}>取消读取</button>
  </div>
}

function linkHost(url: string) {
  try {
    const parsed = new URL(url)
    return parsed.host || parsed.protocol.replace(/:$/, '')
  } catch {
    return url
  }
}

function externalHref(url: string) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : ''
  } catch {
    return ''
  }
}

function PreviewBody({ view, onDownload, onRetry, onClose, onTextCopyReady }: {
  view: LibraryPreviewView
  onDownload(): void
  onRetry(): void
  onClose(): void
  onTextCopyReady?: (copy: (() => Promise<boolean>) | null) => void
}) {
  const kind = previewKind(view.fileName, view.item.mediaType)
  const showSkeleton = useDelayedFlag(view.status === 'loading', 300, 500)
  const showProgress = useDelayedFlag(view.status === 'loading', 3000, 0)
  if (view.kind === 'link') {
    const url = view.url.trim()
    const href = externalHref(url)
    return <div className="t-peek-content">
      <div className="t-peek-link">
        <div className="t-peek-link-card">
          <span className="t-peek-link-icon" aria-hidden="true"><Icon name="link" size={20} /></span>
          <p className="t-peek-link-kicker">外部链接</p>
          <h3 className="t-peek-link-host">{linkHost(url) || '链接资料'}</h3>
          <p className="t-peek-link-url">{url}</p>
          {href
            ? <a className="t-peek-link-open" href={href} target="_blank" rel="noopener noreferrer">
              打开链接<Icon name="arrow-right" size={15} />
            </a>
            : <p className="t-peek-link-note">{url ? '这个地址不能在浏览器直接打开。' : '这份链接资料没有地址。'}</p>}
          {href && <p className="t-peek-link-note">在新标签页打开，不在这里加载网页。</p>}
        </div>
      </div>
    </div>
  }
  if (view.status === 'loading' || showSkeleton) {
    return <div className="t-peek-loading" aria-busy="true">
      <PreviewSkeleton kind={kind} detailed={showSkeleton} />
      {showProgress && <PreviewProgress view={view} onCancel={onClose} />}
    </div>
  }
  if (view.status === 'error') {
    return <div className="t-peek-error" role="alert">
      <Icon name="danger-triangle" size={22} />
      <p>{view.error}</p>
      <Button type="button" variant="outline" onClick={onRetry}>重新读取</Button>
    </div>
  }
  if (!view.file) {
    return <div className="t-peek-error" role="alert">
      <Icon name="danger-triangle" size={22} />
      <p>这份资料没有可预览的内容。</p>
    </div>
  }
  return <div className="t-peek-content">
    <FilePreview key={`${view.item.itemId}:${view.item.version}`} file={view.file} relativeAssets={view.assets}
      showTextCopy={false} onTextCopyReady={onTextCopyReady} onDownload={onDownload} />
  </div>
}

export function LibraryPreviewDialog({ view, origin, closing, index, count, onPrev, onNext, onRetry, onClose }: {
  view: LibraryPreviewView
  origin: HTMLElement | null
  closing: boolean
  index: number
  count: number
  onPrev(): void
  onNext(): void
  onRetry(): void
  onClose(): void
}) {
  const root = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const opening = useRef<Animation | null>(null)
  const openTimer = useRef(0)
  const ghost = useRef<HTMLDivElement | null>(null)
  const [switching, setSwitching] = useState(false)
  const [armed, setArmed] = useState(false)
  const [titleHandoff, setTitleHandoff] = useState(false)
  const [textCopy, setTextCopy] = useState<(() => Promise<boolean>) | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef(0)
  const previousKey = useRef(view.key)

  const registerTextCopy = useCallback((copy: (() => Promise<boolean>) | null) => {
    setTextCopy(() => copy)
    if (!copy) setCopied(false)
  }, [])

  const copyText = useCallback(async () => {
    if (!textCopy) return
    const ok = await textCopy()
    setCopied(ok)
    window.clearTimeout(copyTimer.current)
    if (ok) copyTimer.current = window.setTimeout(() => setCopied(false), 1500)
  }, [textCopy])

  useEffect(() => {
    setCopied(false)
  }, [view.key])

  useEffect(() => () => window.clearTimeout(copyTimer.current), [])

  // 换行只换内容：标题 150ms、正文 240ms；弹窗壳和位置不动，不重播 350ms morph。
  useEffect(() => {
    if (previousKey.current === view.key) return
    previousKey.current = view.key
    setSwitching(true)
    const timer = window.setTimeout(() => setSwitching(false), 240)
    return () => window.clearTimeout(timer)
  }, [view.key])

  // 开：从点击行长到弹窗。Radix 的 portal 在父级 layout effect 之后才交 ref，
  // 等一帧再起 clip；is-arming 期间弹窗不可见，避免先闪一下整张弹窗。
  useEffect(() => {
    let frame = 0
    let tries = 0
    const schedule = (fn: () => void) => typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(fn) : window.setTimeout(fn, 0)
    const run = () => {
      const panel = root.current
      if (!panel) {
        if (tries++ < 3) frame = schedule(run)
        return
      }
      setTitleHandoff(false)
      if (reducedMotion() || !origin || typeof panel.animate !== 'function') {
        setArmed(true)
        return
      }
      const rowTitle = origin.querySelector<HTMLElement>('.t-library-row-main strong')
      if (!rowTitle) {
        setArmed(true)
        return
      }
      const start = clipInset(origin, panel)
      panel.style.clipPath = start
      const anim = panel.animate([
        { clipPath: start },
        { clipPath: 'inset(0px)' },
      ], { duration: OPEN_DURATION, easing: EASE, fill: 'both' })
      opening.current = anim
      ghost.current = titleGhost(rowTitle, titleRef.current ?? rowTitle, view.title, OPEN_DURATION)
      // 标题交接期间只留幽灵这一个可见标题，真实标题等幽灵落位后再出现。
      if (ghost.current) setTitleHandoff(true)
      setArmed(true)
      openTimer.current = window.setTimeout(() => {
        panel.style.clipPath = ''
        opening.current = null
        ghost.current?.remove()
        ghost.current = null
        setTitleHandoff(false)
      }, OPEN_DURATION + 20)
    }
    frame = schedule(run)
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame); else window.clearTimeout(frame)
      window.clearTimeout(openTimer.current)
      opening.current?.cancel()
      opening.current = null
      ghost.current?.remove()
      ghost.current = null
    }
  }, []) // 只在弹窗挂载时交接；栏内换页不重播

  // 关：前 30% 让正文原地退成白纸，再把白纸收到原行上沿。
  // 文档不参与缩放，避免 PPT/PDF 的页框被压扁或裁成竖条残片；
  // 纸面保持不透明，末段让行内容随纸边自然露出来，不再整块弹出。
  useLayoutEffect(() => {
    if (!closing) return
    const panel = root.current
    if (!panel) return
    const openingActive = opening.current !== null || !!panel.style.clipPath
    window.clearTimeout(openTimer.current)
    opening.current?.cancel()
    opening.current = null
    ghost.current?.remove()
    ghost.current = null
    setTitleHandoff(false)
    if (reducedMotion() || !origin || typeof panel.animate !== 'function') return
    const rowTitle = origin.querySelector<HTMLElement>('.t-library-row-main strong')
    if (openingActive) {
      // 展开还没落位就关闭时没有稳定的整纸矩形，直接让当前可见的纸面淡出，
      // 不再从裁切中的半张纸跳到整窗缩放。
      const anim = panel.animate([
        { opacity: 1 },
        { opacity: 0 },
      ], { duration: CLOSE_DURATION, easing: EASE, fill: 'both' })
      if (titleRef.current && rowTitle) ghost.current = titleGhost(titleRef.current, rowTitle, view.title, CLOSE_DURATION)
      return () => { anim.cancel(); ghost.current?.remove(); ghost.current = null }
    }
    const row = origin.getBoundingClientRect()
    const paper = panel.getBoundingClientRect()
    if (!row.width || !row.height || !paper.width || !paper.height) return
    const sx = row.width / paper.width
    // 收成行上沿的一条零高纸边，行内容在最后一段自己露出来；
    // 不把整行盖住再卸载，避免末帧标题和图标突然弹出。
    const sy = 0
    const dx = row.left - paper.left
    const dy = row.top - paper.top
    panel.style.setProperty('--xj-close-dx', `${dx}px`)
    panel.style.setProperty('--xj-close-dy', `${dy}px`)
    panel.style.setProperty('--xj-close-sx', `${sx}`)
    panel.style.setProperty('--xj-close-sy', `${sy}`)
    panel.classList.add('is-paper-closing')
    if (titleRef.current && rowTitle) ghost.current = titleGhost(titleRef.current, rowTitle, view.title, CLOSE_DURATION)
    return () => {
      panel.classList.remove('is-paper-closing')
      panel.style.removeProperty('--xj-close-dx')
      panel.style.removeProperty('--xj-close-dy')
      panel.style.removeProperty('--xj-close-sx')
      panel.style.removeProperty('--xj-close-sy')
      ghost.current?.remove()
      ghost.current = null
    }
  }, [closing]) // 只响应退场；title/node 取退场当帧

  const download = () => { if (view.file) downloadPreviewFile(view.file) }
  const canCopyText = (view.kind === 'file' || view.kind === 'text')
    && previewKind(view.fileName, view.item.mediaType) === 'text'
  const rootClass = 'file-preview-dialog t-library-preview'
    + (armed ? '' : ' is-arming') + (titleHandoff ? ' is-title-ghosting' : '')
    + (switching ? ' is-switching' : '') + (closing ? ' is-closing' : '')

  return <Dialog.Root open onOpenChange={next => { if (!next) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className={'overlay pc-overlay t-library-preview-overlay' + (closing ? ' is-closing' : '')} />
      <Dialog.Content ref={root} className={rootClass} aria-describedby={undefined}
        onOpenAutoFocus={event => { event.preventDefault(); root.current?.focus({ preventScroll: true }) }}
        onCloseAutoFocus={event => event.preventDefault()}
        onEscapeKeyDown={event => { event.preventDefault(); onClose() }}>
        <header className="t-library-preview-head">
          <span className="t-library-preview-icon" aria-hidden="true">
            <Icon name={libraryGlyph(view.kind, view.item.title, view.item.mediaType)} size={20} />
          </span>
          <div className="t-library-preview-heading">
            <div key={view.key} className="t-library-preview-heading-inner">
              <Dialog.Title ref={titleRef}>{view.title}</Dialog.Title>
              <p>{view.meta}</p>
            </div>
          </div>
          <div className="t-library-preview-actions">
            {canCopyText && <button type="button" className="t-library-preview-iconbtn" disabled={!textCopy}
              aria-label={copied ? '已复制全文' : '复制全文'} title={copied ? '已复制全文' : '复制全文'}
              onClick={() => void copyText()}>
              <Icon name={copied ? 'check' : 'copy'} size={16} className={copied ? 'copied' : ''} />
            </button>}
            {view.kind === 'file' && <button type="button" className="t-library-preview-iconbtn" disabled={!view.file}
              aria-label="下载原件" title="下载原件" onClick={download}>
              <Icon name="download-minimalistic" size={16} />
            </button>}
            <button type="button" className="t-library-preview-step" disabled={index <= 0} aria-label="上一个资料" onClick={onPrev}>
              <Icon name="alt-arrow-left" size={16} />
            </button>
            <button type="button" className="t-library-preview-step" disabled={index < 0 || index >= count - 1} aria-label="下一个资料" onClick={onNext}>
              <Icon name="alt-arrow-right" size={16} />
            </button>
            <button type="button" className="pc-x" aria-label="关闭资料预览" onClick={onClose}>
              <Icon name="close" size={18} />
            </button>
          </div>
        </header>
        <div className="t-library-preview-body" aria-busy={view.status === 'loading' || undefined}>
          <div key={view.key} className="t-library-preview-body-inner">
            <PreviewBody view={view} onDownload={download} onRetry={onRetry} onClose={onClose}
              onTextCopyReady={registerTextCopy} />
          </div>
          <span className="t-sr-only" role="status" aria-live="polite">
            {view.status === 'loading' ? `正在读取${view.title}` : view.status === 'ready' ? `已打开${view.title}` : ''}
          </span>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
