import type { ModelMessageImage } from '@xunjie/contracts/model-connections'
import { uploadAgentImage } from '../../reliable-workspace/agent-images'

/**
 * 开发模拟信息流用的图片附件。
 *
 * 缩略图不是新造一条渲染路径：正式页面先把图存进本机预览仓（IndexedDB 的 agentImages），
 * 消息渲染时按 (scope, imageId, sha256) 直接取。这里就用产品自己的 uploadAgentImage 走一遍——
 * 上传回执由本地伪造，取图这一步因此不会打到服务，缩略图是真的 data URL。
 * 关掉 seed（ready=false）得到同一形状但仓里没有的引用，就是「预览读不到」那一态。
 */
const SUBJECT = 'dev-stream'

const ink = '#2b2f33'
const paper = '#f7f5ef'

function canvas(width: number, height: number) {
  const element = document.createElement('canvas')
  element.width = width
  element.height = height
  return [element, element.getContext('2d')!] as const
}

/** 手写推导：纸面 + 网格 + 几笔字迹，缩略图裁切后仍看得出是纸。 */
function notes(): HTMLCanvasElement {
  const [element, context] = canvas(960, 640)
  context.fillStyle = paper
  context.fillRect(0, 0, 960, 640)
  context.strokeStyle = 'rgba(64, 92, 120, .10)'
  context.lineWidth = 1
  for (let y = 96; y < 640; y += 44) {
    context.beginPath(); context.moveTo(0, y); context.lineTo(960, y); context.stroke()
  }
  context.strokeStyle = 'rgba(190, 84, 72, .35)'
  context.beginPath(); context.moveTo(88, 0); context.lineTo(88, 640); context.stroke()
  context.fillStyle = ink
  context.font = '600 34px "PingFang SC", "Noto Sans SC", sans-serif'
  context.fillText('同步复位：边沿采样', 132, 132)
  context.strokeStyle = ink
  context.lineWidth = 3
  context.lineCap = 'round'
  const strokes = [[132, 210, 208, 190], [232, 210, 300, 206], [336, 206, 392, 190],
    [132, 286, 250, 268], [286, 272, 388, 282], [424, 268, 512, 250],
    [132, 372, 300, 356], [336, 360, 470, 366]]
  for (const [x1, y1, x2, y2] of strokes) {
    context.beginPath(); context.moveTo(x1, y1); context.quadraticCurveTo((x1 + x2) / 2, y1 - 8, x2, y2); context.stroke()
  }
  context.strokeStyle = 'rgba(190, 84, 72, .8)'
  context.lineWidth = 3
  context.beginPath(); context.moveTo(132, 412); context.lineTo(428, 404); context.stroke()
  context.fillStyle = 'rgba(43, 47, 51, .55)'
  context.font = '400 24px "PingFang SC", "Noto Sans SC", sans-serif'
  context.fillText('先看现象，再谈命名', 132, 482)
  context.font = '400 24px "PingFang SC", "Noto Sans SC", sans-serif'
  context.fillText('复习用 · 第 3 遍', 132, 528)
  context.fillStyle = paper
  context.fillRect(0, 560, 960, 80)
  return element
}

/** 波形截图：暗底，竖长，缩略图里能看出裁切是否偏心。 */
function scope(): HTMLCanvasElement {
  const [element, context] = canvas(720, 900)
  context.fillStyle = '#1d2126'
  context.fillRect(0, 0, 720, 900)
  context.strokeStyle = 'rgba(255, 255, 255, .07)'
  context.lineWidth = 1
  for (let x = 0; x <= 720; x += 60) { context.beginPath(); context.moveTo(x, 0); context.lineTo(x, 900); context.stroke() }
  for (let y = 0; y <= 900; y += 60) { context.beginPath(); context.moveTo(0, y); context.lineTo(720, y); context.stroke() }
  context.fillStyle = 'rgba(255, 255, 255, .62)'
  context.font = '500 26px "SF Mono", Menlo, monospace'
  context.fillText('clk', 28, 56)
  context.fillText('rst_n', 28, 316)
  context.fillText('cnt', 28, 576)
  const wave = (color: string, y: number, period: number, amplitude: number) => {
    context.strokeStyle = color
    context.lineWidth = 4
    context.beginPath()
    for (let x = 100; x < 700; x += 2) {
      const phase = (x - 100) % period
      const at = phase < period / 2 ? amplitude : 0
      const prev = ((x - 102 - 100) % period) < period / 2 ? amplitude : 0
      if (x === 100) context.moveTo(x, y - at)
      else if (at !== prev) { context.lineTo(x, y - prev); context.lineTo(x, y - at) }
      else context.lineTo(x, y - at)
    }
    context.stroke()
  }
  wave('#79d2a6', 120, 88, 64)
  wave('#e6b566', 380, 150, 64)
  context.strokeStyle = '#8ab4f8'
  context.lineWidth = 4
  context.beginPath()
  for (let step = 0; step <= 6; step++) {
    const x = 100 + step * 96
    context.moveTo(x, 640); context.lineTo(x, 590 - step * 12)
  }
  context.stroke()
  context.fillStyle = 'rgba(255, 255, 255, .38)'
  context.font = '400 22px "PingFang SC", "Noto Sans SC", sans-serif'
  context.fillText('0 ns  ——  400 ns', 100, 780)
  return element
}

/** 上传回执：图已经在本机，回执只需要自洽（id、sha 对得上）。 */
async function receipt(imageId: string, dataBase64: string, attachmentScope: { kind: 'session'; sessionId: string }) {
  const bytes = Uint8Array.from(atob(dataBase64), character => character.charCodeAt(0))
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  return { imageId, version: 1, sha256, attachmentScope }
}

async function seed(sessionId: string, name: string, element: HTMLCanvasElement): Promise<ModelMessageImage> {
  const dataBase64 = element.toDataURL('image/png').split(',')[1]!
  const attachmentScope = { kind: 'session' as const, sessionId }
  return uploadAgentImage(SUBJECT, attachmentScope, { name, dataBase64 }, async body => {
    const request = body as { imageId: string; dataBase64: string }
    return receipt(request.imageId, request.dataBase64, attachmentScope)
  })
}

export interface DevImages {
  images: ModelMessageImage[]
  /** seed 失败时的原因，页面上直接显示，不要静默。 */
  error?: string
}

let seeded: Promise<DevImages> | undefined

/** 一次生成两张：一张横的纸面、一张竖的暗色截图，缩略图裁切与并排都能看。 */
export function devImages(sessionId: string, ready: boolean): Promise<DevImages> {
  if (!ready) return Promise.resolve({ images: [missing('手写推导.png'), missing('波形截图.png')] })
  seeded ??= Promise.all([seed(sessionId, '手写推导.png', notes()), seed(sessionId, '波形截图.png', scope())])
    .then<DevImages, DevImages>(images => ({ images }), error => ({ images: [], error: error instanceof Error ? error.message : String(error) }))
    .then(result => { if (result.error) seeded = undefined; return result })
  return seeded
}

/** 同形状、但本机预览仓里没有的引用：渲染会退化成「读不到」的名字。 */
function missing(name: string): ModelMessageImage {
  return { imageId: crypto.randomUUID(), version: 1, sha256: '0'.repeat(64), name }
}
